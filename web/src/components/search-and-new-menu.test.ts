// @vitest-environment jsdom
// Card #612 (6): a search stayed applied across sections (Trash said "No files
// match your search" for a search typed in My Files), and the + New menu
// stayed open after Escape.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect, afterEach } from 'vitest'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { NewButton } from './NewButton'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root | null = null
afterEach(() => { act(() => root?.unmount()); root = null; document.body.innerHTML = '' })

describe('+ New menu', () => {
  it('closes on Escape', () => {
    const el = document.createElement('div'); document.body.appendChild(el)
    root = createRoot(el)
    act(() => root!.render(createElement(NewButton, { onNewFolder: () => {} })))
    act(() => (document.querySelector('#new-btn') as HTMLButtonElement).click())
    expect(document.querySelector('#new-dropdown-content')!.className).toContain('show')
    act(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    expect(document.querySelector('#new-dropdown-content')!.className).not.toContain('show')
  })
})

describe('moving to another section or folder drops the search', () => {
  const provider = readFileSync(join(__dirname, '..', 'state', 'StashProvider.tsx'), 'utf8')
  const callback = (name: string) => {
    const i = provider.indexOf(`const ${name} = useCallback(`)
    expect(i, name).toBeGreaterThan(-1)
    return provider.slice(i, provider.indexOf('\n  const ', i + 1))
  }
  it.each(['setView', 'navigateToFolder', 'navigateToFolderAbsolute'])('%s calls dropSearch', (name) => {
    expect(callback(name)).toContain('dropSearch()')
  })
  it('dropSearch empties the query and the results', () => {
    const body = callback('dropSearch')
    expect(body).toContain("setSearchQuery('')")
    expect(body).toContain('setSearchResults(null)')
  })
  it('the search box shows the app search text, so dropping it empties the box', () => {
    const bar = readFileSync(join(__dirname, 'SearchBar.tsx'), 'utf8')
    expect(bar).toContain('value={searchQuery}')
  })
})
