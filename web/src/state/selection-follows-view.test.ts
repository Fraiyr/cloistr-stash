// Review on card #612: a selection survived a search, a section change and an
// account switch, so Delete (key or toolbar) could remove files no longer on
// screen, and the confirmation showed only a count.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import { describeSelection } from './selectionSummary'

const provider = readFileSync(join(__dirname, 'StashProvider.tsx'), 'utf8')
const cb = (name: string) => {
  const i = provider.indexOf(`const ${name} = useCallback(`)
  expect(i, name).toBeGreaterThan(-1)
  return provider.slice(i, provider.indexOf('\n  const ', i + 1))
}

describe('the selection follows what is on screen', () => {
  it.each(['runSearch', 'dropSearch'])('%s clears the selection', (name) => {
    const body = cb(name)
    expect(body).toContain('setSelectedFiles(new Set())')
    expect(body).toContain('setSelectedFolders(new Set())')
  })
  it('an account change drops files, search and selection', () => {
    const i = provider.indexOf('notificationOwnerRef.current = account')
    const effect = provider.slice(i, provider.indexOf('}, [account', i))
    expect(effect).toContain('setFiles([])')
    expect(effect).toContain('setSpecialFiles([])')
    expect(effect).toContain('dropSearch()')
  })
})

describe('the delete confirmation names what it deletes', () => {
  it('quotes up to five names, then says how many more', () => {
    expect(describeSelection(['a.txt'])).toBe('"a.txt"')
    expect(describeSelection(['a', 'b'])).toBe('"a" and "b"')
    expect(describeSelection(['1', '2', '3', '4', '5', '6', '7'])).toBe('"1", "2", "3", "4", "5" and 2 more')
  })
  it.each(['../components/SelectionToolbar.tsx', '../components/KeyboardShortcuts.tsx'])('%s shows the names', (f) => {
    expect(readFileSync(join(__dirname, f), 'utf8')).toContain('describeSelection(selectedNames)')
  })
})
