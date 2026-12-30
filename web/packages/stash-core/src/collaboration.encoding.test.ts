// Review 2026-12-29 (cloistr-pr): the editor decoded every file as UTF-8, so
// opening and saving a file in another encoding replaced its accented letters
// for good. A text box also turns CRLF into LF, and decoding drops a BOM.
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./authBridge', () => ({ authPort: { isConnected: true, pubkey: 'a'.repeat(64) }, getSigner: () => ({}) }))
vi.mock('./fileKey', async (orig) => ({ ...((await orig()) as object), fileKeyFor: async () => new Uint8Array(32).fill(3) }))

import { Collaboration } from './collaboration'
import { Crypto } from './crypto'

const file = { file_id: 'f-1', name: 'notes.txt', sha256: 'b'.repeat(64) }
const bytes = (s: string) => Uint8Array.from([...s].map((c) => c.charCodeAt(0)))
const utf8 = (s: string) => new TextEncoder().encode(s)

afterEach(() => Collaboration.sessions.clear())

async function open(data: Uint8Array) {
  await Crypto.init()
  const saved: Uint8Array[] = []
  const keep = async (_f: unknown, d: Uint8Array) => { saved.push(d) }
  Collaboration.configure({ downloadFileData: async () => data, createVersion: async (...a: Parameters<typeof keep>) => (await keep(...a), { sha256: 's' }), autoSaveVersion: keep } as never)
  const session = await Collaboration.startSession(file as never)
  return { session, saved, text: session.yDoc.getText('content') }
}

describe('a file the editor cannot save safely', () => {
  it.each([
    ['Windows-1252 / Latin-1', bytes('caf\u00e9 na\u00efve')],
    ['UTF-16 with a BOM', bytes('\u00ff\u00feh\u0000i\u0000')],
    ['UTF-16 without a BOM', bytes('h\u0000i\u0000')],
  ])('%s is refused, with no session left', async (_l, data) => {
    await expect(open(data)).rejects.toMatchObject({ name: 'UnsafeEncodingError', message: 'This file uses a text encoding the editor cannot save safely.' })
    expect(Collaboration.sessions.size).toBe(0)
  })
})

describe('what a save keeps', () => {
  it.each([
    ['a BOM', '\ufeffcaf\u00e9\n'],
    ['Windows line endings', 'one\r\ntwo\r\n'],
    ['a BOM and Windows line endings', '\ufeffone\r\ntwo'],
    ['plain UTF-8', 'caf\u00e9\nna\u00efve \u{1f600}'],
    ['mixed line endings', 'one\r\ntwo\nthree\r\n'],
    ['an empty file', ''],
  ])('%s: saved without an edit, the bytes are the same', async (_l, text) => {
    const { session, saved } = await open(utf8(text))
    await Collaboration.saveDocument(session)
    await Collaboration.autoSave(session)
    expect(saved.map((d) => [...d])).toEqual([[...utf8(text)], [...utf8(text)]])
  })

  it('after an edit made in a text box (LF only), Windows line endings and the BOM are still there', async () => {
    const { session, saved, text } = await open(utf8('\ufeffone\r\ntwo\r\n'))
    expect(text.toString()).toBe('one\ntwo\n') // what the text box holds
    text.delete(0, text.length)
    text.insert(0, 'one\ntwo\nthree\n')
    await Collaboration.saveDocument(session)
    expect(new TextDecoder('utf-8', { ignoreBOM: true }).decode(saved[0])).toBe('\ufeffone\r\ntwo\r\nthree\r\n')
  })
})
