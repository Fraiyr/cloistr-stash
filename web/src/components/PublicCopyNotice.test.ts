// @vitest-environment jsdom
// A copy that may be public is shown until it is settled, also after a reload.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ served: true, down: vi.fn(async (_c: unknown) => {}) }))
vi.mock('@cloistr/stash-core/authBridge', () => ({ authPort: { pubkey: 'me' } }))
vi.mock('@cloistr/stash-core/publish', () => ({ takeDownPublicCopy: h.down }))
vi.mock('@cloistr/stash-core/api', () => ({ API: { getDownloadURL: (s: string) => `/${s}` } }))

import { settlePublicCopy, type PublicCopy } from '@cloistr/stash-core/publicCopies'
import { PublicCopyNotice } from './PublicCopyNotice'

const KEY = 'cloistr-stash-unsettled-public-copies'
const copy = { pubkey: 'me', sha256: 'abc', fileId: 'f1' }
let root: Root
let host: HTMLElement
const onRetry = vi.fn()
const show = async (account: string | null = 'me') => {
  await act(async () => root.render(createElement(PublicCopyNotice, { account, files: [{ id: 'f1', name: 'cat.png', sha256: 'x' }], onRetry })))
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}
const click = (t: string) => act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === t)!.click())

beforeEach(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  h.served = true
  h.down.mockReset().mockImplementation(async (c) => settlePublicCopy(c as PublicCopy))
  onRetry.mockReset()
  localStorage.setItem(KEY, JSON.stringify([copy])) // left by an earlier visit
  vi.stubGlobal('fetch', async () => new Response('', { status: h.served ? 200 : 404 }))
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() })

it('names the file and offers Retry and Take down', async () => {
  await show()
  expect(host.textContent).toContain('“cat.png” may still be public')
  await click('Retry')
  expect(onRetry).toHaveBeenCalledWith(expect.objectContaining({ id: 'f1' }))
  await click('Take down')
  expect(host.textContent).not.toContain('may still be public')
  expect(host.textContent).toContain('Taken down')
  expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual([])
})

it('a take down that fails keeps the notice and says why', async () => {
  h.down.mockRejectedValue(new Error('This file may still be public: Delete failed'))
  await show()
  await click('Take down')
  expect(host.textContent).toContain('“cat.png” may still be public')
  expect(host.textContent).toContain('Delete failed')
})

it('a copy that never landed needs no notice', async () => {
  h.served = false
  await show()
  expect(host.textContent).toBe('')
  expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual([])
})

it("after an account switch the next person does not see the first one's", async () => {
  await show()
  expect(host.textContent).toContain('cat.png')
  await show('somebody else')
  expect(host.textContent).toBe('')
})
