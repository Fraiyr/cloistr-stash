// @vitest-environment jsdom
// The record of a file no longer carries the hash its public address is made
// of, so File info works the address out from the file, when asked.
import { act, createElement as el } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ find: null as unknown as (f: { name: string }) => Promise<string>, state: 'published' }))
vi.mock('@cloistr/stash-core/publish', () => ({
  PUBLIC_BLOB_HOST: 'https://blobs.test',
  publicUrlForFile: () => null,
  findPublicUrl: (f: never) => h.find(f),
  checkPublished: async () => h.state,
}))
import { FileInfoModal } from './FileInfoModal'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let box: HTMLElement
const nothing = () => {}
const a = { name: 'a.txt', sha256: 'aa', size: 1 } as never
const b = { name: 'b.txt', sha256: 'bb', size: 1 } as never
const show = (file: never) =>
  act(async () => root.render(el(FileInfoModal, { file, onClose: nothing, onPreview: nothing, onShare: nothing, onVersions: nothing, onDelete: nothing })))
const ask = () => box.querySelector<HTMLButtonElement>('#file-info-find-public')!
beforeEach(() => {
  h.state = 'published'
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
})
afterEach(async () => {
  await act(async () => root.unmount())
  box.remove()
})

it('reads nothing until asked, then shows the link of a published file', async () => {
  const find = vi.fn(async () => 'https://blobs.test/worked-out')
  h.find = find
  await show(a)
  expect(find).not.toHaveBeenCalled()
  await act(async () => ask().click())
  expect(box.querySelector('#file-info-public-url')!.textContent).toBe('https://blobs.test/worked-out')
})

it('says so of one that is not public, and why it could not tell', async () => {
  h.state = 'not-published'
  h.find = async () => 'https://blobs.test/x'
  await show(a)
  await act(async () => ask().click())
  expect(box.textContent).toContain('Not shared publicly')
  h.find = async () => Promise.reject(new Error('Download failed: 503'))
  await show(b)
  await act(async () => ask().click())
  expect(box.querySelector('[role=alert]')!.textContent).toMatch(/Could not check/)
  expect(ask().disabled).toBe(false)
})

it('an answer that comes late is not shown for the next file', async () => {
  let answer!: (url: string) => void
  h.find = () => new Promise((r) => (answer = r))
  await show(a)
  await act(async () => ask().click())
  await show(b)
  await act(async () => answer('https://blobs.test/of-a'))
  expect(box.textContent).not.toContain('of-a')
  expect(ask().disabled).toBe(false)
})
