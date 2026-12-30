// Unsaved editor text is kept on the device, encrypted, until it is stored.
import { beforeEach, expect, it, vi } from 'vitest'
import { Crypto } from './crypto'
import { clearDraft, loadDraft, saveDraft, useDraftStore } from './drafts'
import { MemoryDriveIndexStore } from './driveIndex'
import { Keys } from './keys'

const ME = 'a'.repeat(64)
let store: MemoryDriveIndexStore

beforeEach(async () => {
  await Crypto.init()
  store = new MemoryDriveIndexStore()
  useDraftStore(store)
  vi.spyOn(Keys, 'getRootKey').mockResolvedValue(new Uint8Array(32).fill(7))
})

it('comes back as typed, for its own file and account only', async () => {
  await saveDraft(ME, 'f1', 'héllo\r\nworld')
  expect((await loadDraft(ME, 'f1'))?.text).toBe('héllo\r\nworld')
  expect(await loadDraft(ME, 'f2')).toBeNull()
  expect(await loadDraft('b'.repeat(64), 'f1')).toBeNull()
})

it('is not readable on disk', async () => {
  await saveDraft(ME, 'f1', 'my secret plan')
  const raw = (await store.get(`${ME}:f1`))!
  expect(new TextDecoder().decode(raw)).not.toContain('secret')
})

it('a removal asked for after a write wins, however slow the write is', async () => {
  const put = store.put.bind(store)
  vi.spyOn(store, 'put').mockImplementation(async (k, d) => {
    await new Promise((r) => setTimeout(r, 20))
    await put(k, d)
  })
  void saveDraft(ME, 'f1', 'old')
  await clearDraft(ME, 'f1')
  expect(await loadDraft(ME, 'f1')).toBeNull()
})
