// Unsaved editor text is kept on the device, encrypted, until it is stored:
// each person's own, each editor's own.
import { beforeEach, expect, it, vi } from 'vitest'
import { Crypto } from './crypto'
import { clearDraft, listDrafts, saveDraft, setDraftStore, type DraftStore } from './drafts'
import { MemoryDriveIndexStore } from './driveIndex'
import { Keys, type AccountFence } from './keys'

class Store extends MemoryDriveIndexStore implements DraftStore {
  names = new Set<string>()
  async put(k: string, d: Uint8Array) {
    await super.put(k, d)
    this.names.add(k)
  }
  async delete(k: string) {
    await super.delete(k)
    this.names.delete(k)
  }
  async keys() {
    return [...this.names]
  }
}

const A: AccountFence = { pubkey: 'a'.repeat(64), epoch: 1 }
const B: AccountFence = { pubkey: 'b'.repeat(64), epoch: 2 }
const roots = { [A.pubkey]: new Uint8Array(32).fill(1), [B.pubkey]: new Uint8Array(32).fill(2) }
const t = (text: string) => ({ text, base: 'sha', name: 'plan.txt' })
let store: Store
let signedIn: AccountFence

beforeEach(async () => {
  await Crypto.init()
  store = new Store()
  setDraftStore(store)
  signedIn = A
  vi.restoreAllMocks()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(Keys, 'getRootKey').mockImplementation(async () => roots[signedIn.pubkey])
  vi.spyOn(Keys, 'isAccount').mockImplementation((f) => f?.epoch === signedIn.epoch)
})

it('comes back as typed, with the version and name it was typed on', async () => {
  await saveDraft(A, 'e1', 'f1', t('h\u00e9llo\r\nworld'))
  expect(await listDrafts(A, 'f1')).toMatchObject([{ text: 'h\u00e9llo\r\nworld', base: 'sha', name: 'plan.txt', fileId: 'f1', editor: 'e1' }])
  expect(await listDrafts(A, 'f2')).toEqual([])
})

it('neither the text nor the name is readable on disk', async () => {
  await saveDraft(A, 'e1', 'f1', t('my secret'))
  const [k] = await store.keys()
  const raw = k + new TextDecoder().decode((await store.get(k))!)
  expect(raw).not.toContain('secret')
  expect(raw).not.toContain('plan.txt')
})

it('two tabs on one file keep their own text and never clear the other', async () => {
  await saveDraft(A, 'tab1', 'f1', t('one'))
  await saveDraft(A, 'tab2', 'f1', t('two'))
  await clearDraft(A, 'tab2', 'f1')
  expect((await listDrafts(A, 'f1')).map((d) => d.text)).toEqual(['one'])
})

it("a write that runs after an account switch is refused: A's text stays A's", async () => {
  await saveDraft(A, 'e1', 'f1', t('good copy'))
  signedIn = B
  await expect(saveDraft(A, 'e1', 'f1', t('late write'))).rejects.toThrow()
  await expect(clearDraft(A, 'e1', 'f1')).rejects.toThrow()
  expect(await listDrafts(B)).toEqual([])
  signedIn = A
  expect((await listDrafts(A, 'f1')).map((d) => d.text)).toEqual(['good copy'])
})

it('a switch while the root key loads writes nothing', async () => {
  vi.mocked(Keys.getRootKey).mockImplementation(async () => {
    signedIn = B
    return roots[B.pubkey]
  })
  await expect(saveDraft(A, 'e1', 'f1', t('x'))).rejects.toThrow()
  expect(await store.keys()).toEqual([])
})

it('nobody signed in: refused', async () => {
  await expect(saveDraft(undefined, 'e1', 'f1', t('x'))).rejects.toThrow(/not signed in/)
})

it('a removal asked for after a write wins, however slow the write is', async () => {
  const put = store.put.bind(store)
  vi.spyOn(store, 'put').mockImplementation(async (k, d) => {
    await new Promise((r) => setTimeout(r, 20))
    await put(k, d)
  })
  void saveDraft(A, 'e1', 'f1', t('old'))
  await clearDraft(A, 'e1', 'f1')
  expect(await listDrafts(A)).toEqual([])
})
