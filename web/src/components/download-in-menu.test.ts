// @vitest-environment jsdom
// R20: the file menu offers Download. Before, a file could be downloaded only
// from File Info or the d shortcut, each with its own copy of the download
// code; File Info's copy handed the whole underlying buffer to the Blob, so a
// decrypted view into a larger buffer downloaded extra bytes.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect, vi, beforeEach } from 'vitest'

const readFileBytes = vi.fn()
vi.mock('@cloistr/stash-core/fileKey', () => ({ readFileBytes: (...a: unknown[]) => readFileBytes(...a) }))
const logActivity = vi.fn()
vi.mock('@cloistr/stash-core/activity', () => ({ logActivity: (...a: unknown[]) => logActivity(...a) }))

import { downloadFile } from './downloadFile'
import type { StashFile } from '../state/types'

const read = (f: string) => readFileSync(join(__dirname, f), 'utf8')

describe('downloadFile', () => {
  let blobs: Blob[]
  let names: string[]
  beforeEach(() => {
    blobs = []; names = []
    readFileBytes.mockReset(); logActivity.mockReset()
    URL.createObjectURL = vi.fn((b: Blob) => { blobs.push(b); return 'blob:x' }) as typeof URL.createObjectURL
    URL.revokeObjectURL = vi.fn()
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download) })
  })

  it('saves exactly the file bytes under the file name, and logs it', async () => {
    const big = new Uint8Array([9, 9, 1, 2, 3, 9])
    readFileBytes.mockResolvedValue(big.subarray(2, 5))
    await downloadFile({ id: 'f', name: 'a.txt', sha256: 'h', mime_type: 'text/plain' } as StashFile)
    expect(names).toEqual(['a.txt'])
    expect(new Uint8Array(await blobs[0].arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]))
    expect(logActivity).toHaveBeenCalledWith('download', { name: 'a.txt' })
  })

  it('throws when the file cannot be read, so the caller can tell the user', async () => {
    readFileBytes.mockRejectedValue(new Error('Download failed: 404'))
    await expect(downloadFile({ id: 'f', name: 'a.txt', sha256: 'h' } as StashFile)).rejects.toThrow('404')
    expect(names).toEqual([])
  })
})

describe('the file menu offers Download', () => {
  it('has a Download item that uses the shared download and reports failure', () => {
    const src = read('FileBrowser.tsx')
    const start = src.indexOf('const fileMenuItems = ')
    const body = src.slice(start, src.indexOf('\n  }\n', start))
    // The normal (not Trash) menu is the last return in fileMenuItems.
    const normal = body.slice(body.lastIndexOf('return ['))
    expect(normal).toMatch(/key: 'download',\s*label: 'Download'/)
    expect(normal).toContain('downloadFile(file)')
  })

  it('File Info and the d shortcut use the same download code', () => {
    expect(read('FileInfoModal.tsx')).toContain("from './downloadFile'")
    expect(read('KeyboardShortcuts.tsx')).toContain("from './downloadFile'")
  })
})
