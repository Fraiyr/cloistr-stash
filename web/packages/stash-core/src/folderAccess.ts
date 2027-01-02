// Who can open what through a shared folder, read from the owner's listing
// (specs/folder-sharing). Only reads: what a dialog has to say before it does
// anything. The doing is in stopSharing.ts.

import type { DriveSnapshot } from './drive'
import { blobsOf } from './operations'
import type { ShareList, StopJob } from './sealed'
import type { OwnShare } from './stopSharing'
import type { StashFile } from './types'

export interface NamedFolder {
  id: string
  name: string
}

const nameOf = (snap: DriveSnapshot, id: string): NamedFolder => ({ id, name: snap.folders.find((f) => f.id === id)?.name ?? 'a folder' })
const folderOf = (file: StashFile) => (file.folder_id as string | undefined) || ''

/** Every item is sealed, not only the drive's shape: sealing can have stopped partway (F18). */
export const isFullySealed = (snap: DriveSnapshot): boolean =>
  snap.shape === 'sealed' && snap.files.every((f) => f.sealed === true) && snap.folders.every((f) => f.sealed === true)

/** The folder and every one below it. */
export function foldersFrom(snap: DriveSnapshot, folderId: string): Set<string> {
  const ids = new Set([folderId])
  for (let size = -1; size !== ids.size; ) {
    size = ids.size
    for (const f of snap.folders) if (f.parent_id && ids.has(f.parent_id)) ids.add(f.id)
  }
  return ids
}

/** From `folderId` up to the top, itself first. */
function wayUp(snap: DriveSnapshot, folderId: string): string[] {
  const way: string[] = []
  for (let id: string | undefined = folderId; id && !way.includes(id); id = snap.folders.find((f) => f.id === id)?.parent_id) way.push(id)
  return way
}

/** What is in a folder at any depth, Trash left out (F2). */
export function folderContents(snap: DriveSnapshot, folderId: string): { files: number; subfolders: number } {
  const inside = foldersFrom(snap, folderId)
  return { files: snap.files.filter((f) => inside.has(folderOf(f)) && !f.deleted_at).length, subfolders: inside.size - 1 }
}

/** A share list or a stop could not be read: who has access is not known, and nothing may say it is (F12). */
export const accessUnknown = (snap: DriveSnapshot): boolean => snap.unreadable.some((u) => /^(stop|shares):/.test(u.reason))

export interface FolderAccess {
  people: ShareList['people']
  /** Folders above it that are shared, the nearest first. */
  through: (NamedFolder & { people: string[] })[]
  /** Files that were moved out and are still open to these people. */
  left: { d: string; name: string; people: string[] }[]
  /** A stop for this folder that is not finished. */
  stop?: StopJob
  /** One for a folder above it or inside it, which has to be finished first (F8a). */
  blockedBy?: NamedFolder
}

export function folderAccess(snap: DriveSnapshot, folderId: string): FolderAccess {
  const way = wayUp(snap, folderId)
  const inside = foldersFrom(snap, folderId)
  const list = snap.shareLists.get(folderId)
  const names = new Map(snap.files.map((f) => [f.d as string, f.name]))
  const other = [...snap.stopJobs.keys()].find((id) => id !== folderId && (way.includes(id) || inside.has(id)))
  return {
    people: list?.people ?? [],
    through: sharedAbove(snap, way.slice(1)),
    left: (list?.left ?? []).map((l) => ({ d: l.d, name: names.get(l.d) ?? 'a file that cannot be read', people: l.people })),
    stop: snap.stopJobs.get(folderId),
    ...(other ? { blockedBy: nameOf(snap, other) } : {}),
  }
}

const sharedAbove = (snap: DriveSnapshot, ids: string[]) =>
  ids.flatMap((id) => {
    const people = snap.shareLists.get(id)?.people.map((p) => p.pubkey) ?? []
    return people.length ? [{ ...nameOf(snap, id), people }] : []
  })

/** The shared folders a file is open through: those it is in, and those it was moved out of (F7). */
export function fileAccess(snap: DriveSnapshot, file: StashFile): { through: FolderAccess['through']; movedOutOf: FolderAccess['through'] } {
  return {
    through: sharedAbove(snap, wayUp(snap, folderOf(file))),
    movedOutOf: [...snap.shareLists].flatMap(([id, l]) => {
      const people = l.left.find((x) => x.d === file.d)?.people
      return people?.length ? [{ ...nameOf(snap, id), people }] : []
    }),
  }
}

/** Shared folders a file leaves by this move, and who can open it after all (F5). */
export function leavingBy(snap: DriveSnapshot, file: StashFile, to: string): FolderAccess['through'] {
  if (file.sealed !== true || folderOf(file) === to) return []
  const stays = wayUp(snap, to)
  return sharedAbove(snap, wayUp(snap, folderOf(file)).filter((id) => !stays.includes(id)))
}

/** The same for the shared folders it comes into by the move (F4). */
export function enteringBy(snap: DriveSnapshot, file: StashFile, to: string): FolderAccess['through'] {
  const was = wayUp(snap, folderOf(file))
  return sharedAbove(snap, wayUp(snap, to).filter((id) => !was.includes(id)))
}

/** How many people can open what is put into this folder (F4). */
export const peopleIn = (snap: DriveSnapshot, folderId: string): number =>
  new Set(sharedAbove(snap, wayUp(snap, folderId)).flatMap((f) => f.people)).size

/** What stopping does, said before it starts (F9, F8, F14). */
export interface StopPlan {
  files: number
  /** Bytes to download, encrypt and upload again. */
  size: number
  /** Free space it needs while it works: a file is there twice until its original goes. */
  room: number
  versions: number
  /** Who keeps access to the folder. */
  stay: string[]
  /** Shares of subfolders a removed person has as well: asked about. */
  own: (NamedFolder & { pubkey: string })[]
  /** Shares of single files inside that end with it. */
  fileShares: number
  /** Folders above that are shared with a removed person: one of these has to be stopped first. */
  above: NamedFolder[]
}

export function stopPlan(snap: DriveSnapshot, shares: OwnShare[], folderId: string, removed: string[]): StopPlan {
  const inside = foldersFrom(snap, folderId)
  const list = snap.shareLists.get(folderId)
  const left = new Set(list?.left.filter((l) => l.people.some((p) => removed.includes(p))).map((l) => l.d))
  // Files in Trash as well: the person can open those too.
  const files = snap.files.filter((f) => inside.has(folderOf(f)) || left.has(f.d as string))
  const ids = new Set(files.map((f) => f.id))
  const locked = snap.unreadable.filter((u) => u.in !== undefined && inside.has(u.in)).length
  return {
    files: files.length + locked,
    size: files.reduce((n, f) => n + (f.encrypted_size ?? f.size ?? 0), 0),
    room: Math.max(0, ...files.map((f) => f.encrypted_size ?? f.size ?? 0)),
    versions: files.reduce((n, f) => n + new Set(blobsOf(f).filter((sha) => sha !== f.sha256)).size, 0),
    stay: (list?.people ?? []).map((p) => p.pubkey).filter((p) => !removed.includes(p)),
    own: [...inside].flatMap((id) =>
      id === folderId ? [] : (snap.shareLists.get(id)?.people ?? []).filter((p) => removed.includes(p.pubkey)).map((p) => ({ ...nameOf(snap, id), pubkey: p.pubkey })),
    ),
    fileShares: shares.filter((s) => s.type === 'file' && ids.has(s.target) && removed.includes(s.pubkey)).length,
    above: sharedAbove(snap, wayUp(snap, folderId).slice(1)).filter((f) => f.people.some((p) => removed.includes(p))).map(({ id, name }) => ({ id, name })),
  }
}
