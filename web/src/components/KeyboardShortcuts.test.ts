// @vitest-environment jsdom
// The keys as a person without a mouse meets them (tour of 2027-01-02).
import { act, createElement as el } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ ctx: {} as Record<string, unknown> }))
vi.mock('@cloistr/ui/components', () => ({ ConfirmModal: (p: { isOpen: boolean }) => (p.isOpen ? 'really delete?' : null) }))
vi.mock('../state/useStash', () => ({ useStash: () => h.ctx }))
vi.mock('./downloadFile', () => ({ downloadFile: vi.fn(async () => {}) }))
import { downloadFile } from './downloadFile'
import { KeyboardShortcuts } from './KeyboardShortcuts'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let box: HTMLElement
const clicked: string[] = []
const newFolder = vi.fn()
const file = (name: string) => ({ name, sha256: name })
/** The list as FileBrowser draws it: sorted by name, though the store has it otherwise. */
const show = async (over: object = {}) => {
  Object.assign(h.ctx, over)
  const selected = h.ctx.selectedFiles as Set<string>
  await act(async () =>
    root.render(
      el('div', null, el(KeyboardShortcuts, { onNewFolder: newFolder }), el('button', { id: 'move', onClick: () => clicked.push('move') }), el('select', { id: 'sort' }),
        el('div', { id: 'file-list-body' }, ['a', 'b', 'c'].map((n) => el('div', { key: n, className: `fb-row${selected.has(n) ? ' selected' : ''}` }, el('input', { type: 'checkbox', id: `tick-${n}` }), el('button', { className: 'fb-name-btn', id: n, onClick: () => clicked.push(n) }))))),
    ),
  )
}
const press = async (key: string, on = document.body as Element, over: object = {}) => {
  const e = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...over })
  await act(async () => {
    on.dispatchEvent(e)
    await new Promise((r) => setTimeout(r, 5))
  })
  return e.defaultPrevented
}
const $ = (id: string) => document.getElementById(id)!

beforeEach(async () => {
  clicked.length = 0
  newFolder.mockClear()
  vi.mocked(downloadFile).mockClear()
  h.ctx = { files: ['c', 'a', 'b'].map(file), folders: [], specialFiles: [], view: 'my-files', selectedFiles: new Set(['a']), selectedFolders: new Set(), selectedNames: ['a'], activeTagFilter: '', sortPrefs: { field: 'name', dir: 'asc' }, selectAll: vi.fn(), clearSelection: vi.fn(), deleteSelected: vi.fn(), toggleFileSelection: vi.fn(), toggleFolderSelection: vi.fn() }
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
  await show()
})
afterEach(async () => {
  await act(async () => root.unmount())
  box.remove()
})

it('work right after ticking a file', async () => {
  await press('Escape', $('tick-a'))
  expect(h.ctx.clearSelection).toHaveBeenCalledTimes(1)
  await press('Delete', $('tick-a'))
  expect(box.textContent).toContain('really delete?')
})

it('Enter on a button is the button\'s own; on the list it opens the file, and downloads nothing', async () => {
  expect(await press('Enter', $('move'))).toBe(false)
  await press('Enter')
  expect(clicked).toEqual(['a'])
  expect(downloadFile).not.toHaveBeenCalled()
})

it('arrows go by what is on screen and take the focus along; a menu keeps its own', async () => {
  await press('ArrowDown')
  expect(h.ctx.toggleFileSelection).toHaveBeenCalledWith('b')
  expect(document.activeElement!.id).toBe('b')
  expect(await press('ArrowDown', $('sort'))).toBe(false)
  await show({ sortPrefs: { field: 'name', dir: 'desc' }, selectedFiles: new Set(['b']) })
  await press('ArrowDown')
  expect(h.ctx.toggleFileSelection).toHaveBeenLastCalledWith('a')
})

it('nothing happens behind an open window or menu', async () => {
  for (const role of ['dialog', 'menu']) {
    const win = document.body.appendChild(document.createElement('div'))
    win.setAttribute('role', role)
    for (const key of ['n', 'd', 'Delete', 'ArrowDown', 'Escape']) await press(key)
    await press('a', document.body, { ctrlKey: true })
    win.remove()
  }
  expect([newFolder, downloadFile, ...['selectAll', 'clearSelection', 'toggleFileSelection'].map((n) => h.ctx[n])].map((f) => (f as import('vitest').Mock).mock.calls.length)).toEqual([0, 0, 0, 0, 0])
  await press('n')
  expect(newFolder).toHaveBeenCalledTimes(1)
})

it('Delete does nothing in Trash, where the files are already', async () => {
  await show({ view: 'trash', specialFiles: [file('a')] })
  await press('Delete')
  expect(box.textContent).not.toContain('really delete?')
})
