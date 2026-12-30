// @vitest-environment jsdom
// After an account switch in the header the next person saw the names of the
// previous one's unsaved files, with a working Copy button (cloistr-pr on !295).
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ fence: { pubkey: 'A', epoch: 1 }, slow: null as null | (() => void), hold: false }))
vi.mock('@cloistr/stash-core/keys', () => ({
  Keys: { accountFence: () => h.fence, isAccount: (f: { epoch: number }) => f.epoch === h.fence.epoch },
}))
vi.mock('@cloistr/stash-core/drafts', () => ({
  listDrafts: async (f: { pubkey: string }) => {
    if (h.hold) await new Promise<void>((r) => (h.slow = r))
    return [{ fileId: 'f', editor: 'e', name: `secret of ${f.pubkey}`, text: 'x', at: 1, base: '' }]
  },
  notOpenElsewhere: async (d: unknown) => d,
  onDraftsChange: () => () => {},
  clearDraft: async () => {},
}))
import { KeptTextList } from './KeptTextList'

let root: Root
let host: HTMLElement
const show = (account: string | null) => act(async () => root.render(createElement(KeptTextList, { account })))
const settle = (ms = 0) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })

beforeEach(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  h.fence = { pubkey: 'A', epoch: 1 }
  h.hold = false
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove() })

it("a switch shows the new person's own, never the old one's while the keys catch up", async () => {
  await show('A')
  await settle()
  expect(host.textContent).toContain('secret of A')
  await show('B') // the screen is B's, the keys are still A's
  await settle()
  expect(host.textContent).toBe('')
  h.fence = { pubkey: 'B', epoch: 2 }
  await settle(600)
  expect(host.textContent).toContain('secret of B')
  expect(host.textContent).not.toContain('secret of A')
})

it('a list that arrives after the switch is dropped', async () => {
  h.hold = true
  await show('A')
  h.fence = { pubkey: 'B', epoch: 2 }
  await act(async () => h.slow!())
  await settle()
  expect(host.textContent).toBe('')
})

it('nobody signed in: nothing', async () => {
  await show(null)
  await settle()
  expect(host.textContent).toBe('')
})
