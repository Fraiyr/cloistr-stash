// Sharing a folder with a person, and taking it back (specs/folder-sharing).
//
// Whoever had a folder's key can read its ring, and so the key of every file in
// it. Taking access back therefore gives the folder and all below it new keys,
// and then every file. That is a job the owner's devices keep between them (a
// record under the root key): it may stop anywhere and be gone on with by any of
// them, every step may be done twice, and the people who stay can open
// everything at every moment. The steps are numbered as in the design's "Stop
// sharing"; what holds after each is its table "Where it can stop".
//
// Headless (F19): everything outside comes in through StopPorts.

import { inPortions, repeatOnTimeout } from './deletions'
import type { DriveSnapshot } from './drive'
import { after, deleteFile, deletion, isDeletedForGood, latest, readOwner, rewrite, updateOwner, updateRing, updateShareList, type WriteContext, type WritePorts } from './driveWrite'
import { Crypto } from './crypto'
import { AccountChangedError } from './keys'
import {
  FolderClosedError,
  SEALED_FILE_KIND,
  SEALED_FOLDER_KIND,
  folderQ,
  openFolderEvent,
  openRing,
  ownerRecordD,
  randomD,
  ringD,
  rootContainerKey,
  sealClosedRing,
  sealFolderEvent,
  sealRing,
  stopJobName,
  type Ring,
  type RingEntry,
  type StopFolder,
  type StopJob,
} from './sealed'
import { foldersFrom, isFullySealed } from './folderAccess'
import { newSeed } from './seededCopy'
import type { StashFile } from './types'

/** One share the owner has sent: a kind 30080 record. */
export interface OwnShare {
  id: string
  pubkey: string
  type: 'file' | 'folder'
  /** The file's or folder's id. */
  target: string
  permission?: string
  expiresAt?: number | null
}

export interface StopPorts extends WritePorts {
  rootKey: Uint8Array
  /** The owner's whole drive, read afresh from the relay. */
  drive(): Promise<DriveSnapshot>
  /** Every share the owner has sent that still stands. Throws rather than leave one out. */
  ownShares(): Promise<OwnShare[]>
  /** Send a person a folder's key as the share record `id`, in place of what it held; `next` is tried when `key` reads closed. */
  sendFolderKey(to: { id: string; pubkey: string }, folder: { id: string; name: string }, key: Uint8Array, next?: Uint8Array): Promise<void>
  withdrawShares(ids: string[]): Promise<void>
  /** A new id, key and data for a file; `reissue` are sent the new one before the old one goes. */
  replaceFile(file: StashFile, reissue: OwnShare[], seed?: string): Promise<void>
  wait(ms: number): Promise<void>
  /** This device, the same after a reload. */
  device: string
}

export class StopSharingError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'StopSharingError'
  }
}

/** Another of the owner's devices is at it. Beside each other they would each make a copy of the same file. */
export class OtherDeviceError extends StopSharingError {
  constructor() {
    super('Another of your devices is finishing this.')
    this.name = 'OtherDeviceError'
  }
}

export interface StopResult {
  done: boolean
  /** Files a removed person can still open. */
  open: number
  /** Why files among them could not be given a new key, by file id. */
  failed: Map<string, string>
}

export interface StopProgress {
  step: number
  open: number
}

/** How many files one record of a job names. */
export const FILES_PER_PART = 500
/** A write reads the ring first and is given up after 15 s: whatever began before the closing has landed by then. */
export const LOOK_AFTER_MS = 60_000
/** A device at work says so this often, and counts as gone after WORKER_GONE_MS without it. */
const WORKER_SAYS_MS = 60_000
export const WORKER_GONE_MS = 180_000
/** After taking a job, until it is looked at whether another device took it at the same moment. */
export const CLAIM_SETTLES_MS = 5_000
/** How often files that changed while the drive was being read are looked for again, before Retry is left to do it. */
const MISSED_ATTEMPTS = 3

interface OpenFile {
  d: string
  id: string
}

/** Whether another device is at work on it. Only saves work: clocks differ, so nothing may rest on it. */
export const isWorkedOnElsewhere = (job: StopJob, device: string): boolean =>
  !!job.worker && job.worker.device !== device && Math.abs(Date.now() - job.worker.at) < WORKER_GONE_MS

const partName = (folderId: string, n: number) => `${stopJobName(folderId)}:${n}`
const keyOf = (hex: string) => Crypto.hexToBytes(hex)
const same = (a: Uint8Array | undefined, hex: string) => a !== undefined && Crypto.bytesToHex(a) === hex
const emptyRing = (): Ring => ({ files: [], folders: [], tombstones: [] })

function contextOf(ports: StopPorts, snap: DriveSnapshot): WriteContext {
  return {
    ...ports,
    folderKeys: snap.folderKeys,
    parents: new Map(snap.folders.filter((f) => f.sealed).map((f) => [f.id, f.parent_id || null])),
    shareLists: snap.shareLists,
    stopJobs: snap.stopJobs,
    listedAt: Math.floor(Date.now() / 1000),
  }
}

/** Folder ids from `folderId` up to the root's child. */
function wayUp(ctx: WriteContext, folderId: string): string[] {
  const way: string[] = []
  for (let id: string | null | undefined = folderId; id && !way.includes(id); id = ctx.parents.get(id)) way.push(id)
  return way
}

/** F8a: one stop at a time for a folder, those above it and those inside it. */
function assertNoOpenStop(snap: DriveSnapshot, ctx: WriteContext, folderId: string): void {
  if (snap.shape !== 'sealed') throw new StopSharingError('To share folders, your Stash has to be sealed first.')
  if (snap.unreadable.some((u) => /^(stop|shares):/.test(u.reason))) {
    throw new StopSharingError('Who this folder is shared with could not be checked. Nothing was changed; try again.')
  }
  if (!snap.folderKeys.has(folderId)) throw new StopSharingError('This folder is not in the loaded drive; reload and try again.')
  const above = wayUp(ctx, folderId)
  for (const other of snap.stopJobs.keys()) {
    if (!above.includes(other) && !wayUp(ctx, other).includes(folderId)) continue
    const name = snap.folders.find((f) => f.id === other)?.name ?? 'another folder'
    throw new StopSharingError(`Finish "Stop sharing" for “${name}” first.`)
  }
}

/** Items in a folder that nobody, the owner included, can open (F3). Nothing was shared. */
export class CannotOpenAllError extends StopSharingError {
  /** Their record ids. Their names are locked with them. */
  constructor(readonly ids: string[]) {
    super(`${ids.length === 1 ? '1 item' : `${ids.length} items`} in this folder cannot be opened, so the person will not see ${ids.length === 1 ? 'it' : 'them'}.`)
    this.name = 'CannotOpenAllError'
  }
}

/**
 * Share a folder of a sealed drive with one person, to read. Sharing again sends
 * the key again. `agreed`: items that cannot be opened and are left out (F3).
 */
export async function shareFolderWith(ports: StopPorts, folderId: string, pubkey: string, agreed: readonly string[] = []): Promise<void> {
  if (pubkey === ports.pubkey) throw new StopSharingError('This folder is yours already.')
  const snap = await ports.drive()
  const ctx = contextOf(ports, snap)
  assertNoOpenStop(snap, ctx, folderId)
  // Half sealed is not sealed: what is not yet would be missing for the person (F18).
  if (!isFullySealed(snap)) throw new StopSharingError('To share folders, your whole Stash has to be sealed first.')
  const inside = foldersFrom(snap, folderId)
  const locked = snap.unreadable.filter((u) => u.in !== undefined && inside.has(u.in) && !agreed.includes(u.d)).map((u) => u.d)
  if (locked.length) throw new CannotOpenAllError(locked)
  // A file whose ring entry was lost opens for the owner only, until it is back in the ring.
  for (const file of snap.files.filter((f) => f.in_no_ring && inside.has(f.folder_id as string))) {
    const entry: RingEntry = { d: file.d as string, id: file.id!, key: snap.fileKeys.get(file.id!)! }
    await updateRing(ctx, file.folder_id as string, (r) => ({ ...r, files: [...r.files.filter((x) => x.d !== entry.d), entry] }))
  }
  // On the list first: a share that is not on it could not be taken back.
  const mine = { pubkey, since: Math.floor(Date.now() / 1000), share: randomD() }
  await updateShareList(ctx, folderId, (l) => (l.people.some((p) => p.pubkey === pubkey) ? l : { ...l, people: [...l.people, mine] }))
  const person = ctx.shareLists.get(folderId)!.people.find((p) => p.pubkey === pubkey)!
  const name = snap.folders.find((f) => f.id === folderId)!.name
  await ports.sendFolderKey({ id: person.share, pubkey }, { id: folderId, name }, snap.folderKeys.get(folderId)!)
}

/** The files a stop has still to give a new key. */
export async function openInStop(ctx: WriteContext, job: StopJob): Promise<OpenFile[]> {
  const out = new Map<string, OpenFile>()
  for (let n = 0; n < job.parts; n++) for (const f of (await readOwner<OpenFile[]>(ctx, partName(job.folderId, n))) ?? []) out.set(f.d, f)
  return [...out.values()]
}

/**
 * Take a folder back from `removed`. `keep` names subfolders a removed person
 * also has a share of their own of, and keeps (the app asks, F8): by folder id,
 * who keeps it. Does step 0, then goes on as far as it can.
 */
export async function stopSharing(
  ports: StopPorts,
  folderId: string,
  removed: string[],
  keep: Record<string, string[]> = {},
  onProgress?: (p: StopProgress) => void,
): Promise<StopResult> {
  await Crypto.init()
  if (!removed.length) throw new StopSharingError('Nobody was named.')
  const snap = await ports.drive()
  const ctx = contextOf(ports, snap)
  assertNoOpenStop(snap, ctx, folderId)

  for (const person of removed) {
    const through = wayUp(ctx, folderId).slice(1).find((id) => ctx.shareLists.get(id)?.people.some((p) => p.pubkey === person))
    if (!through) continue
    const name = snap.folders.find((f) => f.id === through)?.name ?? ''
    throw new StopSharingError(`“${name}” contains this folder and is shared with the same person, so they could still open it. Stop sharing “${name}” first.`)
  }
  for (const [id, people] of Object.entries(keep)) {
    const own = ctx.shareLists.get(id)?.people.map((p) => p.pubkey) ?? []
    if (id === folderId || !wayUp(ctx, id).includes(folderId) || people.some((p) => !own.includes(p) || !removed.includes(p))) {
      throw new StopSharingError('Somebody was to keep a subfolder that is not shared with them. Nothing was changed.')
    }
  }

  const job: StopJob = { folderId, removed: [...new Set(removed)], step: 1, folders: [], keep, kept: [], parts: 0, seed: newSeed(), worker: { device: ports.device, at: Date.now() } }
  const queue = [folderId]
  while (queue.length) {
    const id = queue.shift()!
    if (id !== folderId && job.removed.every((p) => keepsOwn(ctx, job, id, p))) {
      job.kept.push(id)
      continue
    }
    job.folders.push(replacement(id, ctx.parents.get(id) ?? null, folderRecordD(snap, id), snap.folderKeys.get(id)!))
    for (const [child, parent] of ctx.parents) if (parent === id) queue.push(child)
  }

  // Step 0. The files first, the job itself last: while it is not there, nothing has started.
  const inside = new Set(job.folders.map((f) => f.id))
  const open = new Map<string, OpenFile>()
  for (const f of snap.files) if (f.sealed && inside.has(f.folder_id as string)) open.set(f.d as string, { d: f.d as string, id: f.id! })
  for (const id of inside) for (const f of ctx.shareLists.get(id)?.left ?? []) if (f.people.some((p) => job.removed.includes(p))) open.set(f.d, { d: f.d, id: f.id })
  const files = [...open.values()]
  for (; job.parts * FILES_PER_PART < files.length; job.parts++) {
    const part = files.slice(job.parts * FILES_PER_PART, (job.parts + 1) * FILES_PER_PART)
    await updateOwner<OpenFile[]>(ctx, partName(folderId, job.parts), () => part)
  }
  const written = await updateOwner<StopJob>(ctx, stopJobName(folderId), (now) => now ?? job)
  const back = await readOwner<StopJob>(ctx, stopJobName(folderId))
  if (!back || written !== job || back.folders[0]?.next.key !== job.folders[0].next.key) {
    throw new StopSharingError('Stop sharing was started on another device, or could not be saved. Reload and try again.')
  }
  return goOn(ports, folderId, onProgress)
}

function replacement(id: string, parentId: string | null, oldD: string, oldKey: Uint8Array): StopFolder {
  return { id, parentId, old: { d: oldD, key: Crypto.bytesToHex(oldKey) }, next: { d: randomD(), key: Crypto.bytesToHex(Crypto.generateKey()) } }
}

function folderRecordD(snap: DriveSnapshot, id: string): string {
  const d = snap.folders.find((f) => f.id === id && f.sealed)?.d
  if (!d) throw new StopSharingError('This folder is not in the loaded drive; reload and try again.')
  return d as string
}

/** Whether a removed person keeps a share of their own of this folder, or of one above it inside the stop. */
function keepsOwn(ctx: WriteContext, job: StopJob, folderId: string, person: string): boolean {
  for (const id of wayUp(ctx, folderId)) {
    if (id === job.folderId) return false
    if (job.keep[id]?.includes(person)) return true
  }
  return false
}

/** How far a stop is: how many files the removed people can still open (F12). Reads only. */
export async function stopStatus(ports: StopPorts, folderId: string): Promise<{ job: StopJob; open: number } | null> {
  const snap = await ports.drive()
  const job = snap.stopJobs.get(folderId)
  return job ? { job, open: (await openInStop(contextOf(ports, snap), job)).length } : null
}

/**
 * Give a file that was moved out of shared folders a new key, so that the people
 * of those folders can no longer open it (F5). Others it was shared with by
 * itself keep it.
 */
export async function reencryptMovedOut(ports: StopPorts, fileD: string): Promise<void> {
  await Crypto.init()
  const snap = await ports.drive()
  const ctx = contextOf(ports, snap)
  const file = snap.files.find((f) => f.d === fileD)
  if (!file) throw new StopSharingError('This file is not in the loaded drive; reload and try again.')
  const open = [...snap.shareLists].filter(([, l]) => l.left.some((x) => x.d === fileD))
  for (const id of [...open.map(([folderId]) => folderId), ...(file.folder_id ? [file.folder_id as string] : [])]) assertNoOpenStop(snap, ctx, id)
  const lose = new Set(open.flatMap(([, l]) => l.left.find((x) => x.d === fileD)!.people))
  const shares = (await ports.ownShares()).filter((s) => s.type === 'file' && s.target === file.id)
  await ports.replaceFile(file, shares.filter((s) => !lose.has(s.pubkey)))
  // Whoever loses it must not keep a record of it that opens nothing.
  const gone = shares.filter((s) => lose.has(s.pubkey)).map((s) => s.id)
  if (gone.length) await ports.withdrawShares(gone)
}

/**
 * Delete a file that nobody can open for good: the way out when it keeps a stop
 * from finishing (F13). Its stored data stays: only its record said where it is.
 */
export async function deleteLocked(ports: StopPorts, d: string): Promise<void> {
  const snap = await ports.drive()
  const item = snap.unreadable.find((u) => u.d === d && u.kind === SEALED_FILE_KIND && u.in !== undefined)
  if (!item) throw new StopSharingError('This file can be opened now, or is gone already. Reload to see it.')
  await deleteFile(contextOf(ports, snap), { d }, item.in || null)
}

/**
 * For a device that wants to write into a folder whose sharing is being stopped
 * (WriteContext.finishSwitch): the switch and the closing, and no more.
 */
export async function finishSwitch(ports: StopPorts, folderId: string): Promise<void> {
  await Crypto.init()
  const snap = await ports.drive()
  const job = snap.stopJobs.get(folderId)
  if (job && (job.step === 3 || job.step === 4)) await new Stop(ports, job, snap).stepsBefore(5)
}

/**
 * Go on with a stop, from where any of the owner's devices left it. Throws
 * OtherDeviceError while one of them is at work on it.
 */
export async function continueStop(ports: StopPorts, folderId: string, onProgress?: (p: StopProgress) => void): Promise<StopResult> {
  await Crypto.init()
  const ctx = contextOf(ports, await ports.drive())
  const name = stopJobName(folderId)
  await updateOwner<StopJob>(ctx, name, (now) => claimed(now, ports.device))
  // Two devices that took it at the same moment both got here; the later record stands.
  await ports.wait(CLAIM_SETTLES_MS)
  const job = await readOwner<StopJob>(ctx, name)
  if (job && job.worker?.device !== ports.device) throw new OtherDeviceError()
  return goOn(ports, folderId, onProgress)
}

function claimed(job: StopJob | null, device: string): StopJob {
  if (!job) throw new StopSharingError('There is no unfinished "Stop sharing" for this folder.')
  if (isWorkedOnElsewhere(job, device)) throw new OtherDeviceError()
  return { ...job, worker: { device, at: Date.now() } }
}

async function goOn(ports: StopPorts, folderId: string, onProgress?: (p: StopProgress) => void): Promise<StopResult> {
  const first = await ports.drive()
  const job = first.stopJobs.get(folderId)
  if (!job) throw new StopSharingError('There is no unfinished "Stop sharing" for this folder.')
  return new Stop(ports, job, first, true).run(onProgress)
}

class Stop {
  private ctx: WriteContext
  private open = new Map<string, OpenFile>()
  private failed = new Map<string, string>()

  constructor(
    private ports: StopPorts,
    private job: StopJob,
    private snap: DriveSnapshot,
    /** Took the job on. finishSwitch does not: it may not wait, and its steps may be done twice. */
    private working = false,
  ) {
    this.ctx = contextOf(ports, snap)
  }

  /** Steps 1 to 7, up to and without `end`. */
  async stepsBefore(end: number, onProgress?: (p: StopProgress) => void): Promise<void> {
    for (const f of await openInStop(this.ctx, this.job)) this.open.set(f.d, f)
    const steps: Record<number, () => Promise<void>> = {
      1: () => this.copyAll(),
      2: () => this.sendKeys(true),
      3: () => this.switchKeys(),
      4: async () => void (await this.closeAll()),
      5: () => this.withdraw(),
      6: async () => void (await this.look(true)),
      7: () => this.sendKeys(false),
    }
    while (this.job.step < end) {
      onProgress?.({ step: this.job.step, open: this.open.size })
      await steps[this.job.step]()
      await this.setStep(this.job.step + 1)
    }
  }

  async run(onProgress?: (p: StopProgress) => void): Promise<StopResult> {
    let waited = this.job.step <= 6 // this session does step 6, which waits
    await this.stepsBefore(8, onProgress)
    // A session that goes on here waits again: another device may have written a moment ago.
    for (; ; waited = true) {
      await this.replaceFiles(onProgress)
      if (this.open.size) return { done: false, open: this.open.size, failed: this.failed }
      onProgress?.({ step: 9, open: 0 })
      if (await this.look(!waited)) continue
      await this.finish()
      return { done: true, open: 0, failed: new Map() }
    }
  }

  private async save(change: (job: StopJob) => StopJob): Promise<void> {
    this.job = await updateOwner<StopJob>(this.ctx, stopJobName(this.job.folderId), (now) => {
      // Withdrawn meanwhile: another device finished it. Writing would bring it back.
      if (!now) throw new StopSharingError('Another device has finished this. Reload to see it.')
      return change(this.working ? claimed(now, this.ports.device) : now)
    })
  }

  /** Say that this device is still at work while `fn` runs: one file can take long. */
  private async saying<T>(fn: () => Promise<T>): Promise<T> {
    let said: Promise<void> = Promise.resolve()
    let lost: OtherDeviceError | null = null
    const say = () => {
      said = this.save((job) => job).catch((err) => {
        if (err instanceof OtherDeviceError) lost = err
        else console.warn('Stash: could not say that this device is at work', err)
      })
    }
    if (Date.now() - (this.job.worker?.at ?? 0) > WORKER_SAYS_MS) say()
    const timer = setInterval(say, WORKER_SAYS_MS)
    try {
      return await fn()
    } finally {
      clearInterval(timer)
      await said
      if (lost) this.takenOver = lost
    }
  }
  private takenOver: OtherDeviceError | null = null

  private setStep(step: number): Promise<void> {
    return this.save((job) => ({ ...job, step: Math.max(job.step, step) }))
  }

  private async reload(): Promise<void> {
    this.snap = await this.ports.drive()
    this.ctx = contextOf(this.ports, this.snap)
  }

  private folder(id: string): StopFolder | undefined {
    return this.job.folders.find((f) => f.id === id)
  }

  private async addOpen(files: OpenFile[]): Promise<number> {
    const fresh = files.filter((f) => !this.open.has(f.d))
    for (let i = 0; i < fresh.length; i += FILES_PER_PART) {
      const part = fresh.slice(i, i + FILES_PER_PART)
      const n = this.job.parts
      await updateOwner<OpenFile[]>(this.ctx, partName(this.job.folderId, n), (now) => [...(now ?? []).filter((x) => !part.some((p) => p.d === x.d)), ...part])
      await this.save((job) => ({ ...job, parts: Math.max(job.parts, n + 1) }))
      for (const f of part) this.open.set(f.d, f)
    }
    return fresh.length
  }

  // ── Steps 1, 3 and 4: the rings ──────────────────────────────────────────

  /** A folder's old ring: 'closed' once it is, null when it never had one. */
  private async oldRing(f: StopFolder): Promise<Ring | 'closed' | null> {
    const ev = await latest(this.ctx, SEALED_FOLDER_KIND, await ringD(keyOf(f.old.key), f.id))
    if (!ev) return null
    try {
      return await openRing(ev, keyOf(f.old.key), f.id)
    } catch (err) {
      if (err instanceof FolderClosedError) return 'closed'
      throw err
    }
  }

  /**
   * Carry what the old ring holds into the new one and into `open`. Adds only:
   * from the switch on, other devices write the new ring too. A subfolder that
   * appeared since is taken into the stop, rings, keys and all.
   */
  private async carry(f: StopFolder): Promise<number> {
    const ring = await this.oldRing(f)
    if (ring === 'closed') return 0
    const old = ring ?? emptyRing()
    const late = old.folders.filter((e) => !this.folder(e.id) && !this.job.kept.includes(e.id))
    // Saved before any use, so that a key that is in a ring is never forgotten.
    for (const e of late) {
      await this.save((job) => (job.folders.some((x) => x.id === e.id) ? job : { ...job, folders: [...job.folders, replacement(e.id, f.id, e.d, e.key)] }))
      this.ctx.parents.set(e.id, f.id)
      this.ctx.folderKeys.set(e.id, e.key)
    }
    let added = await this.addOpen(old.files.map(({ d, id }) => ({ d, id })))
    for (const e of late) added += await this.copy(this.folder(e.id)!)

    const entries = old.folders.map((e): RingEntry => this.nextEntry(e.id) ?? e)
    await this.writeNewRing(f, (r) => ({
      files: [...r.files, ...old.files.filter((e) => !r.files.some((x) => x.d === e.d))],
      folders: [...r.folders.filter((x) => !this.isOldEntry(x)), ...entries.filter((e) => !r.folders.some((x) => x.d === e.d))],
      tombstones: [...r.tombstones, ...old.tombstones.filter((t) => !r.tombstones.some((x) => x.d === t.d))],
    }))
    return added
  }

  private nextEntry(id: string): RingEntry | null {
    const f = this.folder(id)
    return f ? { d: f.next.d, id, key: keyOf(f.next.key) } : null
  }

  private isOldEntry(e: RingEntry): boolean {
    return this.folder(e.id)?.old.d === e.d
  }

  private writeNewRing(f: StopFolder, change: (ring: Ring) => Ring): Promise<void> {
    return ringD(keyOf(f.next.key), f.id).then((d) =>
      rewrite(this.ctx, d, async (current) => {
        const ring = current ? await openRing(current, keyOf(f.next.key), f.id) : emptyRing()
        return sealRing({ folderKey: keyOf(f.next.key), folderId: f.id, ...change(ring) })
      }),
    )
  }

  /** A folder's new record and ring. Before the switch the record is written again each time: it may have been renamed. */
  private async copy(f: StopFolder): Promise<number> {
    const had = await latest(this.ctx, SEALED_FOLDER_KIND, f.next.d)
    if (!had || this.job.step <= 3) {
      const old = await latest(this.ctx, SEALED_FOLDER_KIND, f.old.d)
      if (old) {
        const meta = await openFolderEvent(old, keyOf(f.old.key))
        const up = f.parentId ? (this.nextEntry(f.parentId)?.key ?? this.ctx.folderKeys.get(f.parentId)!) : await rootContainerKey(this.ctx.rootKey)
        const ev = await sealFolderEvent({ d: f.next.d, q: await folderQ(up, f.parentId ?? ''), folderKey: keyOf(f.next.key), meta })
        await this.ctx.publish(after(ev, had))
      }
    }
    return this.carry(f)
  }

  /** From the top down, and over those found on the way as well. */
  private async copyAll(): Promise<void> {
    for (let i = 0; i < this.job.folders.length; i++) await this.copy(this.job.folders[i])
  }

  private async switchKeys(): Promise<void> {
    const before = this.job.folders.length
    await this.copyAll()
    // People with a share of a subfolder that appeared since step 2 need its new key before the switch, too.
    if (this.job.folders.length > before) {
      await this.reload()
      await this.sendKeys(true)
    }
    await this.nameNewKey(this.job.folders[0])
  }

  /** The entry for a folder in its parent's ring names the new key: for the folder itself, this is the switch. */
  private async nameNewKey(f: StopFolder): Promise<void> {
    const entry = this.nextEntry(f.id)!
    const change = (r: Ring): Ring => ({ ...r, folders: [...r.folders.filter((x) => x.id !== f.id), entry] })
    const parent = f.parentId ? this.folder(f.parentId) : undefined
    if (parent) await this.writeNewRing(parent, change)
    else await updateRing(this.ctx, f.parentId, change)
    this.ctx.folderKeys.set(f.id, entry.key)
  }

  /** Close the old rings, each after carrying over what came in meanwhile. Returns how many files that were. */
  private async closeAll(): Promise<number> {
    let added = 0
    for (let i = 0; i < this.job.folders.length; i++) {
      const f = this.job.folders[i]
      const d = await ringD(keyOf(f.old.key), f.id)
      for (;;) {
        const seen = await latest(this.ctx, SEALED_FOLDER_KIND, d)
        if ((await this.oldRing(f)) === 'closed') break
        added += await this.carry(f)
        // Written to since it was carried over: carry again, do not close over it.
        const still = await latest(this.ctx, SEALED_FOLDER_KIND, d)
        if (still?.id !== seen?.id) continue
        await this.ctx.publish(after(await sealClosedRing({ folderKey: keyOf(f.old.key), folderId: f.id }), still))
      }
    }
    return added
  }

  // ── Steps 2, 5 and 7: the people ─────────────────────────────────────────

  private isRemovedFrom(folderId: string, person: string): boolean {
    return this.job.removed.includes(person) && !keepsOwn(this.ctx, this.job, folderId, person)
  }

  private async sendKeys(both: boolean): Promise<void> {
    for (const f of this.job.folders) {
      const name = this.snap.folders.find((x) => x.id === f.id)?.name
      for (const p of this.ctx.shareLists.get(f.id)?.people ?? []) {
        if (this.isRemovedFrom(f.id, p.pubkey)) continue
        const to = { id: p.share, pubkey: p.pubkey }
        const folder = { id: f.id, name: name ?? '' }
        // The old key first: until the switch the new ring is only a copy, and the job can stand still here.
        if (both) await this.ports.sendFolderKey(to, folder, keyOf(f.old.key), keyOf(f.next.key))
        else await this.ports.sendFolderKey(to, folder, keyOf(f.next.key))
      }
    }
  }

  private async withdraw(): Promise<void> {
    // The ones on the lists first: a share that cannot be read, below, must not keep them standing.
    const listed = this.job.folders.flatMap((f) => (this.ctx.shareLists.get(f.id)?.people ?? []).filter((p) => this.isRemovedFrom(f.id, p.pubkey)).map((p) => p.share))
    if (listed.length) await this.ports.withdrawShares([...new Set(listed)])
    const folderOf = new Map(this.snap.files.map((f) => [f.id!, f.folder_id as string]))
    for (const f of this.open.values()) if (!folderOf.has(f.id)) folderOf.set(f.id, this.job.folderId)
    const openIds = new Set([...this.open.values()].map((f) => f.id))
    const gone = (await this.ports.ownShares()).filter((s) =>
      s.type === 'folder'
        ? this.folder(s.target) && this.isRemovedFrom(s.target, s.pubkey)
        : openIds.has(s.target) && this.isRemovedFrom(folderOf.get(s.target)!, s.pubkey),
    )
    const rest = gone.map((s) => s.id).filter((id) => !listed.includes(id))
    if (rest.length) await this.ports.withdrawShares(rest)
    for (const f of this.job.folders) {
      if (!this.ctx.shareLists.get(f.id)?.people.some((p) => this.isRemovedFrom(f.id, p.pubkey))) continue
      await updateShareList(this.ctx, f.id, (l) => ({ ...l, people: l.people.filter((p) => !this.isRemovedFrom(f.id, p.pubkey)) }))
    }
  }

  // ── Steps 6 and 9: the look ──────────────────────────────────────────────

  /**
   * Another device may have read a ring before it was replaced and written it
   * back a moment later, whole. Reads everything afresh and puts that right.
   * True when it found a file a removed person can open.
   */
  private async look(wait: boolean): Promise<boolean> {
    if (wait) await this.ports.wait(LOOK_AFTER_MS)
    let found = await this.closeAll()
    await this.reload()
    for (const f of this.job.folders) {
      const named = this.snap.folderKeys.get(f.id)
      if (same(named, f.next.key)) continue
      // Not listed is not deleted: it may have been renamed while the drive was being read.
      if (named || !(await this.isGone(SEALED_FOLDER_KIND, f.next.d))) await this.nameNewKey(f)
    }
    // Recorded, but in no ring: its entry may have stood in an old ring until it was replaced.
    const lost = this.snap.files.filter((f) => f.in_no_ring && this.folder(f.folder_id as string))
    for (const file of lost) {
      const entry: RingEntry = { d: file.d as string, id: file.id!, key: this.snap.fileKeys.get(file.id!)! }
      await this.writeNewRing(this.folder(file.folder_id as string)!, (r) => ({ ...r, files: [...r.files.filter((x) => x.d !== entry.d), entry] }))
    }
    found += await this.addOpen(lost.map((f) => ({ d: f.d as string, id: f.id! })))
    return found > 0
  }

  // ── Step 8: the files ────────────────────────────────────────────────────

  /**
   * Deleted for good: somebody said so, in a deletion or a ring. That the
   * listing does not have it proves nothing (fetchAll reads in pages, and a
   * record can be replaced in between).
   */
  private async isGone(kind: number, d: string): Promise<boolean> {
    if (this.snap.tombstones.has(d)) return true
    return isDeletedForGood(this.ctx, kind, d)
  }

  /** The same for a file, or its new copy is there and the original is not. */
  private async isFileGone(d: string, id: string): Promise<boolean> {
    if (await this.isGone(SEALED_FILE_KIND, d)) return true
    return this.snap.files.some((f) => f.replaces === id) && !(await latest(this.ctx, SEALED_FILE_KIND, d))
  }

  private async replaceFiles(onProgress?: (p: StopProgress) => void, attempt = 1): Promise<void> {
    if (!this.open.size) return
    let missed = false
    await this.reload()
    this.failed.clear()
    const shares = await this.ports.ownShares()
    const files = new Map(this.snap.files.map((f) => [f.d as string, f]))
    const unreadable = new Map(this.snap.unreadable.map((u) => [u.d, u.reason]))
    for (let n = 0; n < this.job.parts; n++) {
      const part = (await readOwner<OpenFile[]>(this.ctx, partName(this.job.folderId, n))) ?? []
      if (!part.length) continue
      const over = new Set<string>()
      for (const { d, id } of part) {
        onProgress?.({ step: 8, open: this.open.size })
        const file = files.get(d)
        if (!file && unreadable.has(d)) {
          this.failed.set(id, unreadable.get(d)!)
          continue
        }
        try {
          if (!file && !(await this.isFileGone(d, id))) {
            missed = true
            this.failed.set(id, 'It changed while your files were being read.')
            continue
          }
          if (file && this.open.has(d)) {
            await this.saying(() => this.ports.replaceFile(file, shares.filter((s) => s.type === 'file' && s.target === id && !this.isRemovedFrom(file.folder_id as string, s.pubkey)), this.job.seed))
          }
          over.add(d)
          this.open.delete(d)
        } catch (err) {
          if (err instanceof AccountChangedError) throw err
          this.failed.set(id, (err as Error).message)
        }
        // What is done stays done; the other device goes on from there.
        if (this.takenOver) throw this.takenOver
      }
      if (over.size) await updateOwner<OpenFile[]>(this.ctx, partName(this.job.folderId, n), (now) => (now ?? []).filter((f) => !over.has(f.d)))
    }
    if (missed && attempt < MISSED_ATTEMPTS) await this.replaceFiles(onProgress, attempt + 1)
  }

  /** The job itself last: as long as it is there, it is not done. */
  private async finish(): Promise<void> {
    // Its keys and its seed first: nothing needs them any more. A relay may keep
    // old versions all the same, so nothing rests on this.
    await this.save((job) => ({ ...job, folders: [], seed: undefined }))
    const names = [...Array(this.job.parts).keys()].map((n) => partName(this.job.folderId, n))
    const ds = await Promise.all([...names, stopJobName(this.job.folderId)].map((name) => ownerRecordD(this.ctx.rootKey, name)))
    for (const portion of inPortions(ds)) {
      // Not older than what it deletes, or it deletes nothing: a record is dated past the one it replaced.
      const now = await Promise.all(portion.map((d) => latest(this.ctx, SEALED_FOLDER_KIND, d)))
      const ev = deletion(this.ctx.pubkey, portion.map((d) => `${SEALED_FOLDER_KIND}:${d}`))
      ev.created_at = Math.max(ev.created_at, ...now.map((e) => e?.created_at ?? 0))
      await repeatOnTimeout(() => this.ctx.publish(ev))
    }
  }
}
