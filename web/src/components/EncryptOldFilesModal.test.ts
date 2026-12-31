// @vitest-environment jsdom
// Spec R56, the window: it opens only from the menu, says that the original is
// removed, leaves files with earlier versions out, and names lost shares first.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  files: [] as object[],
  versions: {} as Record<string, string[]>,
  shares: new Map<string, number>(),
  unread: 0,
  used: [] as string[],
  offered: null as null | { err: Error; run: (ok: string[]) => Promise<void> },
  postsRead: true,
  pending: new Set<string>(),
  calls: [] as string[],
  fail: null as Error | null,
  kept: false,
}))
vi.mock('@cloistr/ui/components', async () => {
  const { createElement: el } = await import('react')
  return { Modal: (p: { isOpen: boolean; children: unknown; footer: unknown }) => (p.isOpen ? el('div', null, p.children as never, p.footer as never) : null) }
})
vi.mock('@cloistr/stash-core/publicUse', () => ({ publicUse: async () => ({ used: new Set(h.used), complete: h.postsRead }) }))
vi.mock('../state/useStash', () => ({ useStash: () => ({ offerRemoveAnyway: async (err: Error, run: (ok: string[]) => Promise<void>) => { h.offered = { err, run }; return true } }) }))
vi.mock('../state/driveSource', () => ({ fetchDrive: async () => ({ files: h.files }) }))
vi.mock('@cloistr/stash-core/sharing', () => {
  class RevokeIncompleteError extends Error {}
  const go = (how: string) => async (f: { id: string }, o?: { agreed?: string[] }) => {
    h.calls.push(`${how}:${f.id}${o?.agreed ? `:${o.agreed}` : ''}`)
    if (h.fail) throw h.fail
    return { originalKept: h.kept }
  }
  return {
    RevokeIncompleteError,
    Sharing: {
      earlierVersions: async (f: { id: string }) => h.versions[f.id] ?? [],
      outgoingShareCounts: async () => ({ counts: h.shares, unread: h.unread }),
      pendingRevoke: (id: string) => (h.pending.has(id) ? {} : null),
      encryptOldFile: go('encrypt'),
      retryRevoke: go('retry'),
    },
  }
})
import { MayBeUsedError } from '@cloistr/stash-core/blobUse'
import { RevokeIncompleteError } from '@cloistr/stash-core/sharing'
import { EncryptOldFilesModal, oldFilesOf } from './EncryptOldFilesModal'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const old = (id: string, over: object = {}) => ({ id, name: `${id}.txt`, pubkey: 'me', sha256: 'a'.repeat(64), ...over })
let root: Root
let box: HTMLElement
const changed = vi.fn()
const text = () => box.textContent!.replace(/\s+/g, ' ')
const button = (re: RegExp) => [...box.querySelectorAll('button')].find((b) => re.test(b.textContent!))
const click = (re: RegExp) => act(async () => { button(re)!.click(); await new Promise((r) => setTimeout(r, 20)) })
const open = () => act(async () => { root.render(createElement(EncryptOldFilesModal, { isOpen: true, account: 'me', onClose: () => {}, onChanged: changed })); await new Promise((r) => setTimeout(r, 20)) })

beforeEach(() => {
  Object.assign(h, { files: [old('a'), old('b')], versions: {}, shares: new Map(), unread: 0, used: [], postsRead: true, pending: new Set(), calls: [], fail: null, kept: false })
  changed.mockReset()
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
})
afterEach(async () => { await act(async () => root.unmount()); box.remove() })

describe('EncryptOldFilesModal', () => {
  it('says that the originals are removed, and does nothing until asked', async () => {
    await open()
    expect(text()).toMatch(/2 files in your Stash are stored unencrypted.*saved and opens, and then removes the original from your Stash\. Copies others made stay readable\..*stop working/)
    expect(h.calls).toEqual([])
    await click(/^Encrypt 2 files and remove the originals$/)
    expect(h.calls).toEqual(['encrypt:a', 'encrypt:b'])
    expect(text()).toContain('The original is removed from your Stash. Copies others made stay readable.')
    expect(changed).toHaveBeenCalledTimes(1)
    expect(button(/^Encrypt/)).toBeUndefined()
  })
  it('a file with earlier versions is left out unless it is chosen', async () => {
    h.versions = { b: ['1', '2'] }
    await open()
    expect(text()).toMatch(/b\.txtHas 2 earlier versions\. If you choose it, they are removed too/)
    await click(/^Encrypt 1 file and remove the original$/)
    expect(h.calls).toEqual(['encrypt:a'])
    await act(async () => box.querySelectorAll('input')[1].click())
    await click(/^Encrypt 1 file/)
    expect(h.calls).toEqual(['encrypt:a', 'encrypt:b'])
  })
  it('names the shares that stop working, and those it cannot tell', async () => {
    h.shares = new Map([['a', 2], ['z', 9]])
    h.unread = 1
    await open()
    expect(text()).toMatch(/These shares stop working: a\.txt \(2 people\)\./)
    expect(text()).toMatch(/1 share record could not be opened/)
  })
  it('a file whose public address is in use is left out unless it is chosen, and then named', async () => {
    h.files = [old('a'), old('b', { sha256: 'b'.repeat(64) })]
    h.used = ['b'.repeat(64)]
    await open()
    expect(text()).toMatch(/b\.txtIts public address is in use/)
    expect(text()).not.toContain('These public addresses stop working')
    expect(button(/^Encrypt 1 file and remove the original$/)).toBeTruthy()
    await act(async () => box.querySelectorAll('input')[1].click())
    expect(text()).toContain('These public addresses stop working: b.txt.')
  })
  it('says when the profile and posts could not be read, and ticks nothing', async () => {
    h.postsRead = false
    await open()
    expect(text()).toContain('Your profile and posts could not be read')
    expect([...box.querySelectorAll('input')].map((i) => i.checked)).toEqual([false, false])
    expect(button(/^Encrypt/)).toBeUndefined()
  })
  it('a file that failed says that nothing changed, the others go on, and it can be tried again', async () => {
    h.fail = new Error('The downloaded bytes are not the ones')
    await open()
    await click(/^Encrypt 2/)
    expect(h.calls).toEqual(['encrypt:a', 'encrypt:b'])
    expect(text()).toContain('Not encrypted, nothing was changed: The downloaded bytes')
    h.fail = null
    await click(/Try again/)
    expect(h.calls.at(-1)).toBe('encrypt:a')
  })
  it('one that stopped halfway is finished, not started again', async () => {
    h.fail = new (RevokeIncompleteError as unknown as new (m: string) => Error)('Re-encryption did not finish: x')
    await open()
    await click(/^Encrypt 2/)
    expect(text()).not.toContain('nothing was changed')
    h.pending = new Set(['a'])
    h.fail = null
    await click(/Try again/)
    expect(h.calls.at(-1)).toBe('retry:a')
  })
  it('refused because files cannot be read: stops there and asks once for all that are left', async () => {
    h.files = [old('a'), old('b'), old('c')]
    h.fail = new MayBeUsedError(['lost'])
    await open()
    await click(/^Encrypt 3/)
    expect(h.calls).toEqual(['encrypt:a'])
    expect(h.offered!.err).toBe(h.fail)
    h.fail = null
    await act(async () => h.offered!.run(['lost']))
    expect(h.calls).toEqual(['encrypt:a', 'encrypt:a:lost', 'encrypt:b:lost', 'encrypt:c:lost'])
  })
  it('says when the unencrypted data stays for another file', async () => {
    h.kept = true
    await open()
    await click(/^Encrypt 2/)
    expect(text()).toContain('goes once your other files with the same contents are encrypted too')
  })
  it('with nothing to do, offers nothing', async () => {
    h.files = []
    await open()
    expect(text()).toContain('There is nothing to do')
    expect(button(/^Encrypt/)).toBeUndefined()
  })
})

it('only own, unencrypted, stored files outside Trash count', () => {
  const files = [old('ok'), old('e', { encrypted: true }), old('v', { encryption: 'x' }), old('s', { sealed: true }), old('o', { pubkey: 'you' }), old('t', { deleted_at: 1 }), old('d', { sha256: '' }), old('root-key')]
  expect(oldFilesOf(files as never, 'me').map((f) => f.id)).toEqual(['ok'])
})

it('it is opened from the Actions menu, and never by itself', () => {
  const app = readFileSync(join(__dirname, '..', 'App.tsx'), 'utf8')
  expect(app).toContain("{ label: 'Encrypt Old Files…', onSelect: opts.onEncryptOld }")
  expect(app.match(/setEncryptOldOpen\(true\)/g)).toHaveLength(1)
  expect(app).toContain('onEncryptOld: () => setEncryptOldOpen(true)')
})
