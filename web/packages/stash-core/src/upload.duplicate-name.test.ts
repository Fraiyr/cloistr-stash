// R43: an upload whose contents match a file already in the folder, under a
// DIFFERENT name, is a new file the user wants; it was refused as a duplicate
// with only a red line in the uploads panel. Only the same name AND the same
// contents is skipped, and that says plainly why.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const { ME, published, relay, uploaded, stored } = vi.hoisted(() => ({
  stored: vi.fn<(id: string) => Promise<Uint8Array>>(),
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
vi.mock('./fileKey', async (real) => ({ ...(await real<object>()), readFileBytes: (f: { id: string }) => stored(f.id) }))
vi.mock('./search', () => ({ Search: { indexFile: async () => {} } }))
vi.mock('./sealedDrive', () => ({ writesSealed: async () => false, writeContext: async () => ({}) }))

import { Keys } from './keys'
import type { AuthPort } from './keys'
import { Crypto } from './crypto'
import { InMemoryKeyStorage } from './key-storage'
import { uploadFiles } from './upload'
import type { StashFile } from './types'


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
  relay.events = [{ kind: 30079, tags: [['d', 'f-1'], ['key', `nip44:${Crypto.bytesToHex(folderKey)}`]], content: '{"name":"f"}' }]
  published.length = 0
  uploaded.length = 0
})

afterEach(() => {
  Keys.clearCache()
  Keys.storage = null
})


const existingWith = async (name: string, bytes: string): Promise<StashFile[]> => [
  { id: 'old', name, sha256: 'blob-old', plaintext_hash: await Crypto.hash(new TextEncoder().encode(bytes)) } as unknown as StashFile,
]

describe('uploading contents that are already in the folder', () => {
  it('uploads them under a different name as a new file', async () => {
    const existing = await existingWith('photo.png', 'same bytes')
    const items = await uploadFiles([new File(['same bytes'], 'photo-copy.png')], { folderId: 'f-1', existing })
    expect(items[0].status).toBe('success')
    expect(uploaded).toHaveLength(1)
  })

  it('skips the same name with the same contents, and says it is already there', async () => {
    const existing = await existingWith('photo.png', 'same bytes')
    const items = await uploadFiles([new File(['same bytes'], 'photo.png')], { folderId: 'f-1', existing })
    expect(items[0].status).toBe('duplicate')
    expect(items[0].error).toBe('Skipped: "photo.png" is already in this folder')
    expect(uploaded).toHaveLength(0)
  })

  // New records carry no fingerprint (below), so the contents themselves tell.
  const noHash = (name: string, size: number) => [{ id: 'old', name, sha256: 'blob-old', size } as unknown as StashFile]
  const up = async (existing: StashFile[]) => (await uploadFiles([new File(['same bytes'], 'photo.png')], { folderId: null, existing }))[0].status

  it('without a fingerprint in the record it compares the contents, and only of that name and size', async () => {
    stored.mockReset().mockResolvedValue(new TextEncoder().encode('same bytes'))
    expect(await up(noHash('photo.png', 10))).toBe('duplicate')
    stored.mockResolvedValue(new TextEncoder().encode('other byte'))
    expect(await up(noHash('photo.png', 10))).toBe('success')
    stored.mockClear()
    expect(await up(noHash('photo.png', 11))).toBe('success')
    expect(await up(noHash('b.png', 10))).toBe('success')
    expect(stored).not.toHaveBeenCalled()
  })

  it('one that cannot be read does not stop the upload', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    stored.mockReset().mockRejectedValue(new Error('away'))
    expect(await up(noHash('photo.png', 10))).toBe('success')
  })
})

it('no fingerprint of the contents in the record: anybody could check by it who holds a file they know', async () => {
  await uploadFiles([new File(['same bytes'], 'photo.png')], { folderId: null })
  const hash = await Crypto.hash(new TextEncoder().encode('same bytes'))
  const record = published.filter((e) => e.kind === 30078)
  expect(record).toHaveLength(1)
  expect(JSON.stringify(record)).not.toContain(hash)
})
