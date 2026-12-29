// Review on !276: an upload into a folder the account does not hold (a stale
// or foreign folder address) stored the blob, skipped the folder ring with a
// warning and published the file into a folder nobody holds: the file never
// showed in My Files. Now nothing is encrypted or sent.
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
import { uploadEncryptedBytes, uploadFiles, addWrappedKeyToFolder } from './upload'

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


// The relay stand-in answers every query with relay.events; a query for a
// folder the account does not hold must come back empty.
beforeEach(() => { relay.events = [] })

describe('uploading into a folder the account does not hold', () => {
  it('uploadFiles refuses before anything is sent or published', async () => {
    const items = await uploadFiles([new File(['x'], 'x.txt')], { folderId: 'not-mine' })
    expect(items[0].status).toBe('error')
    expect(items[0].error).toMatch(/not in your Stash/)
    expect(uploaded).toHaveLength(0)
    expect(published.filter((e) => e.kind === 30078)).toHaveLength(0)
  })

  it('a copy into such a folder is refused too', async () => {
    Keys.keyCache.set('folder:not-mine', Crypto.generateKey())
    await expect(uploadEncryptedBytes(new Uint8Array([1, 2]), 'c.txt', 'text/plain', 'not-mine')).rejects.toThrow(/not in your Stash/)
    expect(uploaded).toHaveLength(0)
  })

  it('the folder ring step refuses instead of warning and carrying on', async () => {
    await expect(addWrappedKeyToFolder('not-mine', 'file-1', Crypto.generateKey())).rejects.toThrow(/not in your Stash/)
  })
})
