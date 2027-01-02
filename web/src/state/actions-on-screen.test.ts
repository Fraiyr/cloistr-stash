// @vitest-environment jsdom
// The list, the sidebar, the selection bar and the Undo notice on the real
// state; only the relay, the signer and the shared widgets are stand-ins.
import { act, createElement as el } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

type F = { id: string; sha256: string; name: string; mime_type: string; size: number; folder_id?: string; deleted_at?: number }
const h = vi.hoisted(() => ({
  auth: { pubkey: 'ann' as string | null, isConnected: true },
  files: [] as unknown[],
  folders: [] as unknown[],
  said: [] as string[],
  move: null as unknown as (f: { name: string }, to: string) => Promise<void>,
  trash: null as unknown as (f: { name: string }) => Promise<void>,
  restore: null as unknown as (f: { name: string }) => Promise<void>,
}))
vi.mock('@cloistr/stash-core/authBridge', () => ({ authPort: h.auth, getSigner: () => null }))
vi.mock('@cloistr/auth', () => ({ useNostrAuth: () => ({ authState: { ...h.auth } }) }))
vi.mock('@cloistr/stash-core/operations', async (real) => ({
  ...(await real<object>()),
  delay: async () => {},
  moveFile: (f: never, to: string) => h.move(f, to),
  softDeleteFile: (f: never) => h.trash(f),
  restoreFile: (f: never) => h.restore(f),
}))
vi.mock('./driveSource', async (real) => ({ ...(await real<object>()), fetchDrive: async () => ({ files: [...h.files], folders: [...h.folders], unreadable: [], shareLists: new Map(), stopJobs: new Map() }) }))
vi.mock('@cloistr/stash-core/fileKey', async (real) => ({ ...(await real<object>()), readFileBytes: async () => new TextEncoder().encode('inside the file') }))
vi.mock('@cloistr/ui/components', async () => {
  const { createElement } = await import('react')
  const nothing = () => null
  return {
    Modal: nothing,
    ContextMenu: nothing,
    useContextMenu: () => ({ open: () => {}, menuProps: {} }),
    useToast: () => ({ success: (m: string) => h.said.push(m), error: (m: string) => h.said.push(`! ${m}`) }),
    ConfirmModal: (p: { isOpen: boolean; onConfirm: () => void; confirmText: string }) => (p.isOpen ? createElement('button', { id: 'yes', onClick: p.onConfirm }, p.confirmText) : null),
  }
})
import { API } from '@cloistr/stash-core/api'
import { Keys } from '@cloistr/stash-core/keys'
import { FileBrowser } from '../components/FileBrowser'
import { Sidebar } from '../components/Sidebar'
import { UndoNotice } from '../components/UndoNotice'
import { StashProvider } from './StashProvider'
import { useStash } from './useStash'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let box: HTMLElement
let stash: ReturnType<typeof useStash>
const Probe = () => ((stash = useStash()), null)
const file = (name: string, mime_type = 'text/plain', more: Partial<F> = {}): F => ({ id: name, sha256: name.padEnd(64, '0'), name, mime_type, size: 9, ...more })
const show = () =>
  act(async () => root.render(el(StashProvider, null, el(Probe), el(Sidebar, { onOpenNotifications() {}, onOpenActivity() {} }), el(FileBrowser, { account: h.auth.pubkey }), el(UndoNotice))))
const button = (text: string | RegExp, within: ParentNode = box) =>
  [...within.querySelectorAll('button')].find((b) => (typeof text === 'string' ? b.textContent!.trim() === text || b.getAttribute('aria-label') === text : text.test(b.textContent!)))!
const click = (b: HTMLElement, shiftKey = false) => act(async () => void b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, shiftKey })))
const box4 = (name: string) => box.querySelector<HTMLElement>(`[aria-label="Select ${name}"]`)!
const ticked = () => [...box.querySelectorAll<HTMLInputElement>('.fb-checkbox')].filter((c) => c.checked).map((c) => c.getAttribute('aria-label')!.slice(7))
const sha = (name: string) => name.padEnd(64, '0')

beforeEach(async () => {
  localStorage.clear()
  window.history.replaceState(null, '', '/files')
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.spyOn(Keys, 'restoreOwnFolderKeys').mockResolvedValue(undefined as never)
  vi.spyOn(API, 'getQuota').mockResolvedValue({ enabled: false } as never)
  h.auth.pubkey = 'ann'
  h.said = []
  h.folders = [{ id: 'f1', name: 'Letters', parent_id: '' }]
  h.files = [file('a.txt'), file('b.txt'), file('c.zip', 'application/zip'), file('d.txt')]
  h.move = h.trash = h.restore = async () => {}
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
  await show()
  await act(async () => void (await Promise.all([stash.loadFiles(), stash.loadFolderTree()])))
})
afterEach(async () => {
  await act(async () => root.unmount())
  box.remove()
  vi.restoreAllMocks()
})

it('a click on a name opens the file; one that cannot be shown opens what is known of it', async () => {
  const preview = () => !box.querySelector('#preview-modal')!.classList.contains('hidden')
  const info = () => !box.querySelector('#file-info-modal')!.classList.contains('hidden')
  await click(button('a.txt'))
  expect([preview(), info()]).toEqual([true, false])
  expect(box.querySelector('#preview-modal')!.textContent).toContain('inside the file')
  await click(button('Close preview'))
  await click(button('c.zip'))
  expect([preview(), info()]).toEqual([false, true])
})

it('Shift and a click ticks all in between, folders too, and unticks none', async () => {
  await click(box4('b.txt'))
  await click(box4('d.txt'), true)
  expect(ticked()).toEqual(['b.txt', 'c.zip', 'd.txt'])
  await click(box4('Letters'), true)
  expect(ticked()).toEqual(['Letters', 'a.txt', 'b.txt', 'c.zip', 'd.txt'])
  await click(box4('a.txt'))
  expect(ticked()).toEqual(['Letters', 'b.txt', 'c.zip', 'd.txt'])
})

it('the sidebar has one entry for the top, with the folders below it', async () => {
  const nav = box.querySelector('.sidebar-views')!
  expect(nav.textContent).not.toContain('My Stash')
  expect(button(/My Files/, nav).getAttribute('aria-current')).toBe('page')
  await click(button(/Letters/, nav))
  expect([...nav.querySelectorAll('[aria-current=page]')].map((b) => b.textContent)).toEqual([expect.stringContaining('Letters')])
})

it('deleting offers Undo, which brings back just those', async () => {
  const back: string[] = []
  h.restore = async (f) => void back.push(f.name)
  await click(box4('a.txt'))
  await click(box4('b.txt'))
  await click(button('Delete', box.querySelector('.selection-toolbar')!))
  await click(box.querySelector<HTMLElement>('#yes')!)
  expect(box.querySelector('.undo-notice')!.textContent).toContain('2 files are in Trash.')
  await click(button('Undo'))
  expect(back).toEqual(['a.txt', 'b.txt'])
  expect(box.querySelector('.undo-notice')!.textContent).toBe('')
})

it('another person signs in while it deletes: no more goes, and no name is shown', async () => {
  const gone: string[] = []
  h.trash = async (f) => {
    gone.push(f.name)
    h.auth.pubkey = 'bob'
  }
  await act(async () => stash.addToSelection([sha('a.txt'), sha('b.txt')], []))
  await act(async () => stash.deleteSelected())
  expect(gone).toEqual(['a.txt'])
  expect(box.querySelector('.undo-notice')!.textContent).toBe('')
})

it('Trash says how long files stay; an empty one does not', async () => {
  const note = () => /stay in Trash until you delete them/.test(box.textContent!)
  await act(async () => stash.setView('trash'))
  expect(note()).toBe(false)
  h.files = [file('old.txt', 'text/plain', { deleted_at: 5 })]
  await act(async () => stash.setView('trash'))
  expect(note()).toBe(true)
})

it('"Moved" counts what was moved, and says what was no longer there', async () => {
  await act(async () => stash.addToSelection([sha('a.txt'), sha('b.txt'), sha('d.txt')], []))
  h.files = h.files.filter((f) => (f as F).name !== 'b.txt') // deleted on another device
  await act(async () => stash.loadFiles())
  await act(async () => stash.moveSelected('f1'))
  expect(h.said).toEqual(['Moved 2 files to “Letters”. 1 file was no longer there.'])
})

it('a move that breaks off says how many were moved', async () => {
  h.move = async (f) => {
    if (f.name === 'b.txt') throw new Error('relay away')
  }
  await act(async () => stash.addToSelection([sha('a.txt'), sha('b.txt'), sha('d.txt')], []))
  await act(async () => stash.moveSelected('f1'))
  expect(h.said).toEqual(['! Failed to move selection (1 of 3 files were moved.)'])
})

it('deleting that breaks off: says how many went, offers Undo for those, and keeps the rest ticked', async () => {
  const back: string[] = []
  h.restore = async (f) => void back.push(f.name)
  h.trash = async (f) => {
    if (f.name === 'b.txt') throw new Error('relay away')
  }
  await act(async () => stash.addToSelection([sha('a.txt'), sha('b.txt'), sha('d.txt')], []))
  await act(async () => stash.deleteSelected())
  expect(h.said).toEqual(['! Could not finish deleting. 1 of 3 files is in Trash.'])
  expect(box.querySelector('.undo-notice')!.textContent).toContain('“a.txt” is in Trash.')
  expect(ticked()).toEqual(['b.txt', 'd.txt'])
  await click(button('Undo'))
  expect(back).toEqual(['a.txt'])
})

it('deleting that breaks off at the first file offers no Undo', async () => {
  h.trash = async () => Promise.reject(new Error('relay away'))
  await act(async () => stash.addToSelection([sha('a.txt'), sha('b.txt')], []))
  await act(async () => stash.deleteSelected())
  expect(h.said).toEqual(['! Could not finish deleting. None of the 2 files is in Trash.'])
  expect(box.querySelector('.undo-notice')!.textContent).toBe('')
})

it('when every ticked file is gone it says that nothing was moved', async () => {
  await act(async () => stash.addToSelection([sha('a.txt')], []))
  h.files = h.files.filter((f) => (f as F).name !== 'a.txt')
  await act(async () => stash.loadFiles())
  await act(async () => stash.moveSelected('f1'))
  expect(h.said).toEqual(['! Nothing was moved. 1 file was no longer there.'])
})
