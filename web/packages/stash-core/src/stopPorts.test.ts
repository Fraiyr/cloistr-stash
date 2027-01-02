// specs/folder-sharing, "Stop sharing", the whole way: the real sharing,
// re-encryption, writer and readers. Only relay, file server and signer are
// stand-ins. stopSharing.test.ts has the cases of the job itself; here it is
// what reaches the relay and the file server, and that a person opens contents.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SignedEvent } from './api'

type F = { kinds?: number[]; authors?: string[]; since?: number; until?: number; '#d'?: string[]; '#a'?: string[]; '#p'?: string[] }

const { ME, ROOT, relay, blobs, hook } = vi.hoisted(() => ({
  ME: 'a'.repeat(64),
  ROOT: new Uint8Array(32).fill(1),
  relay: { events: [] as SignedEvent[] },
  blobs: new Map<string, Uint8Array>(),
  hook: { as: 'a'.repeat(64), after: null as null | (() => Promise<void>), seq: 0, no44: false, used04: 0, refuseDelete: false, noIndex: false, onUpload: null as null | (() => Promise<void>), gap: null as null | (() => Promise<void>), opensLeft: Infinity },
}))
const ALICE = 'b'.repeat(64) // removed
const BOB = 'c'.repeat(64) // stays
const CAROL = 'd'.repeat(64) // has the subfolder only

const dOf = (e: { tags: string[][] }) => e.tags.find((t) => t[0] === 'd')?.[1]
const addr = (e: SignedEvent) => `${e.kind}:${e.pubkey}:${dOf(e)}`
function store(ev: SignedEvent) {
  if (ev.kind === 5) {
    const gone = new Set(ev.tags.filter((t) => t[0] === 'a').map((t) => t[1]))
    relay.events = relay.events.filter((e) => e.kind === 5 || !gone.has(addr(e)) || e.created_at > ev.created_at)
  } else {
    const had = relay.events.find((e) => e.kind !== 5 && addr(e) === addr(ev))
    if (had && (had.created_at > ev.created_at || (had.created_at === ev.created_at && had.id < ev.id))) return
    relay.events = relay.events.filter((e) => e !== had)
  }
  relay.events.push(ev)
}
const sign = (e: object) => ({ ...e, pubkey: hook.as, id: (++hook.seq).toString(16).padStart(64, '0'), sig: 's' }) as SignedEvent

vi.mock('./relay', () => {
  const has = (e: SignedEvent, name: string, want?: string[]) => !want || e.tags.some((t) => t[0] === name && want.includes(t[1]))
  const query = async (filters: F[]) =>
    relay.events.filter((e) =>
      filters.some(
        (f) =>
          (!f.kinds || f.kinds.includes(e.kind)) &&
          (!f.authors || f.authors.includes(e.pubkey)) &&
          has(e, 'd', f['#d']) && has(e, 'a', f['#a']) && has(e, 'p', f['#p']) &&
          e.created_at >= (f.since ?? 0) &&
          e.created_at <= (f.until ?? Infinity),
      ),
    )
  return { Relay: { query, subscribe: async (f: F) => (hook.noIndex ? Promise.reject(new Error('timeout')) : query([f])) } }
})
vi.mock('./authBridge', () => {
  // Opens for the two people it is between, as NIP-44 does.
  const seal = async (to: string, text: string) => `44:${[hook.as, to].sort().join(':')}:${btoa(text)}`
  const unseal = async (peer: string, text: string) => {
    if (hook.opensLeft-- <= 0) throw new Error('signer away')
    const [, a, b, body] = text.split(':')
    if ([hook.as, peer].sort().join(':') !== `${a}:${b}`) throw new Error('not for us')
    return atob(body)
  }
  const authPort = {
    isConnected: true,
    get pubkey() {
      return hook.as
    },
    nip44Encrypt: (to: string, text: string) => (hook.no44 ? Promise.reject(new Error('signer:no-nip44')) : seal(to, text)),
    nip44Decrypt: unseal,
    nip04Encrypt: (to: string, text: string) => (hook.used04++, seal(to, text)),
    nip04Decrypt: unseal,
    createUploadAuth: async () => 'Nostr x',
    createDeleteAuth: async () => 'Nostr x',
    signEvent: async (e: object) => sign(e),
    publishEvent: async (e: SignedEvent) => {
      const then = e.kind === 30078 ? hook.gap : null
      if (then) hook.gap = null
      await then?.()
      store(e)
      await hook.after?.()
    },
  }
  return { authPort, getSigner: () => ({ getPublicKey: async () => hook.as }) }
})
vi.mock('./api', async (real) => ({
  ...(await real<object>()),
  API: {
    uploadFile: async (file: Blob) => {
      const { Crypto } = await import('./crypto')
      const bytes = new Uint8Array(await file.arrayBuffer())
      const sha256 = await Crypto.hash(bytes)
      blobs.set(sha256, bytes)
      const then = hook.onUpload
      hook.onUpload = null
      await then?.()
      return { sha256 }
    },
    getDownloadURL: (sha: string) => `https://blossom.test/${sha}`,
    deleteFile: async (sha: string) => {
      if (hook.refuseDelete) throw new Error('file server away')
      if (!blobs.delete(sha)) throw Object.assign(new Error('gone'), { status: 404 })
      await hook.after?.()
    },
  },
}))
vi.mock('./search', () => ({ Search: { indexFile: async () => {} } }))
vi.mock('./keys', async (orig) => {
  const real = (await orig()) as { Keys: Record<string, unknown> }
  const { authPort } = await import('./authBridge')
  return {
    ...real,
    Keys: Object.assign(real.Keys, {
      auth: authPort,
      userPubkey: ME,
      getRootKey: async () => ROOT,
      accountFence: () => ({ pubkey: hook.as }),
      assertAccount: () => {},
      wrapFileKeyForOwner: async (k: Uint8Array, s: string) => `env.${s}.${btoa(String.fromCharCode(...k))}`,
      unwrapFileKeyFromOwner: async (e: string, s: string) => {
        const [, subject, key] = e.split('.')
        if (subject !== s || hook.as !== ME) throw new Error('not for this record')
        return Uint8Array.from(atob(key), (c) => c.charCodeAt(0))
      },
    }),
  }
})

import { Crypto } from './crypto'
import { loadOwnDrive, type DriveSnapshot } from './drive'
import { assertNotShared, createFolder, updateFile, withNewVersion } from './driveWrite'
import { Keys } from './keys'
import { Relay } from './relay'
import { moveFile } from './operations'
import { SEALED_FILE_KIND, ringD, sealRing, openRing } from './sealed'
import { deleteFolders, permanentDeleteFile, renameFile } from './operations'
import { openOwnerRecord, ownerRecordD, stopJobName, type StopJob } from './sealed'
import { fileRef, forgetDrive, rememberDrive, writeContext } from './sealedDrive'
import { SHARE_KIND, Sharing, type DecryptedIncomingShare } from './sharing'
import { UnreadableSharesError, stopPorts } from './stopPorts'
import { CannotOpenAllError, continueStop, deleteLocked, reencryptMovedOut, shareFolderWith, stopSharing, stopStatus, type StopPorts } from './stopSharing'
import type { StashFile } from './types'
import { uploadFiles } from './upload'

const local = new Map<string, string>()
class Stopped extends Error {}
const A = '1'.repeat(32)
const B = '2'.repeat(32)
const NAMES = ['a1', 'a2', 'b1', 'r1']

const load = async () => {
  const drive = await loadOwnDrive((f) => Relay.query(f), ME, ROOT, { unwrapOwner: (e, d) => Keys.unwrapFileKeyFromOwner(e as never, d, null) })
  rememberDrive(ME, drive)
  return drive
}
const ports = async (): Promise<StopPorts> => ({ ...(await stopPorts()), wait: async () => {} })
const named = (drive: DriveSnapshot, name: string) => drive.files.find((f) => f.name === name) as StashFile

/** What somebody can open now, contents and all, as the Shared view does it. Each item once per share that opens it. */
async function opens(who: string): Promise<string[]> {
  hook.as = who
  const { after } = hook
  hook.after = null
  try {
    const out: string[] = []
    const check = (name: string, data: Uint8Array) => {
      expect(new TextDecoder().decode(data)).toBe(`contents of ${name}`)
      out.push(name)
    }
    const walk = async (folderId: string, key: Uint8Array): Promise<void> => {
      const l = await Sharing.browseSharedFolder(ME, folderId, key)
      for (const f of l.files) {
        const got = await Sharing.downloadFromSharedFolder(f, l.fileKeys.get(f.id!)!).catch(() => null)
        if (got) check(f.name, got.data)
      }
      for (const f of l.folders) await walk(f.id, l.folderKeys.get(f.id)!)
    }
    for (const s of await Sharing.listIncomingShares()) {
      const type = (s.content as { type: string }).type
      if (type === 'folder') {
        const { folderId, key } = await Sharing.sharedFolderKey(s)
        await walk(folderId, key)
      } else {
        const got = await Sharing.downloadSharedFile(s).catch(() => null)
        if (got) check(got.name, got.data)
      }
    }
    return out.sort()
  } finally {
    hook.as = ME
    hook.after = after
  }
}

beforeEach(async () => {
  await Crypto.init()
  Object.assign(hook, { as: ME, after: null, no44: false, used04: 0, refuseDelete: false, noIndex: false, onUpload: null, gap: null, opensLeft: Infinity })
  vi.stubGlobal('localStorage', { getItem: (k: string) => local.get(k) ?? null, setItem: (k: string, v: string) => void local.set(k, v) })
  vi.stubGlobal('fetch', async (url: string) => {
    const bytes = blobs.get(url.split('/').pop()!)
    return new Response((bytes as BodyInit) ?? null, { status: bytes ? 200 : 404 })
  })
  await scene()
})

/** A (Alice and Bob): a1, a2; in it B (Carol): b1. Outside: r1. Alice and Bob were also sent a1 by itself. */
async function scene() {
  relay.events = []
  blobs.clear()
  forgetDrive()
  otherDevice()
  await load()
  await createFolder(await writeContext(), { id: A, name: 'A', parentId: null })
  await load()
  await createFolder(await writeContext(), { id: B, name: 'B', parentId: A })
  await load()
  for (const [name, folder] of [['a1', A], ['a2', A], ['b1', B], ['r1', null]] as const) {
    await uploadFiles([new File([`contents of ${name}`], name)], { folderId: folder } as never)
  }
  const drive = await load()
  await shareFolderWith(await ports(), A, ALICE)
  await shareFolderWith(await ports(), A, BOB)
  await shareFolderWith(await ports(), B, CAROL)
  await Sharing.shareFile(named(drive, 'a1'), ALICE)
  await Sharing.shareFile(named(drive, 'a1'), BOB)
}
/** What only this browser knows is gone. */
function otherDevice() {
  forgetDrive()
  for (const id of Object.keys(JSON.parse(local.get('cloistr-stash-pending-revokes') ?? '{}'))) Sharing.clearPendingRevoke(id)
}

async function assertStopped() {
  const drive = await load()
  expect(drive.files.map((f) => f.name).sort()).toEqual(NAMES)
  expect(drive.unreadable).toEqual([])
  expect(drive.stopJobs.size).toBe(0)
  expect(await opens(ALICE)).toEqual([])
  expect(await opens(BOB)).toEqual(['a1', 'a1', 'a2', 'b1'])
  expect(await opens(CAROL)).toEqual(['b1'])
  // No stored data that no file names.
  expect([...blobs.keys()].sort()).toEqual(drive.files.map((f) => f.sha256).sort())
}

describe('stop sharing, with the real relay, file server and signer code', () => {
  it('the removed person opens nothing, whatever keys they kept; the others everything, at every moment', async () => {
    expect(await opens(ALICE)).toEqual(['a1', 'a1', 'a2', 'b1'])
    const kept = new Set<string>()
    const remember = async () => {
      const d = await loadOwnDrive((f) => Relay.query(f), ME, ROOT)
      // Everything in the old rings: what Alice can have read.
      for (const f of d.files) if (f.folder_id) kept.add(Crypto.bytesToHex(d.fileKeys.get(f.id!)!))
    }
    await remember()
    hook.after = async () => {
      expect([...new Set(await opens(BOB))]).toEqual(['a1', 'a2', 'b1'])
      expect([...new Set(await opens(CAROL))]).toEqual(['b1'])
    }
    expect(await stopSharing(await ports(), A, [ALICE])).toMatchObject({ done: true, open: 0 })
    hook.after = null
    await assertStopped()
    for (const key of kept) for (const bytes of blobs.values()) expect(await Crypto.decryptFile(bytes, Crypto.hexToBytes(key)).catch(() => null)).toBeNull()
    expect(hook.used04).toBe(0)
  })

  it('stopped after any record or deletion, and gone on with by another device: finished, and no file twice', async () => {
    let steps = 0
    hook.after = async () => void steps++
    await stopSharing(await ports(), A, [ALICE])
    expect(steps).toBeGreaterThan(40)
    for (let n = 1; n < steps; n++) {
      hook.after = null
      await scene()
      let left = n
      hook.after = async () => {
        if (--left <= 0) throw new Stopped('the tab was closed')
      }
      await stopSharing(await ports(), A, [ALICE]).catch(() => null)
      hook.after = null
      otherDevice()
      expect([...new Set(await opens(BOB))], `stopped after ${n}`).toEqual(['a1', 'a2', 'b1'])
      const drive = await load()
      if (drive.stopJobs.has(A)) expect(await continueStop(await ports(), A), `stopped after ${n}`).toMatchObject({ done: true })
      else if (drive.shareLists.get(A)!.people.some((p) => p.pubkey === ALICE)) await stopSharing(await ports(), A, [ALICE])
      await assertStopped()
    }
  }, 120_000)

  // cloistr-audit, 2027-01-02: it was deleted, and back afterwards, empty.
  it('a subfolder not shared by itself is not deleted while the stop of the folder above stands, wherever that is', async () => {
    const C = '3'.repeat(32)
    const withC = async () => {
      await scene()
      await createFolder(await writeContext(), { id: C, name: 'C', parentId: A })
      await load()
      await uploadFiles([new File(['contents of c1'], 'c1')], { folderId: C } as never)
      await load()
    }
    await withC()
    let steps = 0
    hook.after = async () => void steps++
    await stopSharing(await ports(), A, [ALICE])
    let refused = 0
    for (let n = 1; n < steps; n += 2) {
      hook.after = null
      await withC()
      let left = n
      hook.after = async () => {
        if (--left <= 0) throw new Stopped('the tab was closed')
      }
      await stopSharing(await ports(), A, [ALICE]).catch(() => null)
      hook.after = null
      otherDevice()
      const drive = await load()
      if (!drive.stopJobs.has(A)) continue // not begun, or done
      refused++
      const before = relay.events.length
      const err = await deleteFolders([C], drive).catch((e) => e)
      expect(err, `stopped after ${n}`).toMatchObject({ name: 'FolderSharedError', folderId: A })
      expect(err.message).toBe('The folder to delete is inside one whose sharing is just being stopped. Nothing was deleted. Try again when that is finished.')
      expect(relay.events).toHaveLength(before)
      expect(await continueStop(await ports(), A), `stopped after ${n}`).toMatchObject({ done: true })
      await deleteFolders([C], await load())
      otherDevice()
      const after = await load()
      expect(after.folders.map((f) => f.id), `stopped after ${n}`).not.toContain(C)
      expect(named(after, 'c1').deleted_at).toBeTruthy()
    }
    expect(refused).toBeGreaterThan(20)
  }, 120_000)

  it('nor one that was moved out of that folder since the stop began; one beside it is deleted', async () => {
    const C = '3'.repeat(32)
    const D = '4'.repeat(32)
    for (const [id, parentId] of [[C, A], [D, null]] as const) {
      await createFolder(await writeContext(), { id, name: id[0], parentId })
      await load()
    }
    hook.refuseDelete = true
    expect(await stopSharing(await ports(), A, [ALICE])).toMatchObject({ done: false })
    hook.refuseDelete = false
    await load()
    const ctx = await writeContext()
    ctx.parents.set(C, null)
    await expect(assertNotShared(ctx, [C])).rejects.toMatchObject({ name: 'FolderSharedError', folderId: A })
    await deleteFolders([D], await load())
    expect((await load()).folders.map((f) => f.id)).not.toContain(D)
  })

  it('with the file server away it is not done, the old data stays, and Retry finishes it', async () => {
    hook.refuseDelete = true
    const first = await stopSharing(await ports(), A, [ALICE])
    expect(first).toMatchObject({ done: false, open: 3 })
    expect([...first.failed.values()][0]).toMatch(/file server away/)
    expect([...new Set(await opens(BOB))]).toEqual(['a1', 'a2', 'b1'])
    hook.refuseDelete = false
    expect(await continueStop(await ports(), A)).toMatchObject({ done: true })
    await assertStopped()
  })

  it('a new copy that does not open is not trusted: the old data stays', async () => {
    const real = globalThis.fetch
    const before = new Set(blobs.keys())
    vi.stubGlobal('fetch', async (url: string) => {
      const res = await real(url)
      // The file server hands back other bytes for what was just stored.
      return before.has(url.split('/').pop()!) ? res : new Response(new Uint8Array(40))
    })
    expect(await stopSharing(await ports(), A, [ALICE])).toMatchObject({ done: false, open: 3 })
    for (const sha of before) expect(blobs.has(sha)).toBe(true)
    vi.stubGlobal('fetch', real)
    expect(await continueStop(await ports(), A)).toMatchObject({ done: true })
    await assertStopped()
  })

  it('a copy changed since is never taken for the finished one: both are kept, and it says so', async () => {
    hook.refuseDelete = true
    await stopSharing(await ports(), A, [ALICE])
    hook.refuseDelete = false
    otherDevice()
    const drive = await load()
    const original = drive.files.find((f) => f.name === 'a2' && !f.replaces) as StashFile
    await updateFile(await writeContext(), fileRef(original), (m) => withNewVersion(m, { sha256: 'e'.repeat(64), size: 1, encryptedSize: 2, plaintextHash: 'f'.repeat(64) }))
    const r = await continueStop(await ports(), A)
    expect(r).toMatchObject({ done: false, open: 1 })
    expect([...r.failed.values()][0]).toMatch(/two copies of “a2”/)
    expect((await load()).files.filter((f) => f.name === 'a2')).toHaveLength(2)
  })

  it('folder keys go out in NIP-44 only: a signer without it sends nothing', async () => {
    const before = relay.events.filter((e) => e.kind === SHARE_KIND).length
    hook.no44 = true
    await expect(shareFolderWith(await ports(), B, BOB)).rejects.toThrow(/nip44/)
    expect(hook.used04).toBe(0)
    expect(relay.events.filter((e) => e.kind === SHARE_KIND)).toHaveLength(before)
  })

  it('a share that cannot be read stops it with words; it is not left out', async () => {
    store(sign({ kind: SHARE_KIND, created_at: 1, tags: [['d', 'odd'], ['p', BOB]], content: '44:x:y:z' }))
    await expect(stopSharing(await ports(), A, [ALICE])).rejects.toThrow(/1 of your shares could not be read/)
    expect((await load()).stopJobs.has(A)).toBe(true)
    // The folder's own share is withdrawn all the same; what is left is the one of a1.
    expect(relay.events.filter((e) => e.kind === SHARE_KIND && e.tags.some((t) => t[1] === ALICE))).toHaveLength(1)
    relay.events = relay.events.filter((e) => dOf(e) !== 'odd')
    await continueStop(await ports(), A)
    await assertStopped()
  })

  // cloistr-audit, 2027-01-01.
  it('a share that can never be read is named, and with it withdrawn the stop finishes', async () => {
    store(sign({ kind: SHARE_KIND, created_at: 7, tags: [['d', 'odd'], ['p', BOB]], content: 'not ours' }))
    const err = await stopSharing(await ports(), A, [ALICE]).catch((e) => e)
    expect(err).toBeInstanceOf(UnreadableSharesError)
    expect(err.shares).toEqual([{ id: 'odd', pubkey: BOB, createdAt: 7 }])
    await (await ports()).withdrawShares(err.shares.map((s: { id: string }) => s.id))
    expect(await continueStop(await ports(), A)).toMatchObject({ done: true })
    await assertStopped()
  })

  it('a file begun earlier goes on with the shares of today: one withdrawn since is not sent again', async () => {
    hook.refuseDelete = true
    await stopSharing(await ports(), A, [ALICE])
    hook.refuseDelete = false
    const a1 = (await load()).files.find((f) => f.name === 'a1' && !f.replaces)!
    expect(Sharing.pendingRevoke(a1.id!)?.reissue).toHaveLength(1)
    const own = (await (await ports()).ownShares()).filter((s) => s.type === 'file')
    await Sharing.withdrawShares(own.map((s) => s.id))
    expect(await continueStop(await ports(), A)).toMatchObject({ done: true })
    expect(await opens(BOB)).toEqual(['a1', 'a2', 'b1'])
  })

  it('a share withdrawn earlier is not sent again', async () => {
    const shares = (await (await ports()).ownShares()).filter((s) => s.type === 'file' && s.pubkey === BOB)
    const record = relay.events.find((e) => dOf(e) === shares[0].id)!
    await Sharing.withdrawShares(shares.map((s) => s.id))
    relay.events.push(record) // a relay may still hand out what was deleted
    await stopSharing(await ports(), A, [ALICE])
    expect(await opens(BOB)).toEqual(['a1', 'a2', 'b1'])
  })

  it('the old share of a file goes, also when the list of its shares cannot be read', async () => {
    hook.noIndex = true
    await stopSharing(await ports(), A, [ALICE])
    hook.noIndex = false
    const left = (await (await ports()).ownShares()).filter((s) => s.type === 'file')
    expect(left).toHaveLength(1)
    expect(left[0].target).toBe(named(await load(), 'a1').id)
  })

  it('an upload by a device that finds it half done finishes the switch first, so nobody who stays misses the file', async () => {
    let seen = false
    hook.after = async () => {
      const job = (await loadOwnDrive((f) => Relay.query(f), ME, ROOT)).stopJobs.get(A)
      if (job?.step === 4) seen = true
      if (seen) throw new Stopped('the tab was closed')
    }
    await stopSharing(await ports(), A, [ALICE]).catch(() => null)
    hook.after = null
    expect(seen).toBe(true)
    otherDevice()
    await load()
    await uploadFiles([new File(['contents of new'], 'new')], { folderId: A } as never)
    expect(await opens(BOB)).toContain('new')
    expect(await opens(ALICE)).not.toContain('new')
  })

  it('with the folder open during the stop, the one who stays is sent the new key, the removed one nothing', async () => {
    const shareOf = async (who: string): Promise<DecryptedIncomingShare> => {
      hook.as = who
      const s = (await Sharing.listIncomingShares()).find((x) => (x.content as { type: string }).type === 'folder')!
      hook.as = ME
      return s
    }
    const [bob, alice] = [await shareOf(BOB), await shareOf(ALICE)]
    await stopSharing(await ports(), A, [ALICE])
    hook.as = BOB
    const old = await Sharing.sharedFolderKey(bob)
    expect((await Sharing.browseSharedFolder(ME, A, old.key)).closed).toBe(true)
    const now = await Sharing.currentFolderKey(bob)
    expect((await Sharing.browseSharedFolder(ME, A, now!.key)).files.map((f) => f.name).sort()).toEqual(['a1', 'a2'])
    hook.as = ALICE
    expect(await Sharing.currentFolderKey(alice)).toBeNull()
  })
})

describe('what the dialogs do around it', () => {
  it('a file moved out and re-encrypted: closed to the people of the folder, open to one it was shared with by itself', async () => {
    const before = await load()
    const a1 = named(before, 'a1')
    const kept = before.fileKeys.get(a1.id!)!
    await Sharing.shareFile(a1, CAROL)
    await moveFile(a1, '')
    expect((await load()).shareLists.get(A)!.left.map((l) => l.people)).toEqual([[ALICE, BOB]])
    // Still open: the keys they have open the data that is stored.
    expect(await Crypto.decryptFile(blobs.get(a1.sha256)!, kept)).toBeTruthy()

    await reencryptMovedOut(await ports(), a1.d as string)
    const drive = await load()
    expect(drive.shareLists.get(A)!.left).toEqual([])
    expect(named(drive, 'a1').folder_id).toBe('')
    for (const bytes of blobs.values()) expect(await Crypto.decryptFile(bytes, kept).catch(() => null)).toBeNull()
    expect(await opens(ALICE)).toEqual(['a2', 'b1'])
    expect(await opens(BOB)).toEqual(['a2', 'b1'])
    expect(await opens(CAROL)).toEqual(['a1', 'b1'])
  })

  it('says how many files are still open, and nothing once it is finished', async () => {
    expect(await stopStatus(await ports(), A)).toBeNull()
    hook.refuseDelete = true
    await stopSharing(await ports(), A, [ALICE])
    expect(await stopStatus(await ports(), A)).toMatchObject({ open: 3, job: { removed: [ALICE] } })
    hook.refuseDelete = false
    await continueStop(await ports(), A)
    expect(await stopStatus(await ports(), A)).toBeNull()
  })

  /** A file's record nobody can open any more. */
  const lock = (file: StashFile) => {
    const ev = relay.events.find((e) => e.kind === SEALED_FILE_KIND && dOf(e) === file.d)!
    store(sign({ ...ev, created_at: ev.created_at + 1, content: `${ev.content.slice(0, -8)}AAAAAAA=` }))
  }

  it('a file that cannot be read: not shared without a word; it holds a stop open, and deleting it ends that', async () => {
    const a2 = named(await load(), 'a2')
    lock(a2)
    const refused = await shareFolderWith(await ports(), A, CAROL).catch((e) => e)
    expect(refused).toBeInstanceOf(CannotOpenAllError)
    expect(refused.ids).toEqual([a2.d])
    expect((await load()).shareLists.get(A)!.people.map((p) => p.pubkey)).toEqual([ALICE, BOB])
    await shareFolderWith(await ports(), A, CAROL, refused.ids)
    expect((await load()).shareLists.get(A)!.people.map((p) => p.pubkey)).toEqual([ALICE, BOB, CAROL])

    expect(await stopSharing(await ports(), A, [ALICE])).toMatchObject({ done: false, open: 1 })
    await expect(deleteLocked(await ports(), named(await load(), 'a1').d as string)).rejects.toThrow('can be opened now')
    await deleteLocked(await ports(), a2.d as string)
    expect(await continueStop(await ports(), A)).toMatchObject({ done: true })
    expect((await load()).unreadable).toEqual([])
  })

  it('a file that fell out of the folder\'s ring opens for the next person it is shared with', async () => {
    const drive = await load()
    const key = drive.folderKeys.get(B)!
    const at = await ringD(key, B)
    const old = relay.events.find((e) => dOf(e) === at)!
    const ring = await openRing(old, key, B)
    store(sign({ ...(await sealRing({ folderKey: key, folderId: B, ...ring, files: [] })), created_at: old.created_at + 1 }))
    expect(await opens(CAROL)).toEqual([])
    await shareFolderWith(await ports(), B, BOB)
    expect(await opens(CAROL)).toEqual(['b1'])
  })

  it('not with yourself, and not while part of the drive is unsealed', async () => {
    await expect(shareFolderWith(await ports(), A, ME)).rejects.toThrow('yours already')
    store(sign({ kind: 30078, created_at: 5, tags: [['d', 'old'], ['x', 'e'.repeat(64)]], content: '{"name":"old.txt"}' }))
    await expect(shareFolderWith(await ports(), A, CAROL)).rejects.toThrow('whole Stash has to be sealed first')
  })
})

// cloistr-audit, 2027-01-02: what two devices do at the same moment.
describe('two devices make the new copy of one file', () => {
  const SEED = '07'.repeat(32)
  /** This device has uploaded its copy; before it goes on, the other one does `then`. */
  const meanwhile = (then: () => Promise<void>) => void (hook.onUpload = then)
  const replace = async (name: string) => {
    const file = (await load()).files.find((f) => f.name === name && !f.replaces) as StashFile
    return (await ports()).replaceFile(file, [], SEED)
  }
  const text = async (name: string) => {
    const drive = await load()
    const file = named(drive, name)
    return new TextDecoder().decode(await Crypto.decryptFile(blobs.get(file.sha256)!, drive.fileKeys.get(file.id!)!))
  }
  const copies = async () => (await load()).files.filter((f) => f.replaces)
  const storedForA = async () => (await load()).files.filter((f) => f.folder_id === A).map((f) => f.sha256)

  it('one copy, one stored file, and it opens', async () => {
    const { a2 } = { a2: named(await load(), 'a2') }
    meanwhile(() => replace('a2'))
    await (await ports()).replaceFile(a2, [], SEED)
    expect(await copies()).toHaveLength(1)
    expect(await text('a2')).toBe('contents of a2')
    expect(blobs.size).toBe(4)
    expect(await opens(BOB)).toEqual(['a1', 'a1', 'a2', 'b1'])
  })

  it('this one fails after the other is done with everything: the stored file is not taken away', async () => {
    const a2 = named(await load(), 'a2')
    const real = globalThis.fetch
    meanwhile(async () => {
      await replace('a2')
      vi.stubGlobal('fetch', async () => new Response(new Uint8Array(40)))
    })
    await expect((await ports()).replaceFile(a2, [], SEED)).rejects.toThrow('came back different')
    vi.stubGlobal('fetch', real)
    expect(await text('a2')).toBe('contents of a2')
  })

  it.each(['after the upload', 'after the last look'])('renamed by the other one %s, by a clock two minutes behind: the newer name stays', async (when) => {
    const a2 = named(await load(), 'a2')
    const then = async () => {
      otherDevice() // it knows nothing of what this one noted down
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() - 120_000 })
      hook.refuseDelete = true
      await replace('a2').catch(() => {})
      hook.refuseDelete = false
      await renameFile((await copies())[0], 'renamed')
      vi.useRealTimers()
    }
    if (when === 'after the upload') meanwhile(then)
    else hook.gap = then
    await (await ports()).replaceFile(a2, [], SEED)
    expect((await storedForA()).length).toBe(2)
    expect((await copies()).map((f) => f.name)).toEqual(['renamed'])
    expect(await text('renamed')).toBe('contents of a2')
  })

  it('there already, and renamed: nothing is written over it, and the original goes', async () => {
    hook.refuseDelete = true
    await replace('a2').catch(() => {})
    hook.refuseDelete = false
    await renameFile((await copies())[0], 'renamed')
    const at = (await copies())[0]
    otherDevice()
    let uploaded = false
    meanwhile(async () => void (uploaded = true))
    // As a device whose listing is older than the copy: it does not know of it.
    await Sharing.replaceWithNewCopy((await load()).files.find((f) => f.name === 'a2')!, false, undefined, [], SEED)
    expect((await copies()).map((f) => [f.name, f.created_at])).toEqual([['renamed', at.created_at]])
    expect(uploaded).toBe(false)
    expect(blobs.size).toBe(4)
  })

  it('a copy the person deleted for good does not come back, and the original stays', async () => {
    hook.refuseDelete = true
    await replace('a2').catch(() => {})
    hook.refuseDelete = false
    await permanentDeleteFile((await copies())[0])
    otherDevice()
    await load()
    let uploaded = false
    meanwhile(async () => void (uploaded = true))
    await expect(replace('a2')).rejects.toThrow('You deleted the new copy of “a2”')
    expect(uploaded).toBe(false)
    expect(await copies()).toEqual([])
    expect(await text('a2')).toBe('contents of a2')
  })

  // cloistr-audit: this device uploads, its lid is closed for an hour, and it goes on.
  it.each(['renamed', 'put in the Trash', 'deleted for good'])('asleep after its upload; the other one finished and the copy was %s: it stays so', async (what) => {
    const a2 = named(await load(), 'a2')
    meanwhile(async () => {
      await replace('a2')
      const copy = (await copies())[0]
      if (what === 'renamed') await renameFile(copy, 'renamed')
      if (what === 'put in the Trash') await updateFile(await writeContext(), fileRef(copy), (m) => ({ ...m, deletedAt: 1234 }))
      if (what === 'deleted for good') {
        hook.refuseDelete = true // its data is still stored: only the deletion itself says so
        await permanentDeleteFile(copy).catch(() => {})
        hook.refuseDelete = false
      }
      vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 3_600_000 })
    })
    const said = await (await ports()).replaceFile(a2, [], SEED).then(() => 'done', (e: Error) => e.message)
    vi.useRealTimers()
    const left = (await copies()).map((f) => [f.name, f.deleted_at])
    if (what === 'renamed') expect([said, left]).toEqual(['done', [['renamed', undefined]]])
    if (what === 'put in the Trash') expect([said, left]).toEqual(['done', [['a2', 1234]]])
    if (what === 'deleted for good') expect([said, left]).toEqual([expect.stringContaining('You deleted the new copy'), []])
  })

  it('the seed is in the job only, and gone from it before the job is', async () => {
    const at = await ownerRecordD(ROOT, stopJobName(A))
    const jobs: StopJob[] = []
    hook.after = async () => {
      const ev = relay.events.find((e) => e.kind !== 5 && dOf(e) === at)
      if (ev) jobs.push(await openOwnerRecord<StopJob>(ev, ROOT))
    }
    hook.refuseDelete = true
    await stopSharing(await ports(), A, [ALICE])
    const seed = jobs[0].seed!
    expect(seed).toMatch(/^[0-9a-f]{64}$/)
    expect([...local.values()].join()).not.toContain(seed)
    expect(local.get('cloistr-stash-pending-revokes')).toContain('old-copy-remains')
    expect(JSON.stringify(relay.events)).not.toContain(seed)
    hook.refuseDelete = false
    await continueStop(await ports(), A)
    hook.after = null
    expect([jobs.at(-1)!.seed, jobs.at(-1)!.folders]).toEqual([undefined, []])
    await assertStopped()
  })
})

// cloistr-pr, 2027-01-01: withdrawing a healthy share takes somebody's access away.
it('a signer that stops halfway: nothing is called damaged, and nothing is offered to be withdrawn', async () => {
  const p = await ports()
  hook.opensLeft = 2
  const err = await p.ownShares().catch((e) => e)
  expect(err).not.toBeInstanceOf(UnreadableSharesError)
  expect(err.message).toMatch(/Check that your signer is connected/)
  hook.opensLeft = Infinity
  expect(await p.ownShares()).toHaveLength(5)
})
