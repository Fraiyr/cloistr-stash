// File/folder mutation operations, ported from app.js (moveToTrash, bulkDelete
// folder branch). Deletes are soft for files (re-publish encrypted metadata
// with deletedAt) and a batched kind:5 (NIP-09) event for folders.

import { API } from './api'
import { Events } from './events'
import { Versioning } from './versioning'
import { authPort, getSigner } from './authBridge'
import { editOwnEvent, setTag, type EventDraft } from './editEvent'
import { Keys, AccountChangedError, type AccountFence } from './keys'
import { fileKeyFor } from './fileKey'
import { Crypto } from './crypto'
import { inPortions, NAMES_PER_DELETION, repeatOnTimeout } from './deletions'
import { hashesInUse, isAlreadyGone, isEncryptedFile, MayBeUsedError, type BlobUse } from './blobUse'
import type { StashFile, StashFolder } from './types'
import * as Sealed from './driveWrite'
import type { SealedFileMeta } from './sealed'
import { fileRef, folderRef, sealedFolder, subtreeOf, writeContext, writesSealed } from './sealedDrive'

export const delay = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

/** Throttle between relay publishes (relay rate-limits unknown pubkeys ~5/s). */
export const RELAY_THROTTLE_MS = 250

export function fileIdOf(file: StashFile): string {
  return (file.id ||
    (file.file_id as string) ||
    (file.fileId as string) ||
    (file.d as string) ||
    file.sha256) as string
}

export { EventUnavailableError as FileEventUnavailableError } from './editEvent'

interface FileEdit {
  name?: string
  /** '' or null moves to the root. */
  folderId?: string | null
  /** null clears it (restore). */
  deletedAt?: number | null
  userTags?: string[]
  ownerEnvelope?: string
}

/** A sealed file: re-seal its current event with one change (driveWrite.updateFile). */
async function editSealedFile(file: StashFile, change: (m: SealedFileMeta) => SealedFileMeta): Promise<void> {
  await Sealed.updateFile(await writeContext(), fileRef(file), change)
}

/** Re-publish a file's CURRENT relay event with one change (see editEvent.ts). */
async function editFileEvent(file: StashFile, edit: FileEdit): Promise<void> {
  if (file.sealed === true) {
    return editSealedFile(file, (m) => {
      if (edit.name !== undefined) m.name = edit.name
      if (edit.folderId !== undefined) m.folderId = edit.folderId || null
      if (edit.deletedAt !== undefined) {
        if (edit.deletedAt === null) delete m.deletedAt
        else m.deletedAt = edit.deletedAt
      }
      if (edit.userTags !== undefined) m.userTags = normaliseTags(edit.userTags)
      return m
    })
  }
  const fileId = fileIdOf(file)
  if (!fileId) throw new Error('Cannot edit: file has no ID')
  await editOwnEvent(30078, fileId, (draft) => {
    if (edit.name !== undefined) draft.content.name = edit.name
    if (edit.folderId !== undefined) setTag(draft, 'folder', edit.folderId || null)
    if (edit.deletedAt !== undefined) setDeletedAt(draft, edit.deletedAt)
    if (edit.userTags !== undefined) {
      draft.tags = draft.tags.filter((t) => t[0] !== 't')
      for (const t of normaliseTags(edit.userTags)) draft.tags.push(['t', t])
    }
    if (edit.ownerEnvelope !== undefined) setTag(draft, 'owner_key', edit.ownerEnvelope)
  })
}

/** Old shape: the trash date, in the content and as a tag. null clears it. */
function setDeletedAt(draft: EventDraft, at: number | null): void {
  if (at === null) delete draft.content.deleted_at
  else draft.content.deleted_at = at
  setTag(draft, 'deleted_at', at === null ? null : String(at))
}

const normaliseTags = (tags: string[]) => tags.map((t) => t.trim().toLowerCase()).filter(Boolean)

/** Soft-delete a file: re-publish its current event with deletedAt set. */
export async function softDeleteFile(file: StashFile): Promise<void> {
  await editFileEvent(file, { deletedAt: Math.floor(Date.now() / 1000) })
}

/** Part of the drive could not be read, so a folder's full contents are not known. */
export class FolderContentsUnknownError extends Error {
  readonly unread: number
  constructor(items: ReadonlyArray<{ d: string }>) {
    // The name of a sealed file is sealed with it, so its record id stands in.
    const ids = items.slice(0, 3).map((u) => u.d.slice(0, 8)).join(', ') + (items.length > 3 ? ', …' : '')
    const [what, name, may] = items.length === 1 ? ['1 file', 'its name is', 'it may'] : [`${items.length} files`, 'their names are', 'they may']
    super(
      `Nothing was deleted. ${what} in your Stash cannot be opened (record ${ids}; ${name} locked too), and ${may} be in this folder. ` +
        'Check that your signer is connected, reload and try again. ' +
        'If this keeps happening, delete the files in the folder one by one; the empty folder has to stay for now.',
    )
    this.name = 'FolderContentsUnknownError'
    this.unread = items.length
  }
}

/** A folder to delete is not in the listing: a sealed one is left out while the signer is unreachable. */
export class FolderNotListedError extends Error {
  constructor() {
    super('Nothing was deleted. The folder could not be read just now. Check that your signer is connected, reload and try again.')
    this.name = 'FolderNotListedError'
  }
}

/** `roots` and every folder below them. */
function withSubfolders(roots: string[], folders: StashFolder[]): Set<string> {
  const ids = new Set(roots)
  for (let size = -1; size !== ids.size; ) {
    size = ids.size
    for (const f of folders) if (f.parent_id && ids.has(f.parent_id)) ids.add(f.id)
  }
  return ids
}

/** The person was told what may be lost and said to go on (spec R48). */
export interface Anyway {
  anyway?: boolean
}

/** The files under these folders, at any depth. */
export function filesUnder(folderIds: string[], drive: { folders: StashFolder[]; files: StashFile[] }): StashFile[] {
  const doomed = withSubfolders(folderIds, drive.folders)
  return drive.files.filter((f) => doomed.has((f.folder_id as string) || ''))
}

/**
 * Delete folders. Every file under them, at any depth, first goes to Trash at
 * the root, so it can be restored and never points at a folder that is gone
 * (spec R25). A file that cannot be moved stops the delete with the folders
 * still there. `drive` is the current listing: read it just before.
 */
export async function deleteFolders(
  folderIds: string[],
  drive: { folders: StashFolder[]; files: StashFile[]; unreadable: ReadonlyArray<{ d: string }> },
  { anyway = false }: Anyway = {},
): Promise<void> {
  if (folderIds.length === 0) return
  const fence = Keys.accountFence() ?? undefined
  const listed = new Set(drive.folders.map((f) => f.id))
  if (folderIds.some((id) => !listed.has(id))) throw new FolderNotListedError()
  const doomed = withSubfolders(folderIds, drive.folders)
  // An unreadable sealed item names no folder, so it may be in one of these.
  if (!anyway && drive.unreadable.length > 0 && [...doomed].some((id) => sealedFolder(id))) throw new FolderContentsUnknownError(drive.unreadable)
  const at = Math.floor(Date.now() / 1000)
  for (const file of filesUnder(folderIds, drive)) {
    Keys.assertAccount(fence)
    // In Trash already: it only leaves the folder and keeps its own date.
    await relocateFile(file, '', file.deleted_at || file.deletedAt ? undefined : at)
    await delay(RELAY_THROTTLE_MS)
  }
  // A folder selected with one of its own subfolders goes once, with the parent.
  const tops = folderIds.filter((id) => !folderIds.some((o) => o !== id && withSubfolders([o], drive.folders).has(id)))
  const sealed = tops.filter((id) => sealedFolder(id))
  if (sealed.length) {
    Keys.assertAccount(fence)
    const ctx = await writeContext()
    for (const id of sealed) {
      // No files: they were just moved out, and naming them here would delete them.
      const { folders } = subtreeOf(id)
      await Sealed.deleteFolder(ctx, folderRef(id), sealedFolder(id)!.parent_id || null, { folders, files: [] })
    }
  }
  const plain = [...withSubfolders(tops, drive.folders)].filter((id) => !sealedFolder(id))
  if (plain.length === 0) return
  Keys.assertAccount(fence)
  // Deepest first: if it stops halfway, the folder is still listed to delete again.
  for (const portion of inPortions(plain.reverse())) {
    Keys.assertAccount(fence)
    const event = await Events.createBatchDeleteEvent([], portion)
    Keys.assertAccount(fence)
    await repeatOnTimeout(() => authPort.publishEvent(event))
  }
}

/** Rename a file: re-publish its current event with a new name. */
export async function renameFile(file: StashFile, newName: string): Promise<void> {
  if (!newName || newName === file.name) return
  await editFileEvent(file, { name: newName })
}

/**
 * Move a file: re-publish its current event with a new folder id ('' = root).
 * A legacy file has no owner_key and its key is derived from the folder it is
 * in, so moving it would change the key it is read with. Such a file first
 * gets its current key wrapped to the owner (owner_key), which is read first
 * from then on, wherever the file lives.
 */
export async function moveFile(file: StashFile, targetFolderId: string): Promise<void> {
  await relocateFile(file, targetFolderId)
}

/** Move a file and, in the same event, trash (a time) or restore (null) it; undefined leaves that alone. */
async function relocateFile(file: StashFile, targetFolderId: string, deletedAt?: number | null): Promise<void> {
  if (file.sealed === true) return editFileEvent(file, { folderId: targetFolderId || null, deletedAt })
  const fileId = fileIdOf(file)
  if (!fileId) throw new Error('Cannot move: file has no ID')
  const fence = Keys.accountFence() ?? undefined
  await editOwnEvent(30078, fileId, async (draft) => {
    const has = (name: string) => draft.tags.some((t) => t[0] === name && !!t[1])
    const fromFolder = draft.tags.find((t) => t[0] === 'folder')?.[1] || ''
    if (has('encrypted') && !has('owner_key') && (targetFolderId || '') !== fromFolder) {
      const key = await fileKeyFor({ id: fileId, folder: fromFolder || undefined }, fence)
      try {
        Keys.assertAccount(fence)
        setTag(draft, 'owner_key', (await Keys.wrapFileKeyForOwner(key, fileId, getSigner())) as unknown as string)
      } finally {
        Crypto.wipeKey(key)
      }
    }
    setTag(draft, 'folder', targetFolderId || null)
    if (deletedAt !== undefined) setDeletedAt(draft, deletedAt)
  }, fence)
}

/**
 * Restore a file from trash: re-publish its current event WITHOUT deletedAt,
 * so the file reappears in My Files. When its folder no longer exists
 * (`folderGone`) it comes back at the root, where it can be seen.
 */
export async function restoreFile(file: StashFile, folderGone = false): Promise<void> {
  if (folderGone) await relocateFile(file, '', null)
  else await editFileEvent(file, { deletedAt: null })
}

/** A permanent delete removed the record but not every blob it pointed at. */
export class BlobDeleteError extends Error {
  constructor(readonly sha256s: string[]) {
    super(`Deleted, but ${sha256s.length} stored blob(s) could not be removed`)
    this.name = 'BlobDeleteError'
  }
}

const BLOB_HASH = /^[0-9a-f]{64}$/

/** Every blob a file points at: its current blob and each recorded version's. */
export function blobsOf(file: StashFile): string[] {
  const versions = Array.isArray(file.versions) ? (file.versions as Array<{ sha256?: string }>) : []
  return [file.sha256, ...versions.map((v) => v.sha256)].filter((s): s is string => BLOB_HASH.test(s ?? ''))
}

/**
 * Version blobs this device's history names for the file. The old vanilla app
 * kept only the newest 'v' tag on the event, so older ones are named only here.
 * Best effort: no history (or no IndexedDB) means none.
 */
async function localVersionBlobs(file: StashFile): Promise<string[]> {
  try {
    const history = await Versioning.getVersionHistory(fileIdOf(file))
    return history.map((v) => v.sha256).filter((s) => BLOB_HASH.test(s ?? ''))
  } catch (err) {
    console.warn('deleteFileBlobs: no local version history', (err as Error).message)
    return []
  }
}

/** Every blob of a file, once each: current, recorded versions, this device's history. */
export async function allBlobsOf(file: StashFile): Promise<string[]> {
  return [...new Set([...blobsOf(file), ...(await localVersionBlobs(file))])]
}

/**
 * Delete these files' blobs from Blossom, each signed as the owner (kind 24242
 * t=delete): the ones the records name, and any version blob this device's
 * history names. A blob another of the owner's records still names is kept.
 * When the records cannot be read every blob is kept, and when only some of
 * them cannot, the blobs of files stored unencrypted are (BlobUse.unread). Tries every other blob, then throws
 * BlobDeleteError naming the ones left behind (not the ones still in use).
 * Call it only after the records are gone, or they count as users themselves.
 */
export async function deleteFileBlobs(files: StashFile[], fence?: AccountFence, { anyway = false }: Anyway = {}): Promise<void> {
  const failed: string[] = []
  const each = await Promise.all(files.map(allBlobsOf))
  const plain = new Set(each.filter((_, i) => !isEncryptedFile(files[i])).flat())
  // Read again every so often: a long Empty Trash must not act on an old answer.
  const RECHECK_EVERY = 20
  const blobs = [...new Set(each.flat())]
  if (blobs.length === 0) return
  let used: BlobUse | undefined
  for (const [i, sha256] of blobs.entries()) {
    if (i % RECHECK_EVERY === 0) {
      try {
        used = await hashesInUse(fence)
      } catch (err) {
        if (err instanceof AccountChangedError) throw err
        console.warn('deleteFileBlobs: keeping the remaining blobs -', (err as Error).message)
        throw new BlobDeleteError([...failed, ...blobs.slice(i)])
      }
    }
    if (used!.hashes.has(sha256)) continue
    if (used!.unread > 0 && plain.has(sha256) && !anyway) {
      console.warn('deleteFileBlobs: keeping an unencrypted blob:', used!.unread, 'file record(s) could not be read')
      failed.push(sha256)
      continue
    }
    try {
      Keys.assertAccount(fence)
      const authHeader = await authPort.createDeleteAuth(sha256)
      Keys.assertAccount(fence)
      // In an old-shape drive the server checks the records too.
      await API.deleteFile(sha256, authHeader, { recordHandled: used!.sealed })
    } catch (err) {
      if (isAlreadyGone(err)) continue
      console.warn('deleteFileBlobs: could not delete blob', sha256.slice(0, 12), err)
      failed.push(sha256)
      if (err instanceof AccountChangedError) throw err
    }
  }
  if (failed.length > 0) throw new BlobDeleteError(failed)
}

/**
 * Delete old-shape records, a few per kind:5 (deletions.ts), and return the
 * files whose record is gone. A kind:5 naming many records can end half done (live 2026-12-30: the
 * publish timed out with some records gone and the kind:5 itself not kept), so
 * after a failure this reads back what is left and goes on with that, for as
 * long as each try gets further. `error` is set when some would not go.
 */
async function deletePlainRecords(files: StashFile[], fence?: AccountFence): Promise<{ gone: StashFile[]; error?: unknown }> {
  let left = files
  while (left.length > 0) {
    try {
      const portion = left.slice(0, NAMES_PER_DELETION)
      const event = await Events.createBatchDeleteEvent(portion.map(fileIdOf), [])
      Keys.assertAccount(fence)
      await repeatOnTimeout(() => authPort.publishEvent(event))
      left = left.slice(portion.length)
    } catch (error) {
      if (error instanceof AccountChangedError) throw error
      let still: StashFile[]
      try {
        const { plainIds } = await hashesInUse(fence)
        still = left.filter((f) => plainIds.has(fileIdOf(f)))
      } catch (err) {
        if (err instanceof AccountChangedError) throw err
        // Unknown which went: count none of these, so their bytes stay.
        return { gone: files.filter((f) => !left.includes(f)), error }
      }
      if (still.length === left.length) return { gone: files.filter((f) => !still.includes(f)), error }
      left = still
    }
  }
  return { gone: files }
}

/** Refuses, with every record still there, when data stored unencrypted may be a file's that cannot be read. */
async function assertMayGo(files: StashFile[], fence: AccountFence | undefined, { anyway }: Anyway): Promise<void> {
  if (anyway || files.every(isEncryptedFile)) return
  const { unread } = await hashesInUse(fence)
  if (unread > 0) throw new MayBeUsedError(unread)
}

/**
 * Permanently delete a file: delete its record (a kind:5 NIP-09 deletion, or
 * the sealed delete), then its blobs. Record first: a blob deleted before its
 * record leaves a listed file that can never open.
 */
export async function permanentDeleteFile(file: StashFile, opts: Anyway = {}): Promise<void> {
  const fence = Keys.accountFence() ?? undefined
  await assertMayGo([file], fence, opts)
  if (file.sealed === true) {
    await Sealed.deleteFile(await writeContext(), fileRef(file), (file.folder_id as string) || null)
  } else {
    const fileId = fileIdOf(file)
    if (!fileId) throw new Error('Cannot permanently delete: file has no ID')
    const { error } = await deletePlainRecords([file], fence)
    if (error !== undefined) throw error
  }
  await deleteFileBlobs([file], fence, opts)
}

/**
 * Permanently delete many files (Empty Trash): one kind:5 for the old-shape
 * records, the sealed delete for each sealed one (a kind:5 naming 30078:<id>
 * never reaches a sealed record), then the blobs of the files whose record
 * went. A record that will not delete keeps its blob, and its error wins.
 */
export async function permanentDeleteFiles(files: StashFile[], opts: Anyway = {}): Promise<void> {
  const fence = Keys.accountFence() ?? undefined
  await assertMayGo(files, fence, opts)
  const plain = files.filter((f) => f.sealed !== true && fileIdOf(f))
  const gone: StashFile[] = []
  let recordErr: unknown
  try {
    if (plain.length > 0) {
      const done = await deletePlainRecords(plain, fence)
      gone.push(...done.gone)
      if (done.error !== undefined) throw done.error
    }
    for (const file of files.filter((f) => f.sealed === true)) {
      await Sealed.deleteFile(await writeContext(), fileRef(file), (file.folder_id as string) || null)
      gone.push(file)
    }
  } catch (err) {
    recordErr = err
  }
  try {
    await deleteFileBlobs(gone, fence, opts)
  } catch (err) {
    if (recordErr === undefined) throw err
  }
  if (recordErr !== undefined) throw recordErr
}

/**
 * Set tags on a file: re-publish its current event with the new tag list.
 * Existing tags are replaced entirely. Pass [] to clear all tags.
 */
export async function setFileTags(file: StashFile, tags: string[]): Promise<void> {
  await editFileEvent(file, { userTags: tags })
}

/**
 * Rename a folder: re-publish its CURRENT relay event with a new name. Every
 * tag is kept, including the folder key ('key') and the wrapped file keys
 * ('wk') that rebuilding the event from the list row used to drop.
 */
export async function renameFolder(folder: StashFolder, newName: string): Promise<void> {
  if (!newName || newName === folder.name) return
  if (folder.sealed === true) {
    await Sealed.updateFolder(await writeContext(), folderRef(folder.id), (m) => ({ ...m, name: newName }))
    return
  }
  await editOwnEvent(30079, folder.id, (draft) => {
    draft.content.name = newName
  })
}

/**
 * Create a folder under `parentId` (null or '' = root) and return its id. In
 * a sealed drive the key is random and wrapped in the parent's ring; in an
 * old-shape drive it is generated and self-encrypted into the folder event.
 */
export async function createFolder(name: string, parentId: string | null): Promise<string> {
  const pubkey = authPort.pubkey
  if (!authPort.isConnected || !pubkey) throw new Error('Not connected')
  const folderId = Events.generateFolderId()
  const fence = Keys.accountFence() ?? undefined
  if (await writesSealed()) {
    await Sealed.createFolder(await writeContext(), { id: folderId, name: name.trim(), parentId: parentId || null })
    return folderId
  }
  Keys.assertAccount(fence)
  const folderKey = await Keys.generateFolderKey(folderId, fence)
  const encryptedFolderKey = await Keys.selfEncrypt(pubkey, Crypto.bytesToHex(folderKey))
  Keys.assertAccount(fence)
  const signedEvent = await Events.createEncryptedFolderEvent({
    id: folderId,
    name: name.trim(),
    parentId: parentId || undefined,
    encryptedFolderKey,
  })
  Keys.assertAccount(fence)
  await authPort.publishEvent(signedEvent)
  return folderId
}
