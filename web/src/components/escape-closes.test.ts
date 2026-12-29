// @vitest-environment jsdom
// Escape closes Stash's hand-built dialogs and the row ⋮ menu. Before, only
// dialogs built on the shared @cloistr/ui Modal (and New Folder, Customize)
// closed on Escape; File Info, Preview, Activity, Key Backup, Comments,
// Encryption Info, Notifications and the row menu stayed open.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { useEscapeToClose } from './useEscapeToClose'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root | null = null
afterEach(() => { act(() => root?.unmount()); root = null })

function mount(open: boolean, onClose: () => void) {
  const Probe = () => { useEscapeToClose(open, onClose); return null }
  const el = document.createElement('div')
  document.body.appendChild(el)
  root = createRoot(el)
  act(() => root!.render(createElement(Probe)))
}
const press = (key: string) =>
  act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })

describe('useEscapeToClose', () => {
  it('closes an open dialog on Escape', () => {
    const onClose = vi.fn()
    mount(true, onClose)
    press('Escape')
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('ignores other keys, and does nothing while closed', () => {
    const onClose = vi.fn()
    mount(false, onClose)
    press('Escape')
    press('Enter')
    expect(onClose).not.toHaveBeenCalled()
  })

  it('stops listening once unmounted', () => {
    const onClose = vi.fn()
    mount(true, onClose)
    act(() => root!.unmount()); root = null
    press('Escape')
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('every hand-built dialog and the row menu close on Escape', () => {
  const read = (f: string) => readFileSync(join(__dirname, f), 'utf8')
  it.each([
    'FileInfoModal.tsx', 'PreviewModal.tsx', 'ActivityModal.tsx', 'BackupModal.tsx',
    'CommentsModal.tsx', 'EncryptionInfoModal.tsx', 'NotificationsModal.tsx',
  ])('%s', (f) => {
    expect(read(f)).toMatch(/useEscapeToClose\([^)]*, onClose\)/)
  })
  it('the row ⋮ menu', () => {
    const src = read('FileBrowser.tsx')
    const menu = src.slice(src.indexOf('function RowMenu('), src.indexOf('\nfunction ', src.indexOf('function RowMenu(') + 1))
    expect(menu).toContain('useEscapeToClose(open,')
  })
})
