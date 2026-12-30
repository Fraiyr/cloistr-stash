// @vitest-environment jsdom
// The App's real order, with the real Keys and kept texts: after a reload the
// screen knows the account before Keys does; in a switch the screen is the next
// person's while Keys still holds the previous one.
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Crypto } from '@cloistr/stash-core/crypto'
import { openDraftSlot, setDraftStore } from '@cloistr/stash-core/drafts'
import { MemoryDriveIndexStore } from '@cloistr/stash-core/driveIndex'
import { Keys } from '@cloistr/stash-core/keys'
import { KeptTextList } from './KeptTextList'

const A = 'a'.repeat(64), B = 'b'.repeat(64)
class Store extends MemoryDriveIndexStore {
  names = new Set<string>()
  async put(k: string, d: Uint8Array) { await super.put(k, d); this.names.add(k) }
  async delete(k: string) { await super.delete(k); this.names.delete(k) }
  async keys() { return [...this.names] }
}
// What Keys.init and Keys.clearCache do to the account.
const become = (pubkey: string | null) => { Keys.userPubkey = pubkey as string; Keys.accountEpoch++ }
const roots: Record<string, number> = { [A]: 1, [B]: 2 }
let root: ReturnType<typeof createRoot>
let host: HTMLElement
const show = (account: string) => act(async () => root.render(createElement(KeptTextList, { account })))
const wait = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
const keep = async (who: string, name: string) => {
  become(who)
  const slot = await openDraftSlot(Keys.accountFence(), `editor-${name}`, 'f')
  await slot.save({ text: 't', base: 'b', name })
}

beforeEach(async () => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  await Crypto.init()
  setDraftStore(new Store())
  vi.spyOn(Keys, 'getRootKey').mockImplementation(async () => new Uint8Array(32).fill(roots[Keys.userPubkey!]))
  await keep(A, 'diary of A')
  await keep(B, 'letter of B')
  become(null)
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks() })

it('after a reload the kept texts appear once the keys are ready, with no focus or click', async () => {
  await show(A)
  await wait(50)
  expect(host.textContent).toBe('')
  become(A)
  await wait(700)
  expect(host.textContent).toContain('diary of A')
})

it("a switch clears the list at once and then shows the next person's own", async () => {
  become(A)
  await show(A)
  await wait(50)
  expect(host.textContent).toContain('diary of A')
  await show(B)
  expect(host.textContent).toBe('')
  become(B)
  await wait(700)
  expect(host.textContent).toContain('letter of B')
  expect(host.textContent).not.toContain('diary of A')
})
