// specs/folder-sharing: a file uploaded at the moment its folder gets new keys.
// Its key stood in the old key ring, where somebody who was just removed can have
// read it, so the file is stored again under another key. The whole way, with
// the real upload, re-encryption, writer and reader; only relay, file server
// and signer are stand-ins.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SignedEvent } from './api'

type Ev = SignedEvent
type F = { kinds?: number[]; authors?: string[]; since?: number; until?: number; '#d'?: string[]; ids?: string[] }

const { ME, ROOT, relay, blobs, hook } = vi.hoisted(() => ({
  ME: '4d4b6cd1361032ca9bd2aeb9d900aa4d45d9ead80ac9423374c451a7254d0766',
  ROOT: new Uint8Array(32).fill(1),
  relay: { events: [] as SignedEvent[] },
  blobs: new Map<string, Uint8Array>(),
  hook: { afterPublish: null as null | ((ev: SignedEvent) => Promise<void>), failUpload: false, seq: 0 },
}))

const dOf = (e: { tags: string[][] }) => e.tags.find((t) => t[0] === 'd')?.[1]
function store(ev: Ev) {
  if (ev.kind === 5) {
    const gone = new Set(ev.tags.filter((t) => t[0] === 'a').map((t) => t[1]))
    relay.events = relay.events.filter((e) => !gone.has(`${e.kind}:${e.pubkey}:${dOf(e)}`))
  } else {
    relay.events = relay.events.filter((e) => !(e.kind === ev.kind && dOf(e) === dOf(ev)))
  }
  relay.events.push(ev)
}
const sign = (e: object) => ({ ...e, pubkey: ME, id: (++hook.seq).toString(16).padStart(64, '0'), sig: 's' }) as Ev

vi.mock('./relay', () => {
  const query = async (filters: F[]) =>
    relay.events.filter((e) =>
      filters.some(
        (f) =>
          (!f.kinds || f.kinds.includes(e.kind)) &&
          (!f.authors || f.authors.includes(e.pubkey)) &&
          (!f['#d'] || f['#d'].includes(dOf(e) ?? '')) &&
          e.created_at >= (f.since ?? 0) &&
          e.created_at <= (f.until ?? Infinity),
      ),
    )
  return { Relay: { query, subscribe: async (f: F) => query([f]) } }
})
const signer = { getPublicKey: async () => ME }
vi.mock('./authBridge', () => ({
  authPort: {
    isConnected: true,
    pubkey: ME,
    createUploadAuth: async () => 'Nostr x',
    signEvent: async (e: object) => sign(e),
    publishEvent: async (e: Ev) => {
      store(e)
      await hook.afterPublish?.(e)
    },
  },
  getSigner: () => signer,
}))
vi.mock('./api', async (real) => ({
  ...(await real<object>()),
  API: {
    uploadFile: async (file: Blob) => {
      if (hook.failUpload) throw new Error('file server away')
      const { Crypto } = await import('./crypto')
      const bytes = new Uint8Array(await file.arrayBuffer())
      const sha256 = await Crypto.hash(bytes)
      blobs.set(sha256, bytes)
      return { sha256 }
    },
    getDownloadURL: (sha: string) => `https://blossom.test/${sha}`,
    deleteFile: async (sha: string) => void blobs.delete(sha),
  },
}))
vi.mock('./search', () => ({ Search: { indexFile: async () => {} } }))
vi.mock('./keys', async (orig) => {
  const real = (await orig()) as { Keys: Record<string, unknown> }
  return {
    ...real,
    Keys: Object.assign(real.Keys, {
      userPubkey: ME,
      getRootKey: async () => ROOT,
      accountFence: () => ({ pubkey: ME }),
      assertAccount: () => {},
      wrapFileKeyForOwner: async (k: Uint8Array, s: string) => `env:${s}:${btoa(String.fromCharCode(...k))}`,
    }),
  }
})

import { Crypto } from './crypto'
import { loadOwnDrive } from './drive'
import { addFile, createFolder } from './driveWrite'
import { Relay } from './relay'
import { openRing, randomD, ringD, rootContainerKey, sealFolderEvent, sealRing, type RingEntry } from './sealed'
import { forgetDrive, rememberDrive, writeContext } from './sealedDrive'
import { uploadEncryptedBytes, uploadFiles } from './upload'

const load = async () => {
  const drive = await loadOwnDrive((f) => Relay.query(f), ME, ROOT)
  rememberDrive(ME, drive)
  return drive
}
const later = (ev: object) => sign({ ...ev, created_at: Math.floor(Date.now() / 1000) + 5 })

let A: RingEntry

beforeEach(async () => {
  await Crypto.init()
  relay.events = []
  blobs.clear()
  Object.assign(hook, { afterPublish: null, failUpload: false })
  forgetDrive()
  vi.stubGlobal('fetch', async (url: string) => {
    const bytes = blobs.get(url.split('/').pop()!)
    return new Response((bytes as BodyInit) ?? null, { status: bytes ? 200 : 404 })
  })
  await load()
  await addFile(await writeContext(), { key: new Uint8Array(32).fill(3), meta: { id: 'f'.repeat(32), name: 'first', folderId: null, sha256: 'e'.repeat(64) } })
  await load()
  A = await createFolder(await writeContext(), { id: 'a'.repeat(32), name: 'A', parentId: null })
  await load()
})

/** Another device gives folder A a new key, right after the next file record is published. */
function replaceKeyMidway(then?: () => void) {
  let done = false
  hook.afterPublish = async (ev) => {
    if (done || ev.kind !== 30078) return
    done = true
    const rootKey = await rootContainerKey(ROOT)
    const now: RingEntry = { d: randomD(), id: A.id, key: crypto.getRandomValues(new Uint8Array(32)) }
    store(later(await sealFolderEvent({ d: now.d, q: 'q', folderKey: now.key, meta: { id: A.id, name: 'A', parentId: null } })))
    store(later(await sealRing({ folderKey: now.key, folderId: A.id, files: [], folders: [], tombstones: [] })))
    const rootD = await ringD(rootKey, '')
    const ring = await openRing(relay.events.find((e) => dOf(e) === rootD)!, rootKey, '')
    store(later(await sealRing({ folderKey: rootKey, folderId: '', ...ring, folders: [now] })))
    then?.()
  }
}

/** The keys a removed person can read in the old ring of A. */
const oldRing = async () => {
  const d = await ringD(A.key, A.id)
  return openRing(relay.events.find((e) => dOf(e) === d)!, A.key, A.id)
}

describe('an upload while its folder gets new keys', () => {
  it('ends up once in the folder, under a key that never stood in the old ring, the first copy gone', async () => {
    replaceKeyMidway()
    const [item] = await uploadFiles([new File(['hello'], 'late.txt')], { folderId: A.id })
    expect([item.status, item.error]).toEqual(['success', null])

    const drive = await load()
    const late = drive.files.filter((f) => f.name === 'late.txt')
    expect(late.map((f) => [f.id, f.sha256, f.folder_id])).toEqual([[item.fileId, item.sha256, A.id]])
    expect(drive.unreadable).toEqual([])
    const seen = (await oldRing()).files
    expect(seen).toHaveLength(1)
    const stored = blobs.get(late[0].sha256)!
    expect(new TextDecoder().decode(await Crypto.decryptFile(stored, drive.fileKeys.get(late[0].id!)!))).toBe('hello')
    for (const bytes of blobs.values()) await expect(Crypto.decryptFile(bytes, seen[0].key)).rejects.toThrow()
  })

  it('the same for bytes saved without a file (Copy to…)', async () => {
    replaceKeyMidway()
    await uploadEncryptedBytes(new Uint8Array([1, 2, 3]), 'copy.bin', 'application/octet-stream', A.id)
    const drive = await load()
    expect(drive.files.filter((f) => f.name === 'copy.bin')).toHaveLength(1)
    expect(blobs.size).toBe(1)
    const seen = (await oldRing()).files[0]
    await expect(Crypto.decryptFile([...blobs.values()][0], seen.key)).rejects.toThrow()
  })

  it('keeps the file, readable, when it cannot be encrypted again', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    replaceKeyMidway(() => (hook.failUpload = true))
    const [item] = await uploadFiles([new File(['hello'], 'late.txt')], { folderId: A.id })
    expect(item.status).toBe('success')
    const drive = await load()
    const late = drive.files.find((f) => f.name === 'late.txt')!
    expect(late.sha256).toBe(item.sha256)
    expect(new TextDecoder().decode(await Crypto.decryptFile(blobs.get(late.sha256)!, drive.fileKeys.get(late.id!)!))).toBe('hello')
  })

  it('an ordinary upload is stored once and not encrypted again', async () => {
    const [item] = await uploadFiles([new File(['hello'], 'plain.txt')], { folderId: A.id })
    expect(item.status).toBe('success')
    expect(blobs.size).toBe(1)
    expect((await load()).files.map((f) => f.name).sort()).toEqual(['first', 'plain.txt'])
  })
})
