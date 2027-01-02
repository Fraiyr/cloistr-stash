// cloistr-audit 2026-12-30: with no signer connected an upload stored the
// encrypted bytes, wrote no record, wiped the only key and returned as if it
// had worked. A caller that then removes an original has destroyed the file.
import { beforeEach, expect, it, vi } from 'vitest'

const { auth, api } = vi.hoisted(() => ({
  auth: { isConnected: false, pubkey: 'a'.repeat(64), createUploadAuth: async () => 'x' },
  api: { uploadFile: vi.fn(async () => ({ sha256: 'b'.repeat(64) })) },
}))
vi.mock('./authBridge', () => ({ authPort: auth, getSigner: () => null }))
vi.mock('./relay', () => ({ Relay: { subscribe: async () => [], query: async () => [] } }))
vi.mock('./api', () => ({ API: api }))
vi.mock('./search', () => ({ Search: { indexFile: async () => {} } }))
vi.mock('./sealedDrive', () => ({ writesSealed: async () => false, writeContext: async () => ({}) }))

import { uploadEncryptedBytes, uploadFiles } from './upload'

beforeEach(() => {
  auth.isConnected = false
  api.uploadFile.mockReset().mockResolvedValue({ sha256: 'b'.repeat(64) })
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

it('uploadEncryptedBytes refuses before storing anything', async () => {
  await expect(uploadEncryptedBytes(new Uint8Array([1]), 'a', 'text/plain')).rejects.toThrow(/not connected/)
  expect(api.uploadFile).not.toHaveBeenCalled()
})

it('uploadFiles reports every file as failed', async () => {
  const items = await uploadFiles([new File(['a'], 'a'), new File(['b'], 'b')], { folderId: null })
  expect(items.map((i) => i.status)).toEqual(['error', 'error'])
  expect(items[0].error).toMatch(/not connected/)
  expect(api.uploadFile).not.toHaveBeenCalled()
})

it('a signer lost during the upload is a failure, not a success', async () => {
  const drop = async () => {
    auth.isConnected = false
    return { sha256: 'b'.repeat(64) }
  }
  auth.isConnected = true
  api.uploadFile.mockImplementationOnce(drop)
  await expect(uploadEncryptedBytes(new Uint8Array([1]), 'a', 'text/plain')).rejects.toThrow(/not connected/)
  auth.isConnected = true
  api.uploadFile.mockImplementationOnce(drop)
  const [item] = await uploadFiles([new File(['a'], 'a')], { folderId: null })
  expect(item.status).toBe('error')
})
