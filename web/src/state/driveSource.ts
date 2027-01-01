// The web app's file listing: the owner's whole drive from the relay in one
// REQ by author and kind, cut into folder levels locally. Replaces /api/files
// and /api/folders (drive interop Phase 1). Goes through this device's drive
// index (stash-core driveIndex), so a load fetches only what changed.
//
// One page load asks from the file list, the folder tree and the views at
// once, so calls share the read already running for that account, but only
// while nothing has been published since it began (a refresh after a write
// must see the write) and the account has not signed out since (S1).
import type { DriveSnapshot } from '@cloistr/stash-core/drive'
import { defaultDriveIndexStore, driveIndexGeneration, loadOwnDriveIndexed } from '@cloistr/stash-core/driveIndex'
import { Keys } from '@cloistr/stash-core/keys'
import { Relay } from '@cloistr/stash-core/relay'
import { getSigner } from '@cloistr/stash-core/authBridge'
import { rememberDrive } from '@cloistr/stash-core/sealedDrive'
import type { StashFile, StashFolder } from './types'

const indexStore = defaultDriveIndexStore()
const running = new Map<string, { epoch: string; drive: Promise<DriveSnapshot> }>()

export function fetchDrive(pubkey: string): Promise<DriveSnapshot> {
  const epoch = `${Relay.published}:${driveIndexGeneration(pubkey)}`
  const had = running.get(pubkey)
  if (had && had.epoch === epoch) return had.drive
  const drive = readDrive(pubkey).finally(() => {
    if (running.get(pubkey)?.drive === drive) running.delete(pubkey)
  })
  running.set(pubkey, { epoch, drive })
  return drive
}

async function readDrive(pubkey: string): Promise<DriveSnapshot> {
  const generation = driveIndexGeneration(pubkey)
  // Without the root key, old-shape files still list; sealed ones come back
  // in `unreadable` (the signer may be down; that must not empty the drive).
  let rootKey: Uint8Array | null = null
  try {
    rootKey = await Keys.getRootKey()
  } catch (err) {
    console.warn('fetchDrive: root key unavailable, listing old-shape items only -', (err as Error).message)
  }
  const drive = await loadOwnDriveIndexed((filters) => Relay.query(filters), pubkey, rootKey, {
    store: indexStore,
    generation,
    // A file whose ring entry was lost still reaches its owner (one signer call each).
    unwrapOwner: (envelope, d) => Keys.unwrapFileKeyFromOwner(envelope, d, getSigner()),
  })
  if (drive.unreadable.length) console.warn('fetchDrive: unreadable items', drive.unreadable)
  // Writes take their shape and their keys from this listing; not from one
  // begun before a sign-out.
  if (driveIndexGeneration(pubkey) === generation) rememberDrive(pubkey, drive)
  return drive
}

const readInFull = (drive: DriveSnapshot) => drive.shape !== 'unknown' && drive.unreadable.length === 0

/** The same for old-shape folders whose parent folder no longer exists. */
export function strandedFolders(drive: DriveSnapshot): StashFolder[] {
  if (!readInFull(drive)) return []
  const folders = new Set(drive.folders.map((f) => f.id))
  return drive.folders.filter((f) => f.sealed !== true && f.parent_id && !folders.has(f.parent_id))
}

/**
 * Live old-shape files whose folder no longer exists: folder deletes before
 * !284 left them so, in no list at all (spec R52). None while part of the
 * drive could not be read, when their folder may just be missing from it.
 */
export function strandedFiles(drive: DriveSnapshot): StashFile[] {
  if (!readInFull(drive)) return []
  const folders = new Set(drive.folders.map((f) => f.id))
  return drive.files.filter((f) => f.sealed !== true && f.folder_id && !folders.has(f.folder_id as string) && !f.deleted_at)
}

/**
 * Files directly in `folderId` ('' = root), trashed ones left out. The root
 * lists stranded files too, as they are: their old folder id is still what
 * the oldest ones are decrypted with.
 */
export function filesIn(drive: DriveSnapshot, folderId: string): StashFile[] {
  const here = drive.files.filter((f) => ((f.folder_id as string | undefined) || '') === folderId && !f.deleted_at)
  return folderId ? here : [...here, ...strandedFiles(drive)]
}

/** Folders directly under `parentId` ('' = root, stranded ones too). */
export function foldersIn(drive: DriveSnapshot, parentId: string): StashFolder[] {
  const here = drive.folders.filter((f) => (f.parent_id || '') === parentId)
  return parentId ? here : [...here, ...strandedFolders(drive)]
}

/** The files changed last, newest first, from every folder; trashed ones left out. */
export function recentFiles(drive: DriveSnapshot, limit: number): StashFile[] {
  const at = (f: StashFile) => (typeof f.created_at === 'number' ? f.created_at : 0)
  return drive.files
    .filter((f) => !f.deleted_at)
    .sort((a, b) => at(b) - at(a))
    .slice(0, limit)
}

/**
 * The drive's own entries for search hits, in hit order. A hit is an index
 * record with no folder, key or author, so acting on it would pick the wrong
 * key. Trashed files and ones no longer in the drive are left out.
 */
export function filesFound(drive: DriveSnapshot, hits: ReadonlyArray<{ fileId: string }>): StashFile[] {
  const live = new Map(drive.files.filter((f) => !f.deleted_at).map((f) => [f.id, f]))
  return hits.flatMap((h) => live.get(h.fileId) ?? [])
}

/**
 * Search results for `query`: live files whose current name contains every
 * word of the query (case ignored), then the index's content hits that are
 * not already listed. Names come from the drive itself, never the search
 * index, so a file uploaded on another device, or renamed, is found by its
 * name even before this browser has indexed it.
 */
export function searchDrive(drive: DriveSnapshot, query: string, hits: ReadonlyArray<{ fileId: string }>): StashFile[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const live = drive.files.filter((f) => !f.deleted_at)
  const byName = live.filter((f) => {
    const name = (f.name ?? '').toLowerCase()
    return words.every((w) => name.includes(w))
  })
  const seen = new Set(byName.map((f) => f.id))
  return [...byName, ...filesFound(drive, hits).filter((f) => !seen.has(f.id))]
}
