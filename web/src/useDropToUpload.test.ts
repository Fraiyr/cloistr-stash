// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import { useDropToUpload, type DropToUpload } from './useDropToUpload'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
const uploadFiles = vi.fn(async () => {}), uploadDirectory = vi.fn(async () => {}), say = vi.fn()
const show = async (active: boolean, over: Partial<DropToUpload> = {}) => {
  const Page = () => (useDropToUpload(active, { refusal: null, uploadFiles, uploadDirectory, say, ...over }), null)
  root = createRoot(document.createElement('div'))
  await act(async () => root.render(createElement(Page)))
}
const file = new File(['x'], 'x')
const drop = (entries: object[], types = ['Files']) => {
  const e = new Event('drop', { bubbles: true, cancelable: true })
  Object.assign(e, { dataTransfer: { types, files: entries.map(() => file), items: entries.map((x) => ({ webkitGetAsEntry: () => x })) } })
  document.body.dispatchEvent(e)
  return e.defaultPrevented
}
afterEach(async () => {
  await act(async () => root.unmount())
  document.body.innerHTML = ''
  vi.clearAllMocks()
})

it('takes files and folders anywhere on the page', async () => {
  await show(true)
  document.body.innerHTML = '<div class="modal hidden" role="dialog"><div role="dialog"></div></div>'
  expect(drop([{ isDirectory: false }])).toBe(true)
  expect(uploadFiles).toHaveBeenCalledWith([file])
  drop([{ isDirectory: true }, { isDirectory: false }])
  expect(uploadDirectory).toHaveBeenCalledTimes(1)
  expect(uploadFiles).toHaveBeenCalledTimes(1)
})
it('leaves dragged text alone, and everything while signed out', async () => {
  await show(true)
  expect(drop([], ['text/plain'])).toBe(false)
  await act(async () => root.unmount())
  await show(false)
  expect(drop([{ isDirectory: false }])).toBe(false)
  expect(uploadFiles).not.toHaveBeenCalled()
})
it('uploads nothing outside My Files, and says why; nor behind a dialog', async () => {
  await show(true, { refusal: 'Open My Files' })
  expect(drop([{ isDirectory: false }])).toBe(true)
  expect(say).toHaveBeenCalledWith('Open My Files')
  await act(async () => root.unmount())
  await show(true)
  document.body.innerHTML = '<div role="dialog"></div>'
  expect(drop([{ isDirectory: false }])).toBe(true)
  expect(uploadFiles).not.toHaveBeenCalled()
})
