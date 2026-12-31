// @vitest-environment jsdom
// Spec R52: said once per account and browser.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { StrandedNote } from './StrandedNote'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let box: HTMLElement
const visit = async (account: string, count: number, folders = 0) => {
  if (root) await act(async () => root.unmount())
  root = createRoot(box)
  await act(async () => root.render(createElement(StrandedNote, { account, count: { files: count, folders } })))
  return box.textContent
}
beforeEach(() => {
  const disk = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => disk.get(k) ?? null, setItem: (k: string, v: string) => void disk.set(k, v) })
  box = document.body.appendChild(document.createElement('div'))
})
afterEach(() => { box.remove(); vi.unstubAllGlobals() })

it('is said once per account, and not before there is something to say', async () => {
  expect(await visit('me', 0)).toBe('')
  expect(await visit('me', 3)).toContain('3 files from deleted folders are back in My Files')
  await act(async () => root.render(createElement(StrandedNote, { account: 'me', count: { files: 2, folders: 0 } })))
  expect(box.textContent).toContain('3 files')
  expect(await visit('me', 3)).toBe('')
  expect(await visit('you', 1)).toContain('1 file from deleted folders is back')
  await act(async () => box.querySelector('button')!.click())
  expect(box.textContent).toBe('')
  expect(await visit('they', 2, 1)).toContain('1 folder and 2 files from deleted folders are back')
})
