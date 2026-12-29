// Spec R17: an upload can be cancelled. The loop checks before a file starts
// and again just before its encrypted bytes are sent, so a cancel never
// leaves a stored blob without its file record.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const { ME, published, relay, uploaded } = vi.hoisted(() => ({
  ME: '4d4b6cd1361032ca9bd2aeb9d900aa4d45d9ead80ac9423374c451a7254d0766',
  published: [] as Array<{ kind: number; tags: string[][]; content: string }>,
  relay: { events: [] as Array<{ kind: number; tags: string[][]; content: string }> },
  uploaded: [] as Uint8Array[],
}))

const signer = {
  getPublicKey: async () => ME,
  nip44Encrypt: async (_pk: string, pt: string) => `nip44:${pt}`,
  nip44Decrypt: async (_pk: string, ct: string) => ct.replace('nip44:', ''),
}

vi.mock('./relay', () => ({ Relay: { subscribe: async () => relay.events, query: async () => [] } }))
vi.mock('./authBridge', () => ({
  authPort: {
    isConnected: true,
    pubkey: ME,
    createUploadAuth: async () => 'Nostr x',
    signEvent: async (e: Record<string, unknown>) => ({ ...e, id: 'id', sig: 'sig', pubkey: ME }),
    publishEvent: async (e: { kind: number; tags: string[][]; content: string }) => {
      published.push(e)
    },
  },
  getSigner: () => signer,
}))
vi.mock('./api', () => ({
  API: {
    uploadFile: async (file: File) => {
      uploaded.push(new Uint8Array(await file.arrayBuffer()))
      return {}
    },
    getDownloadURL: (sha: string) => `https://blossom.test/${sha}`,
    deleteFile: async () => ({}),
  },
}))
vi.mock('./search', () => ({ Search: { indexFile: async () => {} } }))
vi.mock('./sealedDrive', () => ({ writesSealed: async () => false, writeContext: async () => ({}) }))

import { Keys } from './keys'
import type { AuthPort } from './keys'
import { Crypto } from './crypto'
import { InMemoryKeyStorage } from './key-storage'
import { uploadFiles } from './upload'

const hex = (k: Uint8Array) => Crypto.bytesToHex(k)

let folderKey: Uint8Array

beforeEach(async () => {
  await Crypto.init()
  Keys.setStorage(new InMemoryKeyStorage())
  const auth: AuthPort = {
    isConnected: true,
    nip04Encrypt: vi.fn(async (_pk, pt) => `nip04:${pt}`),
    nip04Decrypt: vi.fn(async (_pk, ct) => ct.replace('nip04:', '')),
    nip44Encrypt: vi.fn(async (_pk, pt) => `nip44:${pt}`),
    nip44Decrypt: vi.fn(async (_pk, ct) => ct.replace('nip44:', '')),
    createRootKeyEvent: vi.fn(),
    publishEvent: vi.fn(),
  }
  Keys.configure({ auth })
  Keys.userPubkey = ME
  Keys.nip44Writes = true
  Keys.keyCache.clear()
  // A fresh device: the migration record has not been read yet.
  Keys.wrappedKeyMode = false
  await Keys.storeEncryptedKey('root', Crypto.generateKey(), null)
  folderKey = Crypto.generateKey()
  relay.events = [{ kind: 30079, tags: [['d', 'f-1'], ['key', `nip44:${hex(folderKey)}`]], content: '{"name":"f"}' }]
  published.length = 0
  uploaded.length = 0
})

afterEach(() => {
  Keys.clearCache()
  Keys.storage = null
})


describe('cancelling an upload', () => {
  it('a file cancelled before it starts is not encrypted, sent or recorded', async () => {
    const seen: string[] = []
    const items = await uploadFiles([new File(['one'], 'one.txt')], {
      folderId: null,
      isCancelled: () => true,
      onItem: (it) => seen.push(it.status),
    })
    expect(items[0].status).toBe('cancelled')
    expect(seen).toEqual(['pending', 'cancelled'])
    expect(uploaded).toHaveLength(0)
    expect(published.filter((e) => e.kind === 30078)).toHaveLength(0)
  })

  it('a file cancelled while encrypting stops before its bytes are sent', async () => {
    let cancel = false
    const items = await uploadFiles([new File(['two'], 'two.txt')], {
      folderId: null,
      isCancelled: () => cancel,
      onItem: (it) => { if (it.status === 'encrypting') cancel = true },
    })
    expect(items[0].status).toBe('cancelled')
    expect(uploaded).toHaveLength(0)
    expect(published.filter((e) => e.kind === 30078)).toHaveLength(0)
  })

  // Live 2026-12-29: the panel showed only the file being sent, so the files
  // waiting behind it could not be seen or cancelled.
  it('every file is reported as waiting before the first one starts', async () => {
    const seen: string[] = []
    await uploadFiles([new File(['x'], 'x.txt'), new File(['y'], 'y.txt'), new File(['z'], 'z.txt')], {
      folderId: null,
      isCancelled: () => true,
      onItem: (it) => seen.push(`${it.name}:${it.status}`),
    })
    expect(seen.slice(0, 3)).toEqual(['x.txt:pending', 'y.txt:pending', 'z.txt:pending'])
  })

  it('the other files in the queue still upload', async () => {
    const items = await uploadFiles([new File(['a'], 'a.txt'), new File(['b'], 'b.txt')], {
      folderId: null,
      isCancelled: (id) => id === firstId,
      onItem: (it) => { if (!firstId) firstId = it.id },
    })
    expect(items.map((i) => i.status)).toEqual(['cancelled', 'success'])
    expect(uploaded).toHaveLength(1)
  })
})
let firstId = ''
