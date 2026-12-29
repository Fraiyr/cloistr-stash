// Search.syncIndex: files this browser did not upload become searchable.
// Before it, the index was filled only by uploads made in this browser, so a
// file from another device (or the CLI) was never found by its contents.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import 'fake-indexeddb/auto'
import { Search, SYNC_MAX_CONTENT_BYTES } from './search'
import { Crypto } from './crypto'

const enc = (s: string) => new TextEncoder().encode(s)

beforeEach(async () => {
  await Crypto.init()
  ;(Search as unknown as { indexKey: Uint8Array | null }).indexKey = Crypto.generateKey()
  await Search.clearIndex()
})

const textFile = (id: string, name: string, size = 20) => ({
  file_id: id, sha256: `${id}-sha`, name, mime_type: 'text/plain', size,
})

describe('Search.syncIndex', () => {
  it('makes a file uploaded elsewhere findable by words inside it', async () => {
    const f = textFile('f1', 'notes.txt')
    expect(await Search.search('pelicanword')).toHaveLength(0)
    const n = await Search.syncIndex([f], { getContent: async () => enc('the pelicanword is here') })
    expect(n).toBe(1)
    const hits = await Search.search('pelicanword')
    expect(hits.map((h) => h.fileId)).toEqual(['f1'])
  })

  it('does not download a file that is already indexed and unchanged', async () => {
    const f = textFile('f2', 'same.txt')
    await Search.indexFile(f, 'already here')
    const getContent = vi.fn(async () => enc('x'))
    expect(await Search.syncIndex([f], { getContent })).toBe(0)
    expect(getContent).not.toHaveBeenCalled()
  })

  it('re-indexes a renamed file, so the new name is found and the old one is not', async () => {
    await Search.indexFile(textFile('f3', 'oldname.txt'), 'body')
    await Search.syncIndex([textFile('f3', 'newname.txt')], { getContent: async () => enc('body') })
    expect((await Search.search('newname')).map((h) => h.fileId)).toEqual(['f3'])
    expect(await Search.search('oldname')).toHaveLength(0)
  })

  it('indexes a large or non-text file by name only, without downloading it', async () => {
    const getContent = vi.fn(async () => enc('x'))
    await Search.syncIndex(
      [
        textFile('big', 'huge.txt', SYNC_MAX_CONTENT_BYTES + 1),
        { file_id: 'img', sha256: 'img-sha', name: 'photo.png', mime_type: 'image/png', size: 10 },
      ],
      { getContent },
    )
    expect(getContent).not.toHaveBeenCalled()
    expect((await Search.search('huge')).map((h) => h.fileId)).toEqual(['big'])
    expect((await Search.search('photo')).map((h) => h.fileId)).toEqual(['img'])
  })

  it('stops as soon as the account is no longer current', async () => {
    let current = true
    const getContent = vi.fn(async () => { current = false; return enc('secretword') })
    const n = await Search.syncIndex([textFile('a', 'a.txt'), textFile('b', 'b.txt')], {
      getContent,
      isCurrent: () => current,
    })
    expect(n).toBe(0)
    expect(getContent).toHaveBeenCalledTimes(1)
    expect(await Search.search('secretword')).toHaveLength(0)
  })

  it('keeps going past a file that cannot be read', async () => {
    const n = await Search.syncIndex([textFile('bad', 'bad.txt'), textFile('ok', 'ok.txt')], {
      getContent: async (f) => { if (f.file_id === 'bad') throw new Error('blob gone'); return enc('fineword') },
    })
    expect(n).toBe(2)
    expect((await Search.search('fineword')).map((h) => h.fileId)).toEqual(['ok'])
  })
})

describe('Search.search with allTerms', () => {
  it('lists only files that contain every word of the query', async () => {
    await Search.indexFile(textFile('both', 'alpha.txt'), 'alpha bravo')
    await Search.indexFile(textFile('one', 'other.txt'), 'alpha only')
    expect((await Search.search('alpha bravo', { allTerms: true })).map((h) => h.fileId)).toEqual(['both'])
    expect((await Search.search('alpha bravo')).map((h) => h.fileId).sort()).toEqual(['both', 'one'])
  })
})
