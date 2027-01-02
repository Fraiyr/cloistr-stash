// What stopSharing.ts needs from outside, for the signed-in account: the real
// relay, file server and signer (specs/folder-sharing).

import { authPort, getSigner } from './authBridge'
import { signerAnswers } from './blobUse'
import { Crypto } from './crypto'
import { fetchAll, loadOwnDrive, type DriveSnapshot } from './drive'
import { after, latest } from './driveWrite'
import { AccountChangedError, Keys, type AccountFence } from './keys'
import { Relay } from './relay'
import { accountPorts, rememberDrive } from './sealedDrive'
import { RevokeIncompleteError, SHARE_KIND, Sharing, type PendingRevoke } from './sharing'
import type { OwnShare, StopPorts } from './stopSharing'
import type { StashFile } from './types'

const DELETE_KIND = 5

/**
 * Shares of ours that cannot be opened, though the signer works: damaged, or
 * another app's under the same kind. Who has access is not known until they are
 * read or withdrawn (StopPorts.withdrawShares), which needs their id only.
 */
export class UnreadableSharesError extends Error {
  constructor(readonly shares: { id: string; pubkey: string; createdAt: number }[]) {
    super(`${countShares(shares.length)} could not be read, so who has access is not known.`)
    this.name = 'UnreadableSharesError'
  }
}
const countShares = (n: number) => (n === 1 ? '1 of your shares' : `${n} of your shares`)

const DEVICE_KEY = 'cloistr-stash-device'
let device: string | null = null
/** Kept in this browser, so that after a reload it is not taken for another device. */
function deviceId(): string {
  try {
    device = localStorage.getItem(DEVICE_KEY) ?? device
    device ??= Crypto.generateFileId()
    localStorage.setItem(DEVICE_KEY, device)
  } catch {
    device ??= Crypto.generateFileId() // no storage: known until the reload
  }
  return device
}

/** Bound to the account signed in now: once it changes, everything here refuses. */
export async function stopPorts(): Promise<StopPorts> {
  const pubkey = authPort.pubkey
  if (!pubkey) throw new Error('Not connected')
  const fence = Keys.accountFence() ?? undefined
  const rootKey = await Keys.getRootKey()
  Keys.assertAccount(fence)
  const ports = accountPorts(pubkey, fence)
  let listed: DriveSnapshot | null = null

  return {
    ...ports,
    rootKey,

    async drive() {
      const snap = await loadOwnDrive((f) => Relay.query(f), pubkey, rootKey, {
        unwrapOwner: (envelope, d) => Keys.unwrapFileKeyFromOwner(envelope, d, getSigner()),
      })
      Keys.assertAccount(fence)
      // Writes take their keys from the last listing (writeContext).
      rememberDrive(pubkey, snap)
      return (listed = snap)
    },

    ownShares: () => ownShares(pubkey, fence),

    async sendFolderKey(to, folder, key, next) {
      const sealed = async (k: Uint8Array) => {
        Keys.assertAccount(fence)
        // Never the older encryption, which Keys.selfEncrypt falls back to.
        return authPort.nip44Encrypt(to.pubkey, Crypto.bytesToHex(k))
      }
      const content = JSON.stringify({
        type: 'folder',
        folderId: folder.id,
        folderName: folder.name,
        folderKey: await sealed(key),
        ...(next ? { nextKey: await sealed(next) } : {}),
        message: '',
        permission: Sharing.PERMISSION_DOWNLOAD,
        expiresAt: null,
      })
      Keys.assertAccount(fence)
      const ev = {
        kind: SHARE_KIND,
        created_at: 0,
        tags: [['d', to.id], ['p', to.pubkey]],
        content: await authPort.nip44Encrypt(to.pubkey, content),
      }
      await ports.publish(after(ev, await latest(ports, SHARE_KIND, to.id)))
    },

    withdrawShares: (ids) => Sharing.withdrawShares(ids, fence),

    async replaceFile(file, reissue, seed) {
      try {
        const begun = await unfinished(file, listed, pubkey, reissue)
        if (begun) await Sharing.completeRevoke(begun, fence)
        else await Sharing.replaceWithNewCopy(file, false, undefined, reissue, seed)
      } catch (err) {
        if (err instanceof RevokeIncompleteError && err.reason instanceof AccountChangedError) throw err.reason
        throw err
      }
    },

    device: deviceId(),

    wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  }
}

/** A new copy of this file that is there already, made here or on another device, with the original still to go. */
async function unfinished(file: StashFile, drive: DriveSnapshot | null, pubkey: string, reissue: OwnShare[]): Promise<PendingRevoke | null> {
  // Changed since: that copy is of older contents. How far it got stands; who keeps the file is asked anew.
  const here = Sharing.pendingRevoke(file.id!)
  if (here && here.pubkey === pubkey && here.stage !== 'not-started' && here.oldSha256 === file.sha256) return { ...here, reissue }
  const copy = drive?.files.find((f) => f.replaces === file.id)
  if (!copy) return null
  if (copy.plaintext_hash !== file.plaintext_hash) {
    throw new Error(`There are two copies of “${file.name}” and one was changed since. Delete the one you do not need for good, then try again.`)
  }
  return {
    stage: 'old-copy-remains',
    pubkey,
    fileId: file.id!,
    oldSha256: file.sha256,
    oldVersions: await Sharing.earlierVersions(file),
    oldEncrypted: true,
    oldSealed: { d: file.d as string, folderId: (file.folder_id as string) || null },
    newFileId: copy.id,
    newHash: copy.sha256,
    reissue,
  }
}

/**
 * Every share of ours that stands. One that cannot be read is an error, never
 * left out: a person could keep or lose access without anybody being told.
 */
async function ownShares(pubkey: string, fence?: AccountFence): Promise<OwnShare[]> {
  const events = await fetchAll((f) => Relay.query(f), { kinds: [DELETE_KIND, SHARE_KIND], authors: [pubkey] })
  const own = events.filter((e) => e.pubkey === pubkey)
  const tag = (e: { tags: string[][] }, name: string) => e.tags.find((t) => t[0] === name)?.[1]
  // An id is never used again once withdrawn, so a deletion counts whatever its date.
  const gone = new Set(own.filter((e) => e.kind === DELETE_KIND).flatMap((e) => e.tags.filter((t) => t[0] === 'a' || t[0] === 'e').map((t) => t[1])))
  const newest = new Map<string, (typeof own)[number]>()
  for (const e of own) {
    const d = tag(e, 'd')
    if (e.kind !== SHARE_KIND || !d || gone.has(e.id) || gone.has(`${SHARE_KIND}:${pubkey}:${d}`)) continue
    const had = newest.get(d)
    if (!had || e.created_at > had.created_at || (e.created_at === had.created_at && e.id < had.id)) newest.set(d, e)
  }
  type Share = [string, (typeof own)[number]]
  const out: OwnShare[] = []
  /** Opens what it can into `out`; the rest comes back. */
  const open = async (shares: Share[]): Promise<Share[]> => {
    const unread: Share[] = []
    for (const [id, e] of shares) {
      const person = tag(e, 'p')!
      Keys.assertAccount(fence)
      try {
        const c = JSON.parse(await Sharing.decryptFromSender(person, e.content)) as { type?: string; fileId?: string; folderId?: string; permission?: string; expiresAt?: number | null }
        const type = c.type === 'folder' ? 'folder' : 'file'
        const target = type === 'folder' ? c.folderId : c.fileId
        if (!target) throw new Error('names nothing')
        out.push({ id, pubkey: person, type, target, permission: c.permission, expiresAt: c.expiresAt ?? null })
      } catch (err) {
        console.warn('Stash: a share could not be read', err)
        unread.push([id, e])
      }
    }
    return unread
  }
  let unread = await open([...newest].filter(([, e]) => tag(e, 'p') && Number(tag(e, 'expiration') ?? Infinity) > Date.now() / 1000))
  if (!unread.length) return out
  // A signer that stopped answering halfway leaves healthy shares unread, and
  // withdrawing those would take access away. Damaged is only what does not
  // open while the signer is seen to work, before and after.
  let works = await signerAnswers()
  if (works) unread = await open(unread)
  if (works && unread.length) works = await signerAnswers()
  if (!works) throw new Error(`${countShares(unread.length)} could not be read, so who has access is not known. Check that your signer is connected, and try again.`)
  if (unread.length) throw new UnreadableSharesError(unread.map(([id, e]) => ({ id, pubkey: tag(e, 'p')!, createdAt: e.created_at })))
  return out
}
