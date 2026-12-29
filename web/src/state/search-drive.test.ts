// Search by name reads the drive, not the search index: a file this browser
// never indexed (uploaded on another device) or one renamed since, must still
// be found by its current name.
import { describe, it, expect, vi } from 'vitest'

vi.mock('@cloistr/stash-core/driveIndex', () => ({
  defaultDriveIndexStore: () => ({}), driveIndexGeneration: () => 0, loadOwnDriveIndexed: vi.fn(),
}))
vi.mock('@cloistr/stash-core/sealedDrive', () => ({ rememberDrive: vi.fn() }))

import { searchDrive } from './driveSource'
import type { DriveSnapshot } from '@cloistr/stash-core/drive'
import type { StashFile } from './types'

const file = (id: string, name: string, extra: Partial<StashFile> = {}): StashFile =>
  ({ id, name, sha256: `${id}sha`, size: 1, ...extra }) as StashFile
const drive = (files: StashFile[]): DriveSnapshot =>
  ({ files, folders: [], fileKeys: new Map(), folderKeys: new Map(), unreadable: [] }) as unknown as DriveSnapshot

describe('searchDrive', () => {
  const d = drive([
    file('a', 'Quarterly Report.pdf'),
    file('b', 'holiday-photo.png'),
    file('c', 'old report.txt', { deleted_at: 5 }),
    file('d', 'notes.txt'),
  ])

  it('finds a file by its name with no index hits at all', () => {
    expect(searchDrive(d, 'report', []).map((f) => f.id)).toEqual(['a'])
  })

  it('ignores case and needs every word', () => {
    expect(searchDrive(d, 'QUARTERLY rep', []).map((f) => f.id)).toEqual(['a'])
    expect(searchDrive(d, 'quarterly photo', []).map((f) => f.id)).toEqual([])
  })

  it('never lists a file in Trash', () => {
    expect(searchDrive(d, 'old', [{ fileId: 'c' }]).map((f) => f.id)).toEqual([])
  })

  it('adds content hits after name matches, without listing a file twice', () => {
    expect(searchDrive(d, 'report', [{ fileId: 'd' }, { fileId: 'a' }]).map((f) => f.id)).toEqual(['a', 'd'])
  })

  it('returns nothing for a blank query', () => {
    expect(searchDrive(d, '   ', [{ fileId: 'a' }])).toEqual([])
  })
})
