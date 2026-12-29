// @vitest-environment jsdom
// R33: the folder menu offers Share. Before, Sharing.shareFolder (author-checked
// since !252) had no way in from the UI, so folder sharing (STASH-43) could not
// be used from the app at all.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'

const shareFolder = vi.fn(async (..._a: unknown[]) => ({}))
const shareFile = vi.fn(async (..._a: unknown[]) => ({}))
vi.mock('@cloistr/stash-core/sharing', () => ({
  Sharing: { shareFolder: (...a: unknown[]) => shareFolder(...a), shareFile: (...a: unknown[]) => shareFile(...a), generatePublicLink: vi.fn() },
}))
vi.mock('@cloistr/stash-core/activity', () => ({ logActivity: vi.fn() }))
vi.mock('@cloistr/ui/components', () => ({
  Modal: ({ isOpen, title, children }: { isOpen: boolean; title: string; children: unknown }) =>
    isOpen ? createElement('div', { role: 'dialog', 'aria-label': title }, children as never) : null,
}))

import { ShareModal } from './ShareModal'
import type { StashFolder } from '../state/types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | null = null
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = '' })

const folder = { id: 'fold-1', name: 'Photos', pubkey: 'a'.repeat(64) } as unknown as StashFolder
const HEX = 'b'.repeat(64)

function setInput(el: HTMLInputElement, value: string) {
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  set.call(el, value)
  el.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('ShareModal for a folder', () => {
  it('shares the folder, not a file, and offers no public link', async () => {
    const el = document.createElement('div'); document.body.appendChild(el)
    root = createRoot(el)
    act(() => root!.render(createElement(ShareModal, { folder, onClose: () => {} })))
    expect(document.querySelector('[role="dialog"]')?.getAttribute('aria-label')).toBe('Share folder "Photos"')
    expect(document.body.textContent).not.toMatch(/public link/i)
    act(() => setInput(document.querySelector('#share-recipient') as HTMLInputElement, HEX))
    const btn = [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Share')!
    await act(async () => { btn.click() })
    expect(shareFolder).toHaveBeenCalledWith(folder, HEX, expect.objectContaining({ expiresAt: null }))
    expect(shareFile).not.toHaveBeenCalled()
    expect(document.querySelector('.share-status')?.textContent).toMatch(/^Shared with/)
  })
})

describe('every folder menu offers Share', () => {
  const src = readFileSync(join(__dirname, 'FileBrowser.tsx'), 'utf8')
  const section = (start: string) => {
    const i = src.indexOf(start)
    return src.slice(i, src.indexOf('\nfunction ', i + 1) === -1 ? undefined : src.indexOf('\nfunction ', i + 1))
  }
  it('the right-click folder menu', () => {
    const i = src.indexOf('const folderMenuItems = (')
    expect(src.slice(i, src.indexOf('  ]\n', i))).toContain("{ key: 'share', label: 'Share', onClick: () => setShareFolderTarget(folder) }")
  })
  it.each(['function FolderRow(', 'function FolderCard('])('the ⋮ menu in %s', (start) => {
    expect(section(start)).toContain("{ key: 'share', label: 'Share', onClick: onShare }")
  })
  it('opens the share dialog for that folder', () => {
    expect(src).toContain('<ShareModal folder={shareFolderTarget}')
  })
})
