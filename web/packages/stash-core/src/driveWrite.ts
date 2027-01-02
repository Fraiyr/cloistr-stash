// Writing a sealed drive (drive interop Phase 1, step 4). Plan:
// specs/drive-interop-phase1/plan.md, "Format" and step 4.
//
// Every write keeps the format's rules:
//   - a file event is sealed under its own key, a folder event under the
//     folder's own key; only d, q (and a file's owner_key) are in the clear
//   - new folder keys are random, never derived; each child (file or folder)
//     is a wrapped entry in its container's key ring
//   - every ring write is read-merge-write, and checked after publishing: if
//     another device's ring replaced ours, the change is merged onto theirs
//     and published again
//   - a move republishes the item under its new q and moves its ring entry; a
//     stale entry left by a race loses to the file's own content (reader)
//   - a folder whose key was replaced has a closed ring (specs/folder-sharing):
//     nothing is written for it, and a write that crossed with the replacing is
//     carried into the ring its parent names now
//   - a permanent delete is a kind 5 of the item event plus a ring tombstone
//
// The owner_key envelope on a sealed file is bound to the event's d, not the
// file id: the id is inside the seal, so a binding to it could only be opened
// by someone who already holds the key. It is the owner's fallback when a ring
// entry is lost (buildOwnDrive's unwrapOwner).
//
// Nothing here decides WHEN a drive is written sealed; see isSealedDrive.

import { inPortions, repeatOnTimeout } from './deletions'
import type { SignedEvent } from './api'
import { Crypto } from './crypto'
import { fetchAll, SKEW_SECONDS, type QueryFn } from './drive'
import type { UnsignedEvent } from './relay'
import {
  FolderClosedError,
  SEALED_FILE_KIND,
  SEALED_FOLDER_KIND,
  folderQ,
  openFileEvent,
  openFolderEvent,
  openRing,
  openOwnerRecord,
  ownerRecordD,
  randomD,
  ringD,
  rootContainerKey,
  sealFileEvent,
  sealFolderEvent,
  sealRing,
  sealOwnerRecord,
  shareListName,
  stopJobName,
  type Ring,
  type RingEntry,
  type SealedFileMeta,
  type SealedFolderMeta,
  type ShareList,
  type StopJob,
} from './sealed'

const DELETE_KIND = 5
/** Publish attempts for one ring change when other writers keep replacing the ring. */
const RING_ATTEMPTS = 3

export interface WritePorts {
  pubkey: string
  /** One REQ, every event up to EOSE (rejects on timeout; [] only after EOSE). */
  query: QueryFn
  /** Sign and publish; resolves with the signed event once the relay accepted it. */
  publish: (ev: UnsignedEvent) => Promise<SignedEvent>
  /** The owner envelope for a key, bound to `subject` (NIP-44 to the owner's own pubkey). */
  wrapForOwner: (key: Uint8Array, subject: string) => Promise<string>
}

export interface WriteContext extends WritePorts {
  rootKey: Uint8Array
  /** Folder keys learned from the rings (DriveSnapshot.folderKeys), by folder id. */
  folderKeys: Map<string, Uint8Array>
  /** Each folder's parent (null at the root), by folder id. */
  parents: Map<string, string | null>
  /** Who each shared folder is shared with (DriveSnapshot.shareLists). */
  shareLists: Map<string, ShareList>
  /** Stops of sharing not finished yet (DriveSnapshot.stopJobs). One can stand still for weeks. */
  stopJobs: Map<string, StopJob>
  /** When that listing was read, in seconds. */
  listedAt: number
  /** Finish what a stop of sharing on this folder needs before anything may be added (stopSharing.finishSwitch). */
  finishSwitch?: (folderId: string) => Promise<void>
}

/** An item as its container's ring holds it: event d, id and key. */
export type ItemRef = RingEntry

export class SealedWriteError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SealedWriteError'
  }
}

/** Not deleted: somebody has access to this folder, or to files that were in it (F21). `folderId` is where to stop sharing. */
export class FolderSharedError extends SealedWriteError {
  constructor(readonly folderId: string, message: string) {
    super(message)
    this.name = 'FolderSharedError'
  }
}

const now = () => Math.floor(Date.now() / 1000)

/** The container's key: the root container for '' or null, else the folder's key from the rings. */
async function containerKey(ctx: WriteContext, folderId: string | null): Promise<Uint8Array> {
  if (!folderId) return rootContainerKey(ctx.rootKey)
  const key = ctx.folderKeys.get(folderId)
  if (!key) throw new SealedWriteError(`no key for folder ${folderId}; reload the drive and try again`)
  return key
}

/** The newest of the owner's events for (kind, d), or null when the relay has none. */
export async function latest(ctx: WritePorts, kind: number, d: string): Promise<SignedEvent | null> {
  const events = await ctx.query([{ kinds: [kind], authors: [ctx.pubkey], '#d': [d] }])
  let best: SignedEvent | null = null
  for (const ev of events) {
    if (ev.pubkey !== ctx.pubkey || ev.kind !== kind) continue
    if (!best || ev.created_at > best.created_at || (ev.created_at === best.created_at && ev.id < best.id)) best = ev
  }
  return best
}

/** Publish `ev` strictly newer than `prev`, so it replaces it even with clock skew. */
export function after(ev: UnsignedEvent, prev: { created_at: number } | null): UnsignedEvent {
  return { ...ev, created_at: Math.max(now(), ev.created_at, (prev?.created_at ?? 0) + 1) }
}

const upsert = (list: RingEntry[], e: RingEntry) => [...list.filter((x) => x.d !== e.d), e]
const without = (list: RingEntry[], d: string) => list.filter((x) => x.d !== d)

const sameKey = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i])

/**
 * Read-merge-write one record that is replaced whole. `next` must be idempotent:
 * it is applied again on top of any version another device published in between.
 */
export async function rewrite(ctx: WriteContext, d: string, next: (current: SignedEvent | null) => Promise<UnsignedEvent>): Promise<void> {
  for (let attempt = 1; attempt <= RING_ATTEMPTS; attempt++) {
    const current = await latest(ctx, SEALED_FOLDER_KIND, d)
    const mine = await ctx.publish(after(await next(current), current))
    // Another device may have replaced it between our read and write.
    const check = await latest(ctx, SEALED_FOLDER_KIND, d)
    if (!check || check.id === mine.id) return
  }
  throw new SealedWriteError('the folder kept changing on another device; reload and try again')
}

/** Folder ids from the root's child down to `folderId`; null when the listing does not know the way. */
function wayTo(ctx: WriteContext, folderId: string): string[] | null {
  const way: string[] = []
  for (let id: string | null | undefined = folderId; id; id = ctx.parents.get(id)) {
    if (way.includes(id) || !ctx.parents.has(id)) return null
    way.unshift(id)
  }
  return way
}

/**
 * Folder records, rings and share lists written since the listing, newest per d.
 * One filter without any d: asking for the rings on the way to a folder would
 * tell the relay which folders lie in which.
 */
async function changedSince(ctx: WriteContext): Promise<Map<string, SignedEvent>> {
  const events = await fetchAll(ctx.query, { kinds: [SEALED_FOLDER_KIND], authors: [ctx.pubkey], since: ctx.listedAt - SKEW_SECONDS })
  const out = new Map<string, SignedEvent>()
  for (const ev of events) {
    const d = ev.tags.find((t) => t[0] === 'd')?.[1]
    if (ev.pubkey !== ctx.pubkey || ev.kind !== SEALED_FOLDER_KIND || d === undefined) continue
    const had = out.get(d)
    if (!had || ev.created_at > had.created_at || (ev.created_at === had.created_at && ev.id < had.id)) out.set(d, ev)
  }
  return out
}

/**
 * The key the rings name for a folder now, from the root down; null when that
 * cannot be told. Every key on the way that is new is taken into `ctx`.
 */
async function namedKey(ctx: WriteContext, folderId: string): Promise<Uint8Array | null> {
  const way = wayTo(ctx, folderId)
  if (!way) return null
  const changed = await changedSince(ctx)
  let id = ''
  let key = await rootContainerKey(ctx.rootKey)
  let replaced = false
  for (const child of way) {
    const ring = changed.get(await ringD(key, id))
    const known = ctx.folderKeys.get(child)
    let named: Uint8Array | undefined
    if (ring) named = (await openRing(ring, key, id)).folders.find((f) => f.id === child)?.key
    // A ring not written since the listing still names what the listing read. A
    // new ring is always newer than it, so one that is missing tells nothing.
    else if (!replaced) named = known
    if (!named) return null
    if (!known || !sameKey(named, known)) {
      replaced = true
      ctx.folderKeys.set(child, named)
    }
    id = child
    key = named
  }
  return key
}

/**
 * Change one container's ring, and make sure it is the ring in use: another
 * device may have replaced the folder's key meanwhile. Then the change goes into
 * the new ring as well. True when it was also written to the old one, where
 * somebody who lost access can have read the keys in it.
 */
export async function updateRing(ctx: WriteContext, folderId: string | null, change: (ring: Ring) => Ring): Promise<boolean> {
  const id = folderId ?? ''
  let key = await containerKey(ctx, folderId)
  let wroteOld = false
  for (let attempt = 1; attempt <= RING_ATTEMPTS; attempt++) {
    let wrote = false
    let closed: FolderClosedError | null = null
    try {
      await rewrite(ctx, await ringD(key, id), async (current) => {
        const ring = current ? await openRing(current, key, id) : { files: [], folders: [], tombstones: [] }
        const ev = await sealRing({ folderKey: key, folderId: id, ...change(ring) })
        wrote = true
        return ev
      })
    } catch (err) {
      if (!(err instanceof FolderClosedError)) throw err
      closed = err
    }
    if (!id) return false
    let named: Uint8Array | null = null
    try {
      named = await namedKey(ctx, id)
    } catch (err) {
      // The change is written. Whoever replaces a folder's key looks for writes
      // that crossed with it, so this look being unable to read loses nothing.
      if (!closed) console.warn('Stash: could not check whether the folder has new keys', err)
    }
    if (!named || sameKey(named, key)) {
      if (closed) throw closed
      return wroteOld
    }
    wroteOld ||= wrote
    key = named
  }
  throw new SealedWriteError('the folder kept changing on another device; reload and try again')
}

/**
 * Before anything is added to a folder. Throws FolderClosedError when its key
 * was replaced since the listing. When sharing of it, or of one above it, is
 * being stopped and has come to the switch, that is finished first: a file put
 * into the new ring now would be missing for the people who stay, who read the
 * old one until it is closed.
 */
async function assertFolderOpen(ctx: WriteContext, folderId: string | null): Promise<void> {
  if (!folderId) return
  const key = await containerKey(ctx, folderId)
  const changed = await changedSince(ctx)
  const ring = changed.get(await ringD(key, folderId))
  for (const id of wayTo(ctx, folderId) ?? [folderId]) {
    const ev = changed.get(await ownerRecordD(ctx.rootKey, stopJobName(id)))
    // As listed, unless it was written since. One finished since is found gone by finishSwitch.
    const job = ev ? await openOwnerRecord<StopJob>(ev, ctx.rootKey) : ctx.stopJobs.get(id)
    if (job?.step !== 3 && job?.step !== 4) continue
    if (!ctx.finishSwitch) throw new SealedWriteError('Sharing of this folder is being stopped. Nothing was changed; finish that first.')
    await ctx.finishSwitch(id)
    await namedKey(ctx, folderId) // the keys in use from now on
    return
  }
  if (ring) await openRing(ring, key, folderId)
}

/**
 * A folder with a share, or with one being taken back, is not deleted: its key
 * and the list of who has it would be gone, and the files that were in it still
 * open to these people. The same for one inside a folder whose sharing is being
 * stopped: the stop would write it again, and it would be back, empty.
 */
export async function assertNotShared(ctx: WriteContext, folderIds: string[]): Promise<void> {
  const changed = await changedSince(ctx)
  for (const id of folderIds) {
    const shares = changed.get(await ownerRecordD(ctx.rootKey, shareListName(id)))
    const list = shares ? await openOwnerRecord<ShareList>(shares, ctx.rootKey) : ctx.shareLists.get(id)
    if (list && (list.people.length || list.left.length)) throw new FolderSharedError(id, 'This folder, or one in it, is shared, or files that were in it are still open to somebody. Nothing was deleted; stop sharing it first.')
  }
  // Any stop that was listed too: the folder may have been moved out of it since it began.
  const near = new Set([...folderIds, ...folderIds.flatMap((id) => wayTo(ctx, id) ?? []), ...ctx.stopJobs.keys()])
  for (const id of near) {
    const stop = await readOwner<StopJob>(ctx, stopJobName(id))
    if (!stop) continue
    if (folderIds.includes(id)) throw new FolderSharedError(id, 'Sharing of this folder, or of one in it, is being stopped. Nothing was deleted; finish that first.')
    if (folderIds.some((f) => wayTo(ctx, f)?.includes(id) || stop.folders.some((x) => x.id === f))) {
      throw new FolderSharedError(id, 'The folder to delete is inside one whose sharing is just being stopped. Nothing was deleted. Try again when that is finished.')
    }
  }
}

// ── Who a folder is shared with ──────────────────────────────────────────

const noShares = (): ShareList => ({ people: [], left: [] })

/** One of the owner's own records as the relay has it now, or null. */
export async function readOwner<T>(ctx: WriteContext, name: string): Promise<T | null> {
  const ev = await latest(ctx, SEALED_FOLDER_KIND, await ownerRecordD(ctx.rootKey, name))
  return ev ? openOwnerRecord<T>(ev, ctx.rootKey) : null
}

/** Change one of the owner's own records; null when there is none yet. `change` must be idempotent (see rewrite). */
export async function updateOwner<T>(ctx: WriteContext, name: string, change: (now: T | null) => T): Promise<T> {
  let next!: T
  const d = await ownerRecordD(ctx.rootKey, name)
  await rewrite(ctx, d, async (current) => {
    next = change(current ? await openOwnerRecord<T>(current, ctx.rootKey) : null)
    const ev = await sealOwnerRecord(ctx.rootKey, name, next)
    if (current) return ev
    // Its address may have been used and deleted before: newer than that, or it counts as deleted too.
    const gone = await ctx.query([{ kinds: [DELETE_KIND], authors: [ctx.pubkey], '#a': [`${SEALED_FOLDER_KIND}:${ctx.pubkey}:${d}`] }])
    return after(ev, gone.filter((e) => e.pubkey === ctx.pubkey).reduce<SignedEvent | null>((a, b) => (a && a.created_at > b.created_at ? a : b), null))
  })
  return next
}

export const readShareList = async (ctx: WriteContext, folderId: string): Promise<ShareList> =>
  (await readOwner<ShareList>(ctx, shareListName(folderId))) ?? noShares()

export async function updateShareList(ctx: WriteContext, folderId: string, change: (list: ShareList) => ShareList): Promise<void> {
  ctx.shareLists.set(folderId, await updateOwner<ShareList>(ctx, shareListName(folderId), (l) => change(l ?? noShares())))
}

/**
 * Before a file leaves a shared folder: note it there as still open to the
 * folder's people, who keep its key until it is re-encrypted. Counts for every
 * shared folder the file is in now and will not be in afterwards.
 */
async function noteLeaving(ctx: WriteContext, ref: ItemRef, from: string | null, to: string | null): Promise<void> {
  if (!from) return
  const stays = new Set(to ? (wayTo(ctx, to) ?? [to]) : [])
  const leaves = (wayTo(ctx, from) ?? [from]).filter((id) => !stays.has(id))
  if (!leaves.length) return
  const changed = await changedSince(ctx)
  for (const folderId of leaves) {
    const ev = changed.get(await ownerRecordD(ctx.rootKey, shareListName(folderId)))
    const list = ev ? await openOwnerRecord<ShareList>(ev, ctx.rootKey) : ctx.shareLists.get(folderId)
    if (!list?.people.length) continue
    await updateShareList(ctx, folderId, (l) => {
      const before = l.left.find((x) => x.d === ref.d)?.people ?? []
      const people = [...new Set([...before, ...l.people.map((p) => p.pubkey)])]
      return { ...l, left: [...l.left.filter((x) => x.d !== ref.d), { d: ref.d, id: ref.id, people }] }
    })
  }
}

/** Files that are gone for good are open to nobody: take them off every list that names them. */
async function forgetLeft(ctx: WriteContext, ds: string[]): Promise<void> {
  const gone = new Set(ds)
  for (const [folderId, list] of [...ctx.shareLists]) {
    if (!list.left.some((x) => gone.has(x.d))) continue
    await updateShareList(ctx, folderId, (l) => ({ ...l, left: l.left.filter((x) => !gone.has(x.d)) }))
  }
}

/** Whether this drive is written sealed: its root key ring exists (the migration, or a new drive, made it). */
export async function isSealedDrive(ports: WritePorts, rootKey: Uint8Array): Promise<boolean> {
  const d = await ringD(await rootContainerKey(rootKey), '')
  return (await latest(ports, SEALED_FOLDER_KIND, d)) !== null
}

// ── Files ────────────────────────────────────────────────────────────────

/**
 * Add a file whose blob is already uploaded, encrypted with `key`. Publishes
 * the file event first (with its owner envelope, so the owner never loses it),
 * then the container's ring entry. `exposed`: somebody who just lost access to
 * the folder can have read the key, so the caller gives the file a new one.
 */
export async function addFile(
  ctx: WriteContext,
  // `at`: a copy that another device may be writing as well (seededCopy.ts).
  args: { key: Uint8Array; meta: SealedFileMeta; at?: { d: string; createdAt: number } },
): Promise<ItemRef & { exposed: boolean }> {
  const ref: ItemRef = { d: args.at?.d ?? randomD(), id: args.meta.id, key: args.key }
  const folderId = args.meta.folderId || null
  await assertFolderOpen(ctx, folderId)
  const q = await folderQ(await containerKey(ctx, folderId), folderId ?? '')
  const ownerEnvelope = await ctx.wrapForOwner(ref.key, ref.d)
  const ev = await sealFileEvent({ d: ref.d, q, fileKey: ref.key, meta: { ...args.meta, folderId }, ownerEnvelope })
  await ctx.publish(args.at ? { ...ev, created_at: args.at.createdAt } : ev)
  const exposed = await updateRing(ctx, folderId, (r) => ({ ...r, files: upsert(r.files, ref) }))
  return { ...ref, exposed }
}

/** Whether the owner has said that what was at this address is deleted for good. */
export async function isDeletedForGood(ctx: WritePorts, kind: number, d: string): Promise<boolean> {
  const address = `${kind}:${ctx.pubkey}:${d}`
  const deletions = await ctx.query([{ kinds: [DELETE_KIND], authors: [ctx.pubkey], '#a': [address] }])
  return deletions.some((e) => e.kind === DELETE_KIND && e.pubkey === ctx.pubkey && e.tags.some((t) => t[0] === 'a' && t[1] === address))
}

/**
 * The file at an address, if another device has put it there already. It is
 * also put into its folder's ring, which that device may not have come to.
 */
export async function takeOverFile(ctx: WriteContext, d: string, key: Uint8Array): Promise<SealedFileMeta | null> {
  const ev = await latest(ctx, SEALED_FILE_KIND, d)
  if (!ev) return null
  const meta = await openFileEvent(ev, key)
  const folderId = meta.folderId || null
  await assertFolderOpen(ctx, folderId)
  await updateRing(ctx, folderId, (r) => ({ ...r, files: upsert(r.files, { d, id: meta.id, key: key.slice() }) }))
  return meta
}

/**
 * Change a file's sealed metadata: rename, trash or restore (deletedAt), tags,
 * a new version, or a move (folderId). The change applies to the file's
 * CURRENT event; nothing is published unless it loaded and opened. A move
 * republishes under the new folder's q and moves the ring entry, after noting
 * the file in the shared folders it leaves.
 */
export async function updateFile(
  ctx: WriteContext,
  ref: ItemRef,
  change: (meta: SealedFileMeta) => SealedFileMeta,
): Promise<SealedFileMeta> {
  const current = await latest(ctx, SEALED_FILE_KIND, ref.d)
  if (!current) throw new SealedWriteError('the relay has no record of this file; nothing was changed')
  const meta = await openFileEvent(current, ref.key)
  if (meta.id !== ref.id) throw new SealedWriteError('file record does not match its key ring entry')
  const next = { ...change({ ...meta }), id: meta.id }
  const from = meta.folderId || null
  const to = next.folderId || null
  next.folderId = to
  if (from !== to) {
    await assertFolderOpen(ctx, to)
    await noteLeaving(ctx, ref, from, to)
  }
  // Wrapped afresh, never copied from the relay's copy: the relay client does
  // not verify signatures, so a relay could hand back a broken envelope that
  // every later edit would then keep.
  const ownerEnvelope = await ctx.wrapForOwner(ref.key, ref.d)
  const q = await folderQ(await containerKey(ctx, to), to ?? '')
  await ctx.publish(after(await sealFileEvent({ d: ref.d, q, fileKey: ref.key, meta: next, ownerEnvelope }), current))
  if (from !== to) {
    await updateRing(ctx, to, (r) => ({ ...r, files: upsert(r.files, ref) }))
    await updateRing(ctx, from, (r) => ({ ...r, files: without(r.files, ref.d) }))
  }
  return next
}

/** Record a new version: the blob changes, the key does not (same as the old shape). */
export function withNewVersion(
  meta: SealedFileMeta,
  blob: { sha256: string; size: number; encryptedSize: number; plaintextHash?: string },
  at = now(),
): SealedFileMeta {
  const versions = meta.versions?.length
    ? [...meta.versions]
    : [{ sha256: meta.sha256, version: 1, createdAt: at }]
  versions.push({ sha256: blob.sha256, version: versions.length + 1, createdAt: at })
  return { ...meta, ...blob, versions }
}

/** Delete a file for good: kind 5 of its event, and a tombstone in its container's ring. */
export async function deleteFile(ctx: WriteContext, ref: Pick<ItemRef, 'd'>, folderId: string | null): Promise<void> {
  await ctx.publish(deletion(ctx.pubkey, [`${SEALED_FILE_KIND}:${ref.d}`]))
  await updateRing(ctx, folderId || null, (r) => ({
    ...r,
    files: without(r.files, ref.d),
    tombstones: r.tombstones.some((t) => t.d === ref.d) ? r.tombstones : [...r.tombstones, { d: ref.d, deletedAt: now() }],
  }))
  await forgetLeft(ctx, [ref.d])
}

// ── Folders ──────────────────────────────────────────────────────────────

/** A new folder under `parentId` (null = root), with a random key wrapped in the parent's ring. */
export async function createFolder(
  ctx: WriteContext,
  args: { id: string; name: string; parentId: string | null; description?: string },
): Promise<ItemRef> {
  await Crypto.init()
  const parentId = args.parentId || null
  const meta: SealedFolderMeta = { id: args.id, name: args.name, parentId, description: args.description }
  for (let attempt = 1; attempt <= RING_ATTEMPTS; attempt++) {
    const ref: ItemRef = { d: randomD(), id: args.id, key: Crypto.generateKey() }
    await assertFolderOpen(ctx, parentId)
    const q = await folderQ(await containerKey(ctx, parentId), parentId ?? '')
    await ctx.publish(await sealFolderEvent({ d: ref.d, q, folderKey: ref.key, meta }))
    const exposed = await updateRing(ctx, parentId, (r) => ({ ...r, folders: upsert(r.folders, ref) }))
    if (!exposed) {
      // From here on its children are written with this key.
      ctx.folderKeys.set(ref.id, ref.key)
      ctx.parents.set(ref.id, parentId)
      return ref
    }
    // Somebody who just lost access to the parent can have read this key, and
    // would read everything put in later: take it back, and again with another.
    await ctx.publish(deletion(ctx.pubkey, [`${SEALED_FOLDER_KIND}:${ref.d}`]))
    await updateRing(ctx, parentId, (r) => ({ ...r, folders: without(r.folders, ref.d) }))
  }
  throw new SealedWriteError('the folder kept changing on another device; reload and try again')
}

/** Rename a folder (or change its description) on its CURRENT event. */
export async function updateFolder(
  ctx: WriteContext,
  ref: ItemRef,
  change: (meta: SealedFolderMeta) => SealedFolderMeta,
): Promise<SealedFolderMeta> {
  // Its record under the old key is no longer the one in use.
  await assertFolderOpen(ctx, ref.id)
  const current = await latest(ctx, SEALED_FOLDER_KIND, ref.d)
  if (!current) throw new SealedWriteError('the relay has no record of this folder; nothing was changed')
  const meta = await openFolderEvent(current, ref.key)
  if (meta.id !== ref.id) throw new SealedWriteError('folder record does not match its key ring entry')
  const next = { ...change({ ...meta }), id: meta.id, parentId: meta.parentId }
  const q = current.tags.find((t) => t[0] === 'q')?.[1]
  if (!q) throw new SealedWriteError('folder record has no q')
  await ctx.publish(after(await sealFolderEvent({ d: ref.d, q, folderKey: ref.key, meta: next }), current))
  return next
}

/**
 * Delete a folder and everything under it: kind 5s naming every descendant's
 * event and ring, and last the folder's own, then a tombstone in the parent's
 * ring. A few names at a time (deletions.ts), the folder last, so that one
 * which stops halfway is still listed and can be deleted again. `subtree` is what the caller's snapshot holds under the
 * folder; anything it missed becomes unreachable once the folder is gone.
 */
export async function deleteFolder(
  ctx: WriteContext,
  ref: ItemRef,
  parentId: string | null,
  subtree: { folders: ItemRef[]; files: ItemRef[] },
): Promise<void> {
  await assertNotShared(ctx, [ref.id, ...subtree.folders.map((f) => f.id)])
  // With new keys there are new records, which `subtree` does not name.
  const changed = await changedSince(ctx)
  for (const f of [ref, ...subtree.folders]) {
    const ring = changed.get(await ringD(f.key, f.id))
    if (ring) await openRing(ring, f.key, f.id)
  }
  const addrs = subtree.files.map((f) => `${SEALED_FILE_KIND}:${f.d}`)
  for (const f of [ref, ...subtree.folders].reverse()) {
    addrs.push(`${SEALED_FOLDER_KIND}:${await ringD(f.key, f.id)}`, `${SEALED_FOLDER_KIND}:${f.d}`)
  }
  for (const portion of inPortions(addrs)) await repeatOnTimeout(() => ctx.publish(deletion(ctx.pubkey, portion)))
  await updateRing(ctx, parentId || null, (r) => ({
    ...r,
    folders: without(r.folders, ref.d),
    tombstones: r.tombstones.some((t) => t.d === ref.d) ? r.tombstones : [...r.tombstones, { d: ref.d, deletedAt: now() }],
  }))
  await forgetLeft(ctx, subtree.files.map((f) => f.d))
  for (const f of [ref, ...subtree.folders]) ctx.folderKeys.delete(f.id)
}

export function deletion(pubkey: string, addrs: string[]): UnsignedEvent {
  return {
    kind: DELETE_KIND,
    created_at: now(),
    tags: addrs.map((a) => {
      const [kind, d] = a.split(':')
      return ['a', `${kind}:${pubkey}:${d}`]
    }),
    content: '',
  }
}
