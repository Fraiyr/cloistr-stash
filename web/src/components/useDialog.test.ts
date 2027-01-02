// @vitest-environment jsdom
// A new person with a keyboard or a screen reader, 2027-01-02: twelve of Stash's
// windows were not announced, and Tab went on behind them.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, createElement as el } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { useDialog } from './useDialog'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let box: HTMLElement
function Win({ open }: { open: boolean }) {
  const dialog = useDialog(open, 'File info')
  return el('div', null, el('button', { id: 'opener' }), el('div', { ...dialog, className: open ? 'modal' : 'modal hidden' }, el('button', { id: 'a' }), el('input', { id: 'off', disabled: true }), el('button', { id: 'z' })))
}
const show = (open: boolean) => act(async () => root.render(el(Win, { open })))
const at = () => document.activeElement!.id || document.activeElement!.getAttribute('role')
const tab = (shiftKey = false) => {
  const e = new KeyboardEvent('keydown', { key: 'Tab', shiftKey, bubbles: true, cancelable: true })
  document.activeElement!.dispatchEvent(e)
  return e.defaultPrevented
}
beforeEach(() => {
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
})
afterEach(async () => {
  await act(async () => root.unmount())
  box.remove()
})

it('has a name, takes the focus, keeps Tab inside and gives the focus back', async () => {
  await show(false)
  document.getElementById('opener')!.focus()
  await show(true)
  expect(box.querySelector('[role=dialog][aria-modal=true]')!.getAttribute('aria-label')).toBe('File info')
  expect(at()).toBe('dialog')
  expect([tab(true), at()]).toEqual([true, 'z'])
  expect([tab(), at()]).toEqual([true, 'a'])
  expect(tab()).toBe(false) // in between the browser does it
  await show(false)
  expect(at()).toBe('opener')
})

it('every window of our own is one', () => {
  const files = readdirSync(__dirname).filter((f) => f.endsWith('.tsx'))
  const own = files.filter((f) => /className=(\{`|")modal[ `"$]/.test(readFileSync(join(__dirname, f), 'utf8')))
  expect(own.length).toBeGreaterThan(9)
  for (const f of own) expect(readFileSync(join(__dirname, f), 'utf8'), f).toContain('{...dialog}')
})
