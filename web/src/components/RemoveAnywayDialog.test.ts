// @vitest-environment jsdom
// Spec R48: the refusal first, then what goes and what may be lost, then a
// second confirmation.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ offer: null as object | null, ran: 0, closed: 0 }))
vi.mock('@cloistr/ui/components', async () => {
  const { createElement: el } = await import('react')
  return { Modal: (p: { children: unknown; footer: unknown }) => el('div', null, p.children as never, p.footer as never) }
})
vi.mock('../state/useStash', () => ({ useStash: () => ({ anywayOffer: h.offer, setAnywayOffer: () => h.closed++ }) }))
import { RemoveAnywayDialog } from './RemoveAnywayDialog'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let box: HTMLElement
const click = (re: RegExp) => act(async () => [...box.querySelectorAll('button')].find((b) => re.test(b.textContent!))!.click())
beforeEach(() => {
  h.ran = h.closed = 0
  h.offer = { title: 't', refusal: 'Nothing was deleted.', action: 'Delete the folder anyway', toTrash: ['a.txt', 'b.txt'], warning: '3 files cannot be read and may be lost with the folder.', run: async () => { h.ran++ } }
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
})
afterEach(async () => { await act(async () => root.unmount()); box.remove() })

it('asks twice, and lists what goes in between', async () => {
  await act(async () => root.render(createElement(RemoveAnywayDialog)))
  expect(box.textContent).toContain('Nothing was deleted.')
  expect(box.textContent).not.toContain('a.txt')
  await click(/^Delete the folder anyway…$/)
  expect(h.ran).toBe(0)
  expect(box.textContent).toMatch(/These 2 files move to Trash:a\.txtb\.txt3 files cannot be read and may be lost with the folder\. This cannot be undone/)
  await click(/^Yes, delete the folder anyway$/)
  expect([h.ran, h.closed]).toEqual([1, 1])
})
it('Cancel does nothing', async () => {
  await act(async () => root.render(createElement(RemoveAnywayDialog)))
  await click(/^Delete the folder/)
  await click(/^Cancel$/)
  expect([h.ran, h.closed]).toEqual([0, 1])
})
