// @vitest-environment jsdom
// Spec R11: the list or grid choice was not remembered; every visit reset to list.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect, beforeEach } from 'vitest'
import { readViewMode, saveViewMode, VIEW_MODE_KEY } from './viewMode'

beforeEach(() => localStorage.clear())

describe('view mode', () => {
  it('is list until the user picks grid, and grid is remembered', () => {
    expect(readViewMode()).toBe('list')
    saveViewMode('grid')
    expect(localStorage.getItem(VIEW_MODE_KEY)).toBe('grid')
    expect(readViewMode()).toBe('grid')
  })
  it('treats anything else stored as list', () => {
    localStorage.setItem(VIEW_MODE_KEY, 'tiles')
    expect(readViewMode()).toBe('list')
  })
  it('the file list starts from, and saves, the remembered mode', () => {
    const src = readFileSync(join(__dirname, 'FileBrowser.tsx'), 'utf8')
    expect(src).toContain('useState<ViewMode>(readViewMode)')
    expect(src).toMatch(/saveViewMode\(mode\)/)
  })
})
