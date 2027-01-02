// @vitest-environment jsdom
// Live 2027-01-02: after Unpublish the window asked "Publish publicly?" again,
// with the red button, and never said that the file was taken down.
import { act, createElement as el } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'

vi.mock('@cloistr/ui/components', async () => {
  const { createElement } = await import('react')
  return { Modal: (p: { title: string; children: unknown; footer: unknown }) => createElement('div', null, createElement('h2', null, p.title), p.children as never, p.footer as never) }
})
vi.mock('../state/useStash', () => ({ useStash: () => ({ offerRemoveAnyway: async () => false }) }))
vi.mock('@cloistr/stash-core/publish', () => ({
  getPlaintextBytes: async () => new Uint8Array(),
  publishPublicly: async () => ({ sha256: 'aa', url: 'https://blobs.test/aa' }),
  setProfilePicture: async () => {},
  unpublish: async () => {},
}))
import { PublishModal } from './PublishModal'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('says that the file is taken down, and does not ask to publish it again', async () => {
  const box = document.body.appendChild(document.createElement('div'))
  const root = createRoot(box)
  const click = (text: string) => act(async () => [...box.querySelectorAll('button')].find((b) => b.textContent === text)!.click())
  const onClose = vi.fn()
  await act(async () => root.render(el(PublishModal, { file: { name: 'a.txt', sha256: 'x' } as never, onClose })))
  await click('Publish publicly')
  await click('Unpublish')
  expect(box.querySelector('h2')!.textContent).toBe('Unpublished')
  expect(box.querySelector('[role=status]')!.textContent).toMatch(/We have stopped serving this file/)
  expect(box.textContent).not.toContain('uploads an unencrypted copy')
  await click('Done')
  expect(onClose).toHaveBeenCalledOnce()
  await act(async () => root.unmount())
})
