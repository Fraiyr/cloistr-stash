// Which stored blobs the signed-in user's records still name. Two records can
// name one blob: unencrypted files with the same contents have the same hash,
// and so does the public copy of a file kept unencrypted. Permanent delete and
// Unpublish ask here before they delete stored bytes (cloistr-audit,
// 2026-12-29: unpublishing such a copy deleted the original's bytes).

import { authPort, getSigner } from './authBridge'
import { loadOwnDrive, type DriveSnapshot } from './drive'
import { Keys, type AccountFence } from './keys'
import { Relay } from './relay'
import { SEALED_FILE_KIND } from './sealed'
import { Versioning } from './versioning'
import type { StashFile } from './types'

/** Whether a blob is still in use cannot be told, so nothing may be deleted. */
export class BlobUseUnknownError extends Error {
  constructor(reason: string) {
    super(`Could not check whether another file uses this data: ${reason}`)
    this.name = 'BlobUseUnknownError'
  }
}

export interface BlobUse {
  hashes: Set<string>
  /** Ids of the old-shape files whose record is still there. */
  plainIds: Set<string>
  /** The drive has sealed files, so the server cannot check for itself. */
  sealed: boolean
  /**
   * Sealed files that could not be opened. One of them may name any blob
   * stored UNENCRYPTED, so those must be kept. An encrypted blob is safe to
   * delete all the same: every upload, copy and re-encrypt has its own key,
   * so no other file can have the same bytes.
   */
  unread: number
}

/**
 * Every blob hash the user's records name now: each file's current blob and
 * its versions, Trash included, read fresh from the relay; and the versions
 * only this device's history knows. Throws BlobUseUnknownError when the read
 * fails; files it cannot open are counted in `unread`.
 * `exceptFileId` leaves one file out: a revoke, whose old record still stands.
 */
export async function hashesInUse(fence?: AccountFence, exceptFileId?: string): Promise<BlobUse> {
  const pubkey = authPort.pubkey
  if (!pubkey) throw new BlobUseUnknownError('not signed in')
  // Without the root key, every sealed file counts as unread; a drive with
  // none is still read in full.
  const rootKey = await Keys.getRootKey().catch(() => null)
  Keys.assertAccount(fence)
  let drive: DriveSnapshot
  try {
    drive = await loadOwnDrive((filters) => Relay.query(filters), pubkey, rootKey, {
      unwrapOwner: (envelope, d) => Keys.unwrapFileKeyFromOwner(envelope, d, getSigner()),
    })
  } catch (err) {
    throw new BlobUseUnknownError((err as Error).message)
  }
  Keys.assertAccount(fence)
  // Files under a folder or ring that cannot be opened are listed here too.
  const unread = drive.unreadable.filter((u) => u.kind === SEALED_FILE_KIND).length

  const used = new Set<string>()
  const files = drive.files.filter((f) => !exceptFileId || f.id !== exceptFileId)
  for (const file of files) {
    used.add(file.sha256)
    for (const v of (file.versions ?? []) as Array<{ sha256?: string }>) if (v.sha256) used.add(v.sha256)
  }
  if (typeof indexedDB !== 'undefined') {
    // The old app kept only a file's newest version on its record.
    for (const file of files) {
      if (file.sealed === true || !file.id) continue
      try {
        for (const v of await Versioning.getVersionHistory(file.id)) used.add(v.sha256)
      } catch (err) {
        throw new BlobUseUnknownError(`version history: ${(err as Error)?.message}`)
      }
    }
  }
  const plainIds = new Set(files.filter((f) => f.sealed !== true && f.id).map((f) => f.id!))
  return { hashes: used, plainIds, sealed: unread > 0 || drive.files.some((f) => f.sealed === true), unread }
}

/** Whether the file's bytes are encrypted, as its record says. */
export function isEncryptedFile(file: StashFile): boolean {
  return file.sealed === true || Boolean(file.encrypted) || Boolean(file.encryption)
}

/** A delete refused because the bytes are not there: for a retry, that is done. */
export function isAlreadyGone(err: unknown): boolean {
  const status = (err as { status?: unknown } | null)?.status
  return status === 404 || status === 410
}
