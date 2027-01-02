/**
 * Structural guard: FileBrowser wires tags, sort/filter, copy, and folder upload.
 *
 * Same approach as FileBrowser.contextmenu.test.ts: no DOM environment, so we
 * assert wiring exists in source rather than rendering the component.
 *
 * SOURCE TEST, NOT A RENDER TEST. See FileBrowser.contextmenu.test.ts for the
 * rationale. Each test states exactly what structural claim it verifies.
 */
import { shownFiles } from '../state/shownFiles'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const SOURCE = readFileSync(join(__dirname, 'FileBrowser.tsx'), 'utf8')
const PROVIDER = readFileSync(join(__dirname, '../state/StashProvider.tsx'), 'utf8')
const OPERATIONS = readFileSync(join(__dirname, '../../packages/stash-core/src/operations.ts'), 'utf8')
const EVENTS = readFileSync(join(__dirname, '../../packages/stash-core/src/events.ts'), 'utf8')
const SHARE_MODAL = readFileSync(join(__dirname, 'ShareModal.tsx'), 'utf8')
const APP = readFileSync(join(__dirname, '../App.tsx'), 'utf8')
const MOVE_MODAL = readFileSync(join(__dirname, 'MoveModal.tsx'), 'utf8')
const SAVE = readFileSync(join(__dirname, 'SharedFolderView.tsx'), 'utf8')

describe('Tags feature', () => {
  it('file menu includes Tags… action', () => {
    const menuFn = SOURCE.slice(
      SOURCE.indexOf('const fileMenuItems'),
      SOURCE.indexOf('const folderMenuItems'),
    )
    expect(menuFn, "'Tags…' missing from file menu").toContain("'Tags…'")
  })

  it('TagsModal is defined in FileBrowser.tsx', () => {
    expect(SOURCE, 'TagsModal not defined').toContain('function TagsModal(')
  })

  it('TagsModal is used in FileBrowser modals block', () => {
    expect(SOURCE, 'TagsModal not rendered').toContain('<TagsModal')
  })

  it('operations.ts exports setFileTags', () => {
    expect(OPERATIONS, 'setFileTags not exported').toMatch(/export async function setFileTags/)
  })

  it('events.ts userTags property in EncryptedFileMetadataInput', () => {
    expect(EVENTS, 'userTags not in EncryptedFileMetadataInput').toContain('userTags')
  })

  it('events.ts emits t-tags for each userTag', () => {
    expect(EVENTS, "events.ts does not push 't' tags").toContain("['t', t.trim()")
  })
})

describe('Sort and filter controls', () => {
  it('sort field selector is present', () => {
    expect(SOURCE, 'sort select missing').toContain('fb-sort-select')
  })

  it('sort direction button is present', () => {
    expect(SOURCE, 'sort dir button missing').toContain('fb-sort-dir-btn')
  })

  it('tag filter selector is present', () => {
    expect(SOURCE, 'tag filter missing').toContain('fb-tag-filter')
  })

  it('sortPrefs is destructured from useStash', () => {
    expect(SOURCE, 'sortPrefs not destructured').toContain('sortPrefs,')
  })

  it('sortPrefs is persisted to localStorage in StashProvider', () => {
    expect(PROVIDER, 'sortPrefs not persisted').toContain("'stash:sortPrefs'")
  })

  it('shows them with the tag, in the chosen order', () => {
    const f = (name: string, created_at: number, size: number, tags: string[] = []) => ({ name, created_at, size, tags }) as never
    const all = [f('b', 1, 30, ['x']), f('A', 3, 10), f('c', 2, 20, ['x'])]
    const names = (tag: string, field: 'name' | 'date' | 'size', dir: 'asc' | 'desc') => shownFiles(all, tag, { field, dir }).map((x) => x.name)
    expect(names('', 'name', 'asc')).toEqual(['A', 'b', 'c'])
    expect(names('', 'date', 'desc')).toEqual(['A', 'c', 'b'])
    expect(names('x', 'size', 'asc')).toEqual(['c', 'b'])
  })
})

describe('Copy file', () => {
  it('file menu includes Copy to… action', () => {
    const menuFn = SOURCE.slice(
      SOURCE.indexOf('const fileMenuItems'),
      SOURCE.indexOf('const folderMenuItems'),
    )
    expect(menuFn, "'Copy to…' missing from file menu").toContain("'Copy to…'")
  })

  it('CopyModal (MoveModal with copy title) is rendered in FileBrowser', () => {
    expect(SOURCE, 'Copy to folder MoveModal missing').toContain('Copy to folder')
  })

  it('copyFile is destructured from useStash in FileBrowser', () => {
    expect(SOURCE, 'copyFile not destructured').toContain('copyFile,')
  })
})

describe('Folder upload with directory traversal', () => {
  it('uploadDirectory is declared in StashProvider interface', () => {
    expect(PROVIDER, 'uploadDirectory not in interface').toContain('uploadDirectory:')
  })

  // The walk itself: state/folderUpload.test.ts.
  it('uploadDirectory shows each file in the uploads panel, where it can be cancelled', () => {
    const fnBlock = PROVIDER.slice(PROVIDER.indexOf('const uploadDirectory'))
    expect(fnBlock).toContain('onItem: upsertUpload(pubkey)')
    expect(fnBlock).toContain('cancelledUploadsRef.current.has(id)')
  })

  it('App.tsx calls uploadDirectory on directory drop', () => {
    expect(APP).toMatch(/useDropToUpload\(screen === 'app'/)
  })

  it('App.tsx no longer shows the "not supported" notice', () => {
    expect(APP, 'old "not supported" notice still present').not.toContain(
      'Folder upload is not yet supported',
    )
  })
})

describe('Sharing links with expiry', () => {
  it('ShareModal has an expiry selector', () => {
    expect(SHARE_MODAL, 'expiry selector missing').toContain('share-expiry')
  })

  it('ShareModal passes expiresAt to Sharing.shareFile', () => {
    expect(SHARE_MODAL, 'expiresAt not passed to shareFile').toContain('expiresAt')
  })

  // The date removes the share record from the relay and nothing else (spec
  // folder-sharing F17).
  it('ShareModal says what the date of a share does not do', () => {
    expect(SHARE_MODAL).toMatch(/expirySeconds > 0 && \(/)
    expect(SHARE_MODAL).toContain('they can still open the file until you re-encrypt it')
  })
  // It was offered for links too, and nothing ever checked it: an expired link
  // went on opening the file (measured 2026-12-31).
  it('ShareModal offers no date for a public link, and says what ends one', () => {
    expect(SHARE_MODAL).toContain('Sharing.generatePublicLink(file, window.location.origin)')
    expect(SHARE_MODAL.indexOf('share-expiry')).toBeLessThan(SHARE_MODAL.indexOf('Public link (anyone'))
    expect(SHARE_MODAL).toMatch(/The link works until you re-encrypt the file/)
  })

  it('ShareModal says that a link shows the file name', () => {
    expect(SHARE_MODAL).toContain('Whoever has the link can see the file’s name')
  })

  // Without this, a file with a link reads as "not shared".
  it('Manage access says that links are not listed, and what ends them', () => {
    const src = readFileSync(join(__dirname, 'ManageSharesModal.tsx'), 'utf8')
    expect(src).toContain('Public links are not listed')
    expect(src).toContain('works until you re-encrypt it')
  })

  it('expiry presets include 7 days and 30 days', () => {
    expect(SHARE_MODAL, '7-day preset missing').toContain("'7 days'")
    expect(SHARE_MODAL, '30-day preset missing').toContain("'30 days'")
  })
})

describe('MoveModal optional title prop', () => {
  it('MoveModal accepts an optional title prop', () => {
    expect(MOVE_MODAL, 'title prop missing').toContain("title = 'Move to folder'")
  })

  it('MoveModal passes title to Modal component', () => {
    expect(MOVE_MODAL, 'title not forwarded to Modal').toContain('title={title}')
  })
})

describe('Mobile: long-press for context menu', () => {
  it('useLongPress hook is defined in FileBrowser.tsx', () => {
    expect(SOURCE, 'useLongPress not defined').toContain('function useLongPress(')
  })

  it('useLongPress fires after 500ms', () => {
    expect(SOURCE, '500ms threshold missing').toContain('500')
  })

  it('useLongPress returns pointer event handlers (not touch)', () => {
    const hookFn = SOURCE.slice(SOURCE.indexOf('function useLongPress('))
    const returnLine = hookFn.slice(hookFn.indexOf('return {'), hookFn.indexOf('return {') + 200)
    expect(returnLine, 'onPointerDown missing').toContain('onPointerDown')
    expect(returnLine, 'onPointerUp missing').toContain('onPointerUp')
    expect(returnLine, 'onPointerLeave missing').toContain('onPointerLeave')
    expect(returnLine, 'onPointerCancel missing').toContain('onPointerCancel')
  })

  it('FolderRow spreads long-press handlers', () => {
    const folderRow = SOURCE.slice(SOURCE.indexOf('function FolderRow('))
    expect(folderRow.slice(0, 1000), 'FolderRow missing ...lp spread').toContain('{...lp}')
  })

  it('FileRow spreads long-press handlers', () => {
    const fileRow = SOURCE.slice(SOURCE.indexOf('function FileRow('))
    expect(fileRow.slice(0, 1000), 'FileRow missing ...lp spread').toContain('{...lp}')
  })

  it('FolderCard spreads long-press handlers', () => {
    const folderCard = SOURCE.slice(SOURCE.indexOf('function FolderCard('))
    expect(folderCard.slice(0, 800), 'FolderCard missing ...lp spread').toContain('{...lp}')
  })

  it('FileCard spreads long-press handlers', () => {
    const fileCard = SOURCE.slice(SOURCE.indexOf('function FileCard('))
    expect(fileCard.slice(0, 800), 'FileCard missing ...lp spread').toContain('{...lp}')
  })
})

describe('Shared ContextMenu from @cloistr/ui', () => {
  it('imports ContextMenu and useContextMenu from @cloistr/ui', () => {
    expect(SOURCE, 'ContextMenu import missing').toContain("ContextMenu, useContextMenu")
    expect(SOURCE, '@cloistr/ui import missing').toContain("from '@cloistr/ui/components'")
  })

  it('uses useContextMenu hook', () => {
    expect(SOURCE, 'useContextMenu() call missing').toContain('useContextMenu()')
  })

  it('menu items have key fields', () => {
    // fileMenuItems must use the ContextMenuEntry type which requires key
    expect(SOURCE, 'ContextMenuEntry not used').toContain('ContextMenuEntry[]')
    // Spot-check a few keys
    expect(SOURCE, "key: 'info' missing").toContain("key: 'info'")
    expect(SOURCE, "key: 'delete' missing").toContain("key: 'delete'")
  })

  it('does not define a local ContextMenu function', () => {
    // The local ContextMenu function should be gone, replaced by the shared one.
    // Only the import and JSX usage of ContextMenu should remain.
    expect(SOURCE, 'local ContextMenu function still present').not.toContain(
      'function ContextMenu(',
    )
  })
})

describe('Editing refreshes the file list (STASH-10: same-session download returned the old text)', () => {
  const EDITOR = readFileSync(join(__dirname, 'EditorModal.tsx'), 'utf8')

  it('EditorModal reports every successful save through onSaved', () => {
    expect(EDITOR).toMatch(/onSaved\?: \(\) => void/)
    // One save path for both buttons; it reports only after the save resolved.
    expect(EDITOR.match(/onSaved\?\.\(\)/g)).toHaveLength(1)
    expect(EDITOR.indexOf('onSaved?.()')).toBeGreaterThan(EDITOR.indexOf('await Collaboration.saveDocument(session)'))
    expect(EDITOR.match(/void save\(\)/g)?.length, 'Save and Save & Close must both use it').toBe(2)
  })

  it('FileBrowser reloads the files after a save, so the row points at the new blob', () => {
    const editor = SOURCE.slice(SOURCE.indexOf('<EditorModal'), SOURCE.indexOf('/>', SOURCE.indexOf('<EditorModal')))
    expect(editor).toContain('onSaved={() => void loadFiles()}')
  })
})


describe('Shared view (STASH-19: Accept did nothing, shared files could not be downloaded)', () => {
  const sharedView = SOURCE.slice(SOURCE.indexOf("if (view === 'shared')"), SOURCE.indexOf('const empty ='))

  it('offers Download on a file share, through Sharing.downloadSharedFile', () => {
    expect(sharedView).toMatch(/>\s*Download\s*</)
    expect(SOURCE).toContain('Sharing.downloadSharedFile(')
  })

  it('shows an accepted share as Accepted instead of its Accept button', () => {
    expect(sharedView).toContain('share.accepted')
    expect(sharedView).toMatch(/Accepted/)
  })

  it('never gives a received file the sender\'s MIME type (a text/html blob would run as this app)', () => {
    const fn = SOURCE.slice(SOURCE.indexOf('const onDownloadShare'), SOURCE.indexOf('// --- ', SOURCE.indexOf('const onDownloadShare')))
    expect(fn).toContain('saveAsDownload(data, name)')
    expect(fn).not.toMatch(/type: mimeType/)
    const save = SAVE.slice(SAVE.indexOf('export function saveAsDownload'), SAVE.indexOf('interface Level'))
    expect(save).toContain("type: 'application/octet-stream'")
    expect(save).not.toMatch(/mimeType/)
  })

  it('confirms or reports the result of Accept to the user', () => {
    expect(SOURCE).toMatch(/success\(`Accepted /)
    expect(PROVIDER).toMatch(/acceptShare: \(share: DecryptedIncomingShare\) => Promise<boolean>/)
  })
})
