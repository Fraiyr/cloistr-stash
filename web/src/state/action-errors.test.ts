// A failed action (rename, move, delete, restore, tags, copy, trash) must be
// told in a toast and leave the file list on screen. Before, each one set the
// provider's list-wide `error`, which replaced the whole file list with the
// error text until the next load. Only a failed LOAD may do that.
//
// Source check, like view-reload.test.ts: rendering the provider would need
// the relay, the signer and the key store faked end to end.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const PROVIDER = readFileSync(join(__dirname, 'StashProvider.tsx'), 'utf8')

function callback(name: string): string {
  const start = PROVIDER.indexOf(`const ${name} = useCallback(`)
  expect(start, `${name} not found`).toBeGreaterThan(-1)
  return PROVIDER.slice(start, PROVIDER.indexOf('\n  const ', start + 1))
}

const ACTIONS = [
  'deleteFile', 'deleteFolder', 'deleteSelected', 'moveFiles', 'restoreFiles',
  'permanentDeleteFile', 'emptyTrash', 'renameFile', 'renameFolder',
  'copyFile', 'setFileTags', 'uploadDirectory',
]

describe('a failed action keeps the file list on screen', () => {
  it.each(ACTIONS)('%s reports failure in a toast, never the list-wide error', (name) => {
    const body = callback(name)
    expect(body, `${name} still replaces the list with an error`).not.toMatch(/setError\((?!null\))/)
    expect(body, `${name} no longer tells the user it failed`).toContain('failAction(')
  })

  it.each(['moveFile', 'moveSelected'])('%s moves through moveFiles, which reports', (name) => {
    expect(callback(name)).toContain('moveFiles(')
  })

  it('failAction shows an error toast', () => {
    const body = callback('failAction')
    expect(body).toMatch(/\.error\(message\)/)
  })

  it('a failed load still shows its error in place of the list', () => {
    expect(PROVIDER).toContain("setError('Could not load your files: ")
  })
})
