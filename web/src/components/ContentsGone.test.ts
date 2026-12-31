// @vitest-environment jsdom
// Spec R49 in the app: Preview, Edit, Download (menu and the d key) and File
// Info say it, and only then offer "Remove from list".
import { act, createElement, type FunctionComponent } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ err: null as Error | null, versions: [] as string[], removed: [] as string[], file: null as object | null, set: [] as unknown[] }))
vi.mock('@cloistr/stash-core/collaboration', () => ({ Collaboration: { startSession: async () => { throw h.err }, endSession: async () => {} } }))
vi.mock('@cloistr/stash-core/fileKey', async (real) => ({ ...(await real<object>()), readFileBytes: async () => { throw h.err } }))
vi.mock('@cloistr/stash-core/sharing', () => ({ Sharing: { earlierVersions: async () => h.versions } }))
vi.mock('@cloistr/ui/components', () => ({
  useToast: () => ({ error: () => {} }),
  ConfirmModal: (p: { isOpen: boolean; message: string; confirmText: string; onConfirm: () => void }) =>
    p.isOpen ? createElement('div', null, p.message, createElement('button', { onClick: p.onConfirm }, p.confirmText)) : null,
}))
vi.mock('../state/useStash', () => ({
  useStash: () => ({ goneFile: h.file, setGoneFile: (f: unknown) => h.set.push(f), deleteFile: async (f: { id: string }) => h.removed.push(f.id), permanentDeleteFile: () => { throw new Error('for good') } }),
}))
import { ContentsGoneError, ContentsUnavailableError } from '@cloistr/stash-core/fileKey'
import { ContentsGoneDialog } from './ContentsGoneDialog'
import { EditorModal } from './EditorModal'
import { FileInfoModal } from './FileInfoModal'
import { PreviewModal } from './PreviewModal'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const file = { id: 'f', name: 'n.txt', sha256: 'a', mime_type: 'text/plain' }
let root: Root
let box: HTMLElement
const gone = vi.fn()
const show = (c: unknown, props: object) => act(async () => { root.render(createElement(c as FunctionComponent<object>, props)); await new Promise((r) => setTimeout(r, 20)) })
const button = (t: RegExp) => [...box.querySelectorAll('button')].find((b) => t.test(b.textContent!))
const press = (t: RegExp) => act(async () => { button(t)!.click(); await new Promise((r) => setTimeout(r, 20)) })

beforeEach(() => {
  Object.assign(h, { err: null, versions: [], removed: [], file: null, set: [] })
  gone.mockReset()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
})
afterEach(async () => { await act(async () => root.unmount()); box.remove(); vi.restoreAllMocks() })

describe.each([
  ['Preview', PreviewModal, null],
  ['Edit', EditorModal, null],
  ['File Info', FileInfoModal, /^Download$/],
] as const)('%s', (_n, modal, start) => {
  const open = async (err: Error) => {
    h.err = err
    await show(modal, { file, onClose: () => {}, onGone: gone, onPreview() {}, onShare() {}, onVersions() {}, onDelete() {} })
    if (start) await press(start)
  }
  it('says that the contents are gone and offers to remove the file', async () => {
    await open(new ContentsGoneError())
    expect(box.textContent).toContain('The contents of this file are no longer stored')
    await press(/Remove from list/)
    expect(gone).toHaveBeenCalledWith(file)
  })
  it('any other failure does not offer that', async () => {
    await open(new ContentsUnavailableError('503'))
    expect(box.textContent).toMatch(/try again/i)
    expect(button(/Remove from list/)).toBeUndefined()
  })
})

describe('the question', () => {
  // The file server also says 404 when it cannot find what it has.
  it('moves the file to Trash, never for good, and only when confirmed', async () => {
    h.file = file
    await show(ContentsGoneDialog, {})
    expect(box.textContent).toContain('no longer stored')
    expect(box.textContent).not.toContain('earlier versions')
    expect(box.textContent).toContain('moves to Trash')
    expect(h.removed).toEqual([])
    await press(/Remove from list/)
    expect(h.removed).toEqual(['f'])
  })
  it('points to earlier versions first', async () => {
    h.file = file
    h.versions = ['1']
    await show(ContentsGoneDialog, {})
    expect(box.textContent).toMatch(/earlier versions: look under Versions first/)
  })
})
