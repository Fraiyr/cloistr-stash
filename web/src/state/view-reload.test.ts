// Found live 2026-10-27: after Delete, opening Trash showed "Trash is empty"
// and stayed that way, while the relay held the file with deleted_at; leaving
// Trash and coming back showed it. Every action ends by reloading the current
// view, but reloadCurrentView read `view` from the render the action started
// in (My Files), so a move to Trash that finished after the user opened Trash
// reloaded My Files and left Trash as it was before the record landed.
// The reload must go to the view on screen when the action finishes.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const PROVIDER = readFileSync(join(__dirname, 'StashProvider.tsx'), 'utf8')

function callback(name: string): string {
  const start = PROVIDER.indexOf(`const ${name} = useCallback(`)
  expect(start, `${name} not found`).toBeGreaterThan(-1)
  return PROVIDER.slice(start, PROVIDER.indexOf('\n  const ', start + 1))
}

describe('reloading after an action', () => {
  it('reloads the view on screen now, not the one the action started in', () => {
    const body = callback('reloadCurrentView')
    expect(body).toContain('viewRef.current')
    expect(body, 'still reads the captured view state').not.toMatch(/\bview ===/)
  })

  // Joining !276 and !278: a folder address whose folder list failed to load
  // shows an error with Retry, but Retry loaded the My Files root while the
  // address still named the folder, and never asked for the folder list again.
  it('Retry on a folder address loads the folder list again and opens that folder', () => {
    const body = callback('reloadCurrentView')
    const failedAt = body.indexOf('if (treeFailedRef.current)')
    expect(failedAt, 'Retry ignores a failed folder list').toBeGreaterThan(-1)
    const treeAt = body.indexOf('await loadFolderTree()')
    const openAt = body.indexOf('return openAddress(window.location.pathname)')
    expect(treeAt).toBeGreaterThan(failedAt)
    expect(openAt).toBeGreaterThan(treeAt)
    expect(openAt).toBeLessThan(body.indexOf('loadFilesFor(folderIdRef.current)'))
  })

  // Live 2026-12-29: Restore, then My Files before the restore landed: My Files
  // stayed without the file, because only Trash was reloaded.
  it.each(['restoreFiles', 'permanentDeleteFile', 'emptyTrash'])('%s reloads the view on screen, not always Trash', (name) => {
    const body = callback(name)
    expect(body).toContain('await reloadCurrentView()')
    expect(body).not.toContain("loadSpecialView('trash')")
  })

  it('a special view that loads after the user left it does not fill the next view', () => {
    const body = callback('loadSpecialView')
    const guard = body.indexOf('if (viewRef.current !== which) return')
    expect(guard).toBeGreaterThan(-1)
    expect(guard).toBeLessThan(body.indexOf('setSpecialFiles(result)'))
  })

  it('a mixed delete checks and deletes the folders first, so a refusal means nothing was deleted', () => {
    const body = callback('deleteSelected')
    expect(body.indexOf('deleteFolders(')).toBeLessThan(body.indexOf('softDeleteFile('))
  })

  it('a delete that fails part way shows what did move', () => {
    for (const name of ['deleteFolder', 'deleteSelected']) {
      const body = callback(name)
      expect(body.slice(body.indexOf('} catch'))).toContain('await reloadCurrentView()')
    }
  })

  it('both folder deletes read the drive now and hand it to deleteFolders', () => {
    for (const name of ['deleteFolder', 'deleteSelected']) expect(callback(name)).toMatch(/deleteFolders\([^)]*, await fetchDrive\(/)
  })

  it('setView records the new view before it loads', () => {
    const body = callback('setView')
    const recordAt = body.indexOf('viewRef.current = next')
    expect(recordAt, 'setView never records the view').toBeGreaterThan(-1)
    expect(recordAt).toBeLessThan(body.indexOf('await '))
  })
})
