// Live 2026-12-30: the app said "Upload failed" and the unencrypted copy was
// public all the same. A failed publish takes its copy down, checks that it is
// gone, and otherwise says it may still be public until that is settled.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => {
  vi.stubGlobal('window', { __CLOISTR_CONFIG__: { blossomUrl: 'https://blobs.example', relayUrl: 'wss://r.example' } })
  return {
    stored: new Set<string>(),
    uploads: 0,
    lands: true, // the failing upload leaves its bytes behind
    fails: true,
    refuseDelete: false,
    checkStatus: 0, // answer the "is it served" check with this instead
    statusAfterUpload: 0, // the same, from the upload on
  }
})
vi.mock('./authBridge', () => ({
  authPort: { isConnected: true, pubkey: 'me', createUploadAuth: async () => 'x', createDeleteAuth: async () => 'x' },
  getSigner: () => ({}),
}))
vi.mock('./blobUse', async (real) => ({
  ...(await real<object>()),
  hashesInUse: async () => ({ hashes: new Set(), plainIds: new Set(), sealed: false, unread: 0 }),
}))
vi.mock('./api', () => ({
  API: {
    getDownloadURL: (sha: string) => `https://stash.example/${sha}`,
    uploadFile: async (b: Blob) => {
      h.uploads++
      h.checkStatus = h.statusAfterUpload
      const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', await b.arrayBuffer()))].map((x) => x.toString(16).padStart(2, '0')).join('')
      if (!h.fails || h.lands) h.stored.add(sha)
      if (h.fails) throw new Error('Upload failed')
      return { sha256: sha }
    },
    deleteFile: async (sha: string) => {
      if (h.refuseDelete) throw new Error('Delete failed')
      h.stored.delete(sha)
    },
  },
}))

import { MayBePublicError, publishPublicly, takeDownPublicCopy } from './publish'
import { unsettledPublicCopies } from './publicCopies'

const file = { id: 'f1', name: 'secret name.txt', sha256: 'enc' } as never
const bytes = async () => new TextEncoder().encode('hello')
const publish = () => publishPublicly(file, bytes).catch((e: unknown) => e as Error)
let disk: Map<string, string>

beforeEach(() => {
  Object.assign(h, { uploads: 0, lands: true, fails: true, refuseDelete: false, checkStatus: 0, statusAfterUpload: 0 })
  h.stored.clear()
  disk = new Map()
  vi.stubGlobal('localStorage', { getItem: (k: string) => disk.get(k) ?? null, setItem: (k: string, v: string) => void disk.set(k, v) })
  disk.set('cloistr-stash-unsettled-public-copies', '[]')
  vi.stubGlobal('fetch', async (u: string) => new Response('', { status: h.checkStatus || (h.stored.has(u.split('/').pop()!) ? 200 : 404) }))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

it('an upload that fails but landed is taken down, and it says nothing is public', async () => {
  const err = await publish()
  expect(err).not.toBeInstanceOf(MayBePublicError)
  expect((err as Error).message).toMatch(/Not published.*Upload failed.*No public copy/)
  expect(h.stored.size).toBe(0)
  expect(unsettledPublicCopies('me')).toEqual([])
})

it.each([
  ['the delete is refused', () => { h.refuseDelete = true }],
  ['the check cannot be made', () => { h.statusAfterUpload = 503 }],
])('%s: it says the file may still be public, and that stays until it is taken down', async (_n, arrange) => {
  arrange()
  const err = await publish()
  expect(err).toBeInstanceOf(MayBePublicError)
  expect((err as Error).message).toMatch(/may still be public/)
  const [copy] = unsettledPublicCopies('me')
  expect(copy.fileId).toBe('f1')
  expect(unsettledPublicCopies('someone else')).toEqual([])
  expect([...disk.values()].join()).not.toContain('secret name')

  await expect(takeDownPublicCopy(copy)).rejects.toBeInstanceOf(MayBePublicError)
  h.refuseDelete = false
  h.checkStatus = 0
  await takeDownPublicCopy(copy)
  expect(h.stored.size).toBe(0)
  expect(unsettledPublicCopies('me')).toEqual([])
})

it('publishing again after that settles it', async () => {
  h.refuseDelete = true
  await publish()
  h.fails = false
  expect(await publish()).toMatchObject({ url: expect.stringContaining('https://blobs.example/') })
  expect(unsettledPublicCopies('me')).toEqual([])
})

it('a copy that was public before this attempt is not taken down by its failure', async () => {
  h.fails = false
  await publish()
  h.fails = true
  const err = await publish()
  expect((err as Error).message).toMatch(/already public/)
  expect(h.stored.size).toBe(1)
})

it('nothing is uploaded when it cannot be told whether a copy is already public', async () => {
  h.checkStatus = 503
  const err = await publish()
  expect((err as Error).message).toMatch(/Nothing was uploaded/)
  expect(h.uploads).toBe(0)
  expect(h.stored.size).toBe(0)
})
