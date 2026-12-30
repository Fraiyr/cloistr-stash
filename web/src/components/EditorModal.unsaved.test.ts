// @vitest-environment jsdom
// Live 2026-12-30: two saves reached storage but the file's record never
// changed, because the editor was closed and the page reloaded while they were
// still running; nothing warned. And every save reloaded the list, which
// remounted the editor on the version it was opened from, so text typed since
// was dropped and a second save would have undone the first.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  text: 'one',
  saves: [] as Array<{ text: string; ok: () => void; fail: (e: Error) => void }>,
  drafts: new Map<string, { text: string; at: number; base?: string }>(),
  sameAccount: true,
  full: false, // the device refuses to keep anything
  toasts: [] as string[],
}))
vi.mock('@cloistr/ui/components', () => ({ useToast: () => ({ error: (m: string) => h.toasts.push(m) }) }))
vi.mock('@cloistr/stash-core/authBridge', () => ({ authPort: { pubkey: 'me' } }))
vi.mock('@cloistr/stash-core/drafts', () => ({
  holdEditor: () => () => {},
  notOpenElsewhere: async (d: unknown) => d,
  openDraftSlot: async (_f: unknown, _e: string, id: string) => {
    let closed = false
    return {
      save: async (d: { text: string; base: string }) => {
        if (closed) throw new Error('the editor was closed')
        if (h.full) throw new Error('QuotaExceededError')
        h.drafts.set(id, { ...d, at: 1 })
      },
      clear: async () => void h.drafts.delete(id),
      close: () => { closed = true },
    }
  },
  listDrafts: async (_f: unknown, id: string) => (h.drafts.has(id) ? [{ fileId: id, editor: 'e', name: 'a.txt', ...h.drafts.get(id)! }] : []),
  clearDraft: async (_f: unknown, _e: string, id: string) => void h.drafts.delete(id),
}))
vi.mock('@cloistr/stash-core/keys', () => ({ Keys: { isAccount: () => h.sameAccount } }))
vi.mock('./downloadFile', () => ({ downloadFile: async () => {} }))
vi.mock('@cloistr/stash-core/textFormat', () => ({ UnsafeEncodingError: class extends Error {} }))
vi.mock('@cloistr/stash-core/collaboration', () => {
  const make = (file: { id: string }) => {
    const y = {
      value: h.text,
      toString: () => y.value,
      get length() { return y.value.length },
      delete: () => { y.value = '' },
      insert: (_i: number, t: string) => { y.value = t },
      observe: () => {},
      unobserve: () => {},
    }
    return { fileId: file.id, fence: {}, yDoc: { getText: () => y, transact: (f: () => void) => f() } }
  }
  return {
    Collaboration: {
      startSession: async (f: { id: string }) => make(f),
      endSession: async () => {},
      saveDocument: (s: ReturnType<typeof make>) =>
        new Promise<string>((ok, fail) => {
          const text = s.yDoc.getText().toString()
          h.saves.push({ text, ok: () => ok(text), fail })
        }),
    },
  }
})

import { EditorModal } from './EditorModal'

let root: Root
let host: HTMLElement
let onClose: ReturnType<typeof vi.fn<() => void>>
const file = { id: 'f1', name: 'a.txt', sha256: 'x' } as never
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const show = async (f: unknown) => {
  await act(async () => root.render(createElement(EditorModal, { file: f as never, onClose })))
  await settle()
}
const box = () => host.querySelector('textarea')!
const type = (t: string) => act(async () => { box().value = t; box().dispatchEvent(new Event('input', { bubbles: true })) })
const click = (label: string) => act(async () => {
  await Promise.resolve()
  ;[...host.querySelectorAll('button')].find((b) => (b.getAttribute('aria-label') ?? b.textContent) === label)!.click()
})
const status = () => host.querySelector('#editor-status')!.textContent
const leaving = () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented }

beforeEach(async () => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  h.text = 'one'; h.saves.length = 0; h.drafts.clear(); h.toasts.length = 0; h.full = false; h.sameAccount = true
  onClose = vi.fn<() => void>()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  await show(file)
})
afterEach(async () => { await act(async () => root.unmount()); host.remove(); vi.restoreAllMocks() })

describe('closing with text that is not stored', () => {
  it('asks first, and keeps the text on this device', async () => {
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await type('two')
    await click('Close')
    expect(ask.mock.calls[0][0]).toMatch(/not saved.*kept on this device/is)
    expect(onClose).not.toHaveBeenCalled()
    expect(h.drafts.get('f1')?.text).toBe('two')
    ask.mockReturnValue(true)
    await click('Close editor')
    expect(onClose).toHaveBeenCalled()
  })

  it('asks while a save is still running, and the page asks before it unloads', async () => {
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await type('two')
    await click('Save')
    expect(status()).toBe('Saving...')
    await click('Close')
    expect(ask).toHaveBeenCalledTimes(1)
    expect(leaving()).toBe(true)
    await act(async () => h.saves[0].ok())
    await settle()
    expect(leaving()).toBe(false)
    await click('Close')
    expect(ask).toHaveBeenCalledTimes(1)
    expect(h.drafts.size).toBe(0)
  })

  it('does not ask when nothing changed', async () => {
    const ask = vi.spyOn(window, 'confirm')
    await click('Close')
    expect(ask).not.toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
  })
})

describe('a save is stored, or says it is not', () => {
  it('a failure says so, keeps the text, and is not hidden by closing', async () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    await type('two')
    await click('Save')
    await click('Close')
    await show(null)
    await act(async () => h.saves[0].fail(new Error('publish timed out')))
    await settle()
    expect(h.toasts.join()).toMatch(/a\.txt.*not saved.*kept on this device/i)
    expect(h.drafts.get('f1')?.text).toBe('two')
  })

  it('text typed while a save runs is still unsaved after it', async () => {
    await type('two')
    await click('Save')
    await type('three')
    await act(async () => h.saves[0].ok())
    await settle()
    expect(box().value).toBe('three')
    expect(status()).not.toBe('Saved')
    expect(leaving()).toBe(true)
    expect(h.drafts.get('f1')?.text).toBe('three')
  })
})

it('a save that ends once another file is open says nothing about that one', async () => {
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  await type('two')
  await click('Save')
  await click('Close')
  h.text = 'other'
  await show({ id: 'f2', name: 'b.txt', sha256: 'y' })
  await act(async () => h.saves[0].ok())
  await settle()
  expect(status()).toBe('Ready')
  expect(box().value).toBe('other')
  expect(leaving()).toBe(false)
})

it('a save that ends after closing does not clear newer kept text', async () => {
  vi.spyOn(window, 'confirm').mockReturnValue(true)
  await type('two')
  await click('Save')
  await type('three')
  await click('Close')
  await show(null)
  await act(async () => h.saves[0].ok())
  await settle()
  expect(h.drafts.get('f1')?.text).toBe('three')
})

describe('opening a file with kept text', () => {
  it('offers it, and puts it back when asked', async () => {
    await show(null)
    h.drafts.set('f1', { text: 'lost work', at: 1, base: 'x' })
    await show(file)
    expect(box().value).toBe('one')
    expect(host.textContent).toMatch(/changes.*never saved/i)
    expect(box().disabled).toBe(true) // decided on before typing
    await click('Use them')
    expect(box().value).toBe('lost work')
    await click('Save')
    expect(h.saves[0].text).toBe('lost work')
  })

  it('discards it only when asked', async () => {
    await show(null)
    h.drafts.set('f1', { text: 'lost work', at: 1, base: 'x' })
    await show(file)
    await click('Discard them')
    await settle()
    expect(h.drafts.size).toBe(0)
    expect(box().value).toBe('one')
  })
})

it('a list reload never remounts the editor: the dialogs keep one place in every state', () => {
  const src = readFileSync(join(__dirname, 'FileBrowser.tsx'), 'utf8')
  const body = src.slice(src.indexOf('const withModals'), src.indexOf('\nfunction ', src.indexOf('const withModals')))
  expect(body.match(/\{modals\}/g)).toHaveLength(1)
  const returns = body.match(/^ {2,4}(if \(loading\) )?return\b.*/gm)!
  expect(returns.length).toBeGreaterThanOrEqual(5)
  expect(returns.filter((r) => !r.includes('withModals('))).toEqual([])
})

describe('kept text on a file that changed since', () => {
  it('says so, and offers to view or copy it', async () => {
    await show(null)
    h.drafts.set('f1', { text: 'lost work', at: 1, base: 'older' })
    await show(file)
    expect(host.textContent).toContain('This file was changed since')
    expect(host.textContent).toContain('Using them replaces that text')
    await click('View them')
    expect(host.querySelector('.editor-kept-text')!.textContent).toBe('lost work')
    expect(box().value).toBe('one')
  })

  it('says nothing of the kind when it did not', async () => {
    await show(null)
    h.drafts.set('f1', { text: 'lost work', at: 1, base: 'x' })
    await show(file)
    expect(host.textContent).not.toContain('changed since')
  })
})

describe('the device cannot keep the text', () => {
  it('closing says so instead of promising it is kept', async () => {
    h.full = true
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false)
    await type('two')
    await click('Close')
    await settle()
    expect(ask.mock.calls[0][0]).toMatch(/NOT kept on this device: copy your text/)
    expect(ask.mock.calls[0][0]).not.toMatch(/offers them/)
    expect(status()).toContain('NOT kept')
  })

  it('so does a failed save', async () => {
    h.full = true
    await type('two')
    await click('Save')
    await act(async () => h.saves[0].fail(new Error('relay down')))
    await settle()
    expect(status()).toMatch(/Not saved: relay down\. NOT kept on this device/)
  })
})

describe('an account switch with the editor open', () => {
  it('keeps the last words typed, and the text leaves the screen', async () => {
    await type('typed just now')
    await act(async () => root.render(null)) // what a new key on the screen does
    await settle()
    expect(h.drafts.get('f1')?.text).toBe('typed just now')
    expect(host.textContent).toBe('')
  })

  it('a save that fails after it does not name the file to the next person', async () => {
    await type('two')
    await click('Save')
    await act(async () => root.render(null))
    h.sameAccount = false
    await act(async () => h.saves[0].fail(new Error('account changed')))
    await settle()
    expect(h.toasts.join()).toMatch(/was not saved/)
    expect(h.toasts.join()).not.toContain('a.txt')
  })

  it('says so when they could not be kept', async () => {
    h.full = true
    await type('two')
    await act(async () => root.render(null))
    await settle()
    expect(h.toasts.join()).toMatch(/could not be kept/)
  })
})
