// @vitest-environment jsdom
// A copy that may be public is shown until it is settled, also after a reload.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ served: true, refuse: false, alsoElsewhere: false, deletes: 0 }))
vi.mock('@cloistr/stash-core/authBridge', () => ({
  authPort: { pubkey: 'me', isConnected: true, createDeleteAuth: async () => 'x' },
  getSigner: () => ({}),
}))
vi.mock('@cloistr/stash-core/blobUse', async (real) => ({
  ...(await real<object>()),
  hashesInUse: async () => ({ hashes: new Set(), plainIds: new Set(), sealed: false, unread: 0, unreadIds: [] }),
}))
vi.mock('@cloistr/stash-core/api', () => ({
  API: {
    getDownloadURL: (s: string) => `/${s}`,
    deleteFile: async () => {
      h.deletes++
      if (h.refuse) throw new Error('Delete failed')
      if (!h.alsoElsewhere) h.served = false
    },
  },
}))

import { beginPublicCopy, LANDING_WINDOW_MS, publicCopyFailed } from '@cloistr/stash-core/publicCopies'
import { PublicCopyNotice } from './PublicCopyNotice'

const KEY = 'cloistr-stash-unsettled-public-copies'
const note = (age: number, more = {}) =>
  localStorage.setItem(KEY, JSON.stringify([{ pubkey: 'me', sha256: 'abc', fileId: 'f1', at: Date.now() - age, ...more }]))
const notes = () => JSON.parse(localStorage.getItem(KEY)!)
let root: Root
let host: HTMLElement
const onRetry = vi.fn()
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)) })
const show = async (account: string | null = 'me') => {
  await act(async () => root.render(createElement(PublicCopyNotice, { account, files: [{ id: 'f1', name: 'cat.png', sha256: 'x' }], onRetry })))
  await settle()
}
const click = async (t: string) => {
  await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent === t)!.click())
  await settle()
}

beforeEach(() => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  Object.assign(h, { served: true, refuse: false, alsoElsewhere: false, deletes: 0 })
  onRetry.mockReset()
  note(3000) // a tab closed during the upload, a moment ago
  vi.stubGlobal('fetch', async () => new Response('', { status: h.served ? 200 : 404 }))
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.unstubAllGlobals() })

it('names the file, offers Retry and Take down, and says what Take down ends', async () => {
  await show()
  expect(host.textContent).toContain('“cat.png” may still be public')
  expect(host.textContent).toContain('also ends any link you shared to it')
  expect(h.deletes).toBe(0)
  await click('Retry')
  expect(onRetry).toHaveBeenCalledWith(expect.objectContaining({ id: 'f1' }))
  await click('Take down')
  expect(host.textContent).not.toContain('may still be public')
  expect(host.textContent).toContain('Taken down')
  expect(notes()).toMatchObject([{ down: true }]) // watched until its time is up
})

it('a take down that fails keeps the notice and says why', async () => {
  h.refuse = true
  await show()
  await click('Take down')
  expect(host.textContent).toContain('“cat.png” may still be public')
  expect(host.textContent).toContain('Delete failed')
})

it('one that is not there yet is not forgotten: it says it will look again', async () => {
  h.served = false
  await show()
  expect(host.textContent).toContain('Not published. We will check again that no public copy appears.')
  expect(notes()).toHaveLength(1)
})

it('an old one that never landed needs no notice', async () => {
  h.served = false
  note(LANDING_WINDOW_MS + 1000, { failed: true })
  await show()
  expect(host.textContent).toBe('')
  expect(notes()).toEqual([])
})

const fail = () => publicCopyFailed(beginPublicCopy({ pubkey: 'me', sha256: 'abc', fileId: 'f1' }))

it('one that turns up right after a failure here is taken down without asking', async () => {
  fail()
  await show()
  expect(h.served).toBe(false)
  expect(host.textContent).not.toContain('may still be public')
})

it('when that is refused, the signer is not asked again on every look', async () => {
  h.refuse = true
  fail()
  await show()
  for (let i = 0; i < 3; i++) {
    await act(async () => window.dispatchEvent(new StorageEvent('storage', { key: KEY })))
    await settle()
  }
  expect(h.deletes).toBe(1)
  expect(host.textContent).toContain('may still be public')
})

it('a failure from an earlier visit deletes nothing: they decide, and may keep it public', async () => {
  note(60 * 60_000, { failed: true })
  await show()
  expect(h.deletes).toBe(0)
  expect(host.textContent).toContain('“cat.png” may still be public')
  await click('Keep it public')
  expect(host.textContent).toBe('')
  expect(notes()).toEqual([])
  expect(h.served).toBe(true)
})

it('the same bytes published by somebody else: says so, and can be closed', async () => {
  h.alsoElsewhere = true
  await show()
  await click('Take down')
  expect(host.textContent).toContain('somebody else published a file with exactly the same contents')
  await click('OK')
  await click('Close')
  expect(host.textContent).toBe('')
  expect(notes()).toEqual([])
})

it("after an account switch the next person does not see the first one's", async () => {
  await show()
  expect(host.textContent).toContain('cat.png')
  await show('somebody else')
  expect(host.textContent).toBe('')
})
