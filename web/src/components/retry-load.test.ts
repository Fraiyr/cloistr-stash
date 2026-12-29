// Spec R12: a failed load showed a bare red "Failed to load files" with no
// way to try again short of reloading the page.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'

const browser = readFileSync(join(__dirname, 'FileBrowser.tsx'), 'utf8')
const provider = readFileSync(join(__dirname, '..', 'state', 'StashProvider.tsx'), 'utf8')

describe('a failed load', () => {
  it('offers Retry, which reloads the view on screen', () => {
    const i = browser.indexOf('if (error)')
    const block = browser.slice(i, browser.indexOf('\n    )\n', i))
    expect(block).toContain('className="fb-status fb-error" role="alert"')
    expect(block).toMatch(/onClick=\{\(\) => void reloadCurrentView\(\)\}/)
    expect(block).toContain('Retry')
  })
  it('says in plain words what failed and what to do', () => {
    expect(provider).not.toMatch(/setError\('Failed to load/)
    expect(provider).toContain('Could not load your files: the relay did not answer. Check your connection and try again.')
  })
})
