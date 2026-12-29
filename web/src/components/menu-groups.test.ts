// Spec R44 (card #612 item 5): the file menu had 14 flat items with Share,
// Manage Shares and Publish publicly side by side, and Encryption Info, the
// E2E badge and the hash always on show.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'

const browser = readFileSync(join(__dirname, 'FileBrowser.tsx'), 'utf8')
const info = readFileSync(join(__dirname, 'FileInfoModal.tsx'), 'utf8')

function normalMenu(): string {
  const i = browser.indexOf('const fileMenuItems = ')
  const body = browser.slice(i, browser.indexOf('\n  }\n', i))
  return body.slice(body.indexOf("view === 'trash'") === -1 ? 0 : body.indexOf('const items'))
}

describe('file menu groups', () => {
  it('runs Open, Share, Organise, History, Details, Delete in that order', () => {
    const groups = [...normalMenu().matchAll(/group: '([a-z]+)'/g)].map((m) => m[1])
    const order = groups.filter((g, i) => g !== groups[i - 1])
    expect(order).toEqual(['open', 'share', 'organise', 'history', 'details', 'delete'])
  })
  it('names the share actions plainly and keeps "publicly" on the unencrypted one', () => {
    const m = normalMenu()
    expect(m).toContain("label: 'Share with a person…'")
    expect(m).toContain("label: 'Manage access…'")
    expect(m).toContain("label: 'Publish publicly…'")
  })
  it('offers Star in the menu, and no longer lists Encryption Info', () => {
    const m = normalMenu()
    expect(m).toMatch(/key: 'star'/)
    expect(m).not.toContain("label: 'Encryption Info'")
  })
  it('the row ⋮ menu draws a divider where the group changes', () => {
    const i = browser.indexOf('function RowMenu(')
    const row = browser.slice(i, browser.indexOf('\nfunction ', i + 1))
    expect(row).toContain('className="fb-menu-sep" role="separator"')
    expect(row).toMatch(/\.group !== \(items\[i - 1\] as GroupedMenuEntry\)\.group/)
  })
})

describe('technical details behind a toggle', () => {
  it('File Info keeps Encrypted and Hash inside a Details toggle, with Encryption info there', () => {
    const d = info.slice(info.indexOf('<details className="file-info-details">'), info.indexOf('</details>'))
    expect(d).toContain('<summary>Details</summary>')
    expect(d).toContain('<dt>Encrypted</dt>')
    expect(d).toContain('<dt>Hash</dt>')
    expect(d).toContain('Encryption info…')
  })
  it('list rows no longer show the E2E badge', () => {
    expect(browser).not.toMatch(/<span className="fb-e2e" title=\{e2eBadgeTitle/)
  })
})
