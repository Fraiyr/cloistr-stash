// Spec R45 (card #612 item 6): sections did not change the address, so Back
// left the app and a section could not be linked or reloaded.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import { pathFor, parsePath } from './sectionUrl'

describe('section addresses', () => {
  it('maps each section and folder to its own address', () => {
    expect(pathFor('my-files', null)).toBe('/files')
    expect(pathFor('my-files', 'abc 1')).toBe('/files/abc%201')
    expect(pathFor('shared', null)).toBe('/shared')
    expect(pathFor('trash', 'ignored')).toBe('/trash')
  })
  it('reads an address back, and treats anything unknown as My Files', () => {
    expect(parsePath('/files/abc%201')).toEqual({ view: 'my-files', folderId: 'abc 1' })
    expect(parsePath('/starred/')).toEqual({ view: 'starred', folderId: null })
    expect(parsePath('/')).toEqual({ view: 'my-files', folderId: null })
    expect(parsePath('/files/%E0%A4%A')).toEqual({ view: 'my-files', folderId: null })
  })
})

describe('wiring', () => {
  const provider = readFileSync(join(__dirname, 'StashProvider.tsx'), 'utf8')
  const app = readFileSync(join(__dirname, '..', 'App.tsx'), 'utf8')
  const cb = (name: string) => {
    const i = provider.indexOf(`const ${name} = useCallback(`)
    return provider.slice(i, provider.indexOf('\n  const ', i + 1))
  }
  it.each(['setView', 'navigateToFolder', 'navigateToFolderAbsolute'])('%s records the address', (n) => {
    expect(cb(n)).toContain('recordAddress(')
  })
  it('an address is pushed only when it differs, so opening one pushes nothing and a click meanwhile still records', () => {
    expect(cb('recordAddress')).toContain('if (window.location.pathname !== path) window.history.pushState')
    expect(provider).not.toContain('fromAddressRef')
  })
  it('a folder address opens only a folder in this account tree; otherwise My Files, address replaced', () => {
    const body = cb('openAddress')
    expect(body).toContain('treeRef.current.some((f) => f.id === folderId)')
    expect(body).toContain("window.history.replaceState(null, '', '/files')")
    expect(body).toContain("navigateToFolderAbsolute('')")
  })
  it('a failed tree load is said, not opened', () => {
    expect(cb('openAddress')).toMatch(/if \(treeFailedRef\.current\) \{\s*setError\('Could not load your folders/)
    expect(cb('loadFolderTree')).toContain('treeFailedRef.current = true')
  })
  it('an account switch or sign-out goes back to My Files', () => {
    const i = provider.indexOf('notificationOwnerRef.current = account')
    const effect = provider.slice(i, provider.indexOf('}, [account', i))
    expect(effect).toContain('if (previous !== null && previous !== account)')
    expect(effect).toContain("folderIdRef.current = ''")
    expect(effect).toContain("window.history.replaceState(null, '', '/files')")
  })
  it('the app opens the address on sign-in and on Back/Forward', () => {
    expect(app).toContain('openAddressRef.current(window.location.pathname)')
    expect(app).toMatch(/addEventListener\('popstate'/)
  })
})
