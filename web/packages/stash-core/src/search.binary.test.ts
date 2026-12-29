// Measured live 2026-12-29: a 12 MB binary upload was stored in 6 seconds and
// then sat at "Publishing" for 130 more while its random bytes were indexed as
// words, one IndexedDB transaction each.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import 'fake-indexeddb/auto'
import { Search } from './search'
import { Crypto } from './crypto'

const enc = (s: string) => new TextEncoder().encode(s)

beforeEach(async () => {
  await Crypto.init()
  ;(Search as unknown as { indexKey: Uint8Array | null }).indexKey = Crypto.generateKey()
  await Search.clearIndex()
})

/** Bytes 1-255 only: a binary file is not always given away by a NUL. */
function binary(size: number): Uint8Array {
  let x = 42
  return Uint8Array.from({ length: size }, () => {
    x = (x * 1103515245 + 12345) & 0x7fffffff
    return 1 + ((x >> 8) % 255)
  })
}

describe('indexing a binary file', () => {
  it.each([
    ['with no NUL byte', binary(20_000)],
    ['with NUL bytes', new Uint8Array([...enc('PK word '), 0, 0, ...enc('hiddenword')])],
  ])('uses its name only (%s)', async (_label, bytes) => {
    await Search.indexFile({ file_id: 'b1', name: 'holiday.zip', mime_type: 'application/zip' }, bytes)
    expect((await Search.search('holiday')).map((h) => h.fileId)).toEqual(['b1'])
    expect((await Search.getStats()).termCount).toBeLessThan(6)
  })

  it('still indexes text whatever its declared type, accented and Latin-1 included', async () => {
    await Search.indexFile({ file_id: 't1', name: 'a.md', mime_type: 'application/octet-stream' }, enc('le déjeuner pelicanword'))
    const latin1 = Uint8Array.from([...'un caf\u00e9 heronword et un the'].map((c) => c.charCodeAt(0)))
    await Search.indexFile({ file_id: 't2', name: 'b.txt' }, latin1)
    expect((await Search.search('pelicanword')).map((h) => h.fileId)).toEqual(['t1'])
    expect((await Search.search('heronword')).map((h) => h.fileId)).toEqual(['t2'])
  })
})

describe('indexing a text file', () => {
  it('writes many words per transaction and finds every one, shared words included', async () => {
    const words = Array.from({ length: 1200 }, (_, i) => `word${i}x`)
    await Search.indexFile({ file_id: 'first', name: 'first.txt' }, 'word7x')
    const tx = vi.spyOn(Search.db!, 'transaction')
    await Search.indexFile({ file_id: 'many', name: 'many.txt' }, enc(words.join(' ')))
    expect(tx.mock.calls.length).toBeLessThan(10)
    tx.mockRestore()
    for (const w of ['word0x', 'word599x', 'word1199x']) expect((await Search.search(w)).map((h) => h.fileId)).toEqual(['many'])
    expect((await Search.search('word7x')).map((h) => h.fileId).sort()).toEqual(['first', 'many'])
  })
})
