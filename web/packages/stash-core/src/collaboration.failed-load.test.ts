// Found 2026-12-29 (card #614): when a file's contents could not be loaded, for
// any reason, the editor opened an empty document marked Ready, and Save then
// made the empty text the file's current version. A failed load must fail.
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('./authBridge', () => ({ authPort: { isConnected: true, pubkey: 'a'.repeat(64) }, getSigner: () => ({}) }))
vi.mock('./fileKey', async (orig) => ({ ...((await orig()) as object), fileKeyFor: async () => new Uint8Array(32).fill(3) }))

import { Collaboration } from './collaboration'
import { Crypto } from './crypto'

const file = { file_id: 'f-1', name: 'notes.txt', sha256: 'b'.repeat(64) }

afterEach(() => Collaboration.sessions.clear())

describe('opening a file whose contents cannot be loaded', () => {
  it('fails, keeps no session, and saves nothing', async () => {
    await Crypto.init()
    const createVersion = vi.fn()
    const autoSaveVersion = vi.fn()
    Collaboration.configure({
      downloadFileData: async () => { throw new Error('Download failed: 503') },
      createVersion,
      autoSaveVersion,
    } as never)
    await expect(Collaboration.startSession(file as never)).rejects.toThrow('503')
    expect(Collaboration.sessions.size).toBe(0)
    expect(createVersion).not.toHaveBeenCalled()
    expect(autoSaveVersion).not.toHaveBeenCalled()
  })

  it('a second try after a failure loads the contents', async () => {
    await Crypto.init()
    let up = false
    Collaboration.configure({
      downloadFileData: async () => { if (!up) throw new Error('Download failed: 503'); return new TextEncoder().encode('kept text') },
    } as never)
    await Collaboration.startSession(file as never).catch(() => {})
    up = true
    const s = await Collaboration.startSession(file as never)
    expect(s.yDoc.getText('content').toString()).toBe('kept text')
  })
})
