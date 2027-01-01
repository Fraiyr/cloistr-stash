// Which stored blobs the signed-in user's records still name. Two records can
// name one blob: unencrypted files with the same contents have the same hash,
// and so does the public copy of a file kept unencrypted. Permanent delete and
// Unpublish ask here before they delete stored bytes (cloistr-audit,
// 2026-12-29: unpublishing such a copy deleted the original's bytes).

import { API } from './api'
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

/**
 * Data stored unencrypted was kept: a file that cannot be opened may use it
 * too. The person may agree to lose those files (`agreed`, spec R48).
 */
export class MayBeUsedError extends Error {
  readonly unread: number
  /** @param ids The record ids of the files that cannot be opened. */
  constructor(readonly ids: readonly string[]) {
    const unread = ids.length
    super(
      `Nothing was removed. ${unread === 1 ? '1 of your files cannot be opened, and it' : `${unread} of your files cannot be opened, and one of them`} may use the same stored data. Check that your signer is connected, reload and try again.`,
    )
    this.name = 'MayBeUsedError'
    this.unread = unread
  }
}

/** What the person agreed to: the record ids of the unreadable files they were told about. Never "whatever cannot be read". */
export interface Agreed {
  agreed?: readonly string[]
}

/** The unreadable files that the person has not agreed to lose. */
export const notAgreed = (ids: readonly string[], agreed: readonly string[] = []): string[] => ids.filter((d) => !agreed.includes(d))

const SIGNER_WAIT_MS = 15_000

/**
 * Whether the signer works now: the root key is there and it encrypts and
 * decrypts. If not, files may be unreadable only for the moment, and nothing
 * is offered that would lose them for good.
 */
export async function signerAnswers(): Promise<boolean> {
  const me = authPort.pubkey
  if (!me) return false
  let timer: ReturnType<typeof setTimeout> | undefined
  const works = async () => {
    await Keys.getRootKey()
    return (await Keys.selfDecrypt(me, await Keys.selfEncrypt(me, 'stash'))) === 'stash'
  }
  try {
    return await Promise.race([works(), new Promise<boolean>((r) => (timer = setTimeout(() => r(false), SIGNER_WAIT_MS)))])
  } catch {
    return false
  } finally {
    clearTimeout(timer)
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
  /** Their record ids. */
  unreadIds: string[]
  /** The drive this was read from. */
  drive: DriveSnapshot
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
  const unreadIds = drive.unreadable.filter((u) => u.kind === SEALED_FILE_KIND).map((u) => u.d)
  const unread = unreadIds.length

  const used = new Set<string>()
  // A file's second record (being sealed) counts even when the file is left
  // out: its data must outlive it.
  const files = [...drive.files.filter((f) => !exceptFileId || f.id !== exceptFileId), ...drive.shadowed]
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
  return { hashes: used, plainIds, sealed: unread > 0 || [...drive.files, ...drive.shadowed].some((f) => f.sealed === true), unread, unreadIds, drive }
}

/**
 * Delete bytes that `used` says no record names. When the server cannot tell,
 * because it cannot read sealed records, everything is read again here first:
 * a record may have come since. False when one now names the bytes.
 */
export async function deleteUnused(
  sha256: string,
  used: BlobUse,
  opts: Agreed & { fence?: AccountFence; unencrypted: boolean },
): Promise<boolean> {
  Keys.assertAccount(opts.fence)
  const authHeader = await authPort.createDeleteAuth(sha256)
  Keys.assertAccount(opts.fence)
  try {
    // In a drive with sealed files the server would always refuse, so there it
    // is told that the records were read; elsewhere it checks as well.
    await API.deleteFile(sha256, authHeader, { recordHandled: used.sealed })
  } catch (err) {
    if (used.sealed || (err as { code?: unknown } | null)?.code !== 'cannot_tell') throw err
    const now = await hashesInUse(opts.fence)
    if (now.hashes.has(sha256)) return false
    // The server saw a sealed record. A read that shows none is behind.
    if (!now.sealed) throw new BlobUseUnknownError('the records read are not up to date. Nothing was removed; try again in a moment.')
    if (opts.unencrypted && notAgreed(now.unreadIds, opts.agreed).length > 0) throw new MayBeUsedError(now.unreadIds)
    Keys.assertAccount(opts.fence)
    await API.deleteFile(sha256, authHeader, { recordHandled: true })
  }
  return true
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
