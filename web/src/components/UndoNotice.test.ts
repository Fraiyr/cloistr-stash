// @vitest-environment jsdom
// "… is in Trash. Undo": says what went, undoes it, and waits for a hand on it.
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ trashed: null as { name: string }[] | null, undone: 0, dismissed: 0 }))
const dismissTrashed = () => { h.dismissed++ }
vi.mock('../state/useStash', () => ({
  useStash: () => ({ trashed: h.trashed, dismissTrashed, undoTrash: async () => { h.undone++ } }),
}))
import { UNDO_MS, UndoNotice } from './UndoNotice'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let box: HTMLElement
const show = (trashed: { name: string }[] | null) => act(async () => {
  h.trashed = trashed
  root.render(createElement(UndoNotice))
})
const wait = (ms: number) => act(async () => { vi.advanceTimersByTime(ms) })
beforeEach(() => {
  vi.useFakeTimers()
  h.undone = h.dismissed = 0
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
})
afterEach(async () => {
  await act(async () => root.unmount())
  box.remove()
  vi.useRealTimers()
})

it('is there, empty, before anything is deleted: a screen reader reads only changes', async () => {
  await show(null)
  expect(box.querySelector('[role=status]')!.textContent).toBe('')
})

it('names one file, counts several, and Undo undoes', async () => {
  await show([{ name: 'a.txt' }])
  expect(box.textContent).toContain('“a.txt” is in Trash.')
  await show([{ name: 'a.txt' }, { name: 'b.txt' }])
  expect(box.textContent).toContain('2 files are in Trash.')
  await act(async () => [...box.querySelectorAll('button')].find((b) => b.textContent === 'Undo')!.click())
  expect(h.undone).toBe(1)
})

it('goes by itself, but not while the focus is in it', async () => {
  await show([{ name: 'a.txt' }])
  const undo = box.querySelector('button')!
  await act(async () => undo.focus())
  await wait(UNDO_MS * 3)
  expect(h.dismissed).toBe(0)
  await act(async () => undo.blur())
  await wait(UNDO_MS - 1)
  expect(h.dismissed).toBe(0)
  await wait(1)
  expect(h.dismissed).toBe(1)
})
