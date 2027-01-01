import { describe, expect, it } from 'vitest'
import type { DriveSnapshot } from '@cloistr/stash-core/drive'
import { fileLink, findLinked, linkedSha } from './fileLink'
import { recentFiles } from './driveSource'

const sha = (c: string) => c.repeat(64)
const drive = (files: object[]) => ({ files, folders: [], unreadable: [], shape: 'legacy' }) as unknown as DriveSnapshot

describe('an address that opens one file', () => {
  it('keeps the hash in the fragment, which no server sees', () => {
    const url = new URL(fileLink('https://stash.cloistr.xyz', sha('a')))
    expect([url.pathname, url.search]).toEqual(['/', ''])
    expect(linkedSha(url.hash)).toBe(sha('a'))
  })
  it('takes nothing but a whole hash', () => {
    for (const h of ['', '#', '#file=', `#file=${'a'.repeat(63)}`, `#file=${sha('A')}`, `#file=${sha('a')}&x=1`, '#file=<script>']) expect(linkedSha(h)).toBeNull()
  })
  it('finds the file by its data now, else by an earlier version, never in Trash', () => {
    const d = drive([
      { name: 'older', sha256: sha('b'), versions: [{ sha256: sha('a') }] },
      { name: 'now', sha256: sha('a') },
      { name: 'binned', sha256: sha('c'), deleted_at: 1 },
    ])
    expect(findLinked(d, sha('a'))?.name).toBe('now')
    expect(findLinked(drive([d.files[0]]), sha('a'))?.name).toBe('older')
    expect(findLinked(d, sha('c'))).toBeUndefined()
  })
})

describe('recentFiles', () => {
  it('the newest first, from every folder, without Trash, no more than asked', () => {
    const d = drive([
      { name: 'old', created_at: 1 },
      { name: 'deep', created_at: 9, folder_id: 'x' },
      { name: 'binned', created_at: 10, deleted_at: 1 },
      { name: 'mid', created_at: 5 },
    ])
    expect(recentFiles(d, 2).map((f) => f.name)).toEqual(['deep', 'mid'])
  })
})
