// "Encrypt old files" ends a file's public address, so it names the files whose
// address is in use.
import { beforeEach, expect, it, vi } from 'vitest'
const h = vi.hoisted(() => ({ me: 'me', events: [] as object[], down: false }))
vi.mock('./relay', () => ({ Relay: { query: async () => { if (h.down) throw new Error('timeout'); return h.events } } }))
vi.mock('./authBridge', () => ({ authPort: { get pubkey() { return h.me } } }))
import { notePublished, publicUse } from './publicUse'

const [A, B, C] = ['a', 'b', 'c'].map((x) => x.repeat(64))
const ev = (kind: number, content: string, tags: string[][] = []) => ({ id: content + kind, kind, pubkey: 'me', created_at: 1, sig: '', content, tags })
beforeEach(() => {
  const disk = new Map<string, string>()
  vi.stubGlobal('localStorage', { getItem: (k: string) => disk.get(k) ?? null, setItem: (k: string, v: string) => void disk.set(k, v) })
  Object.assign(h, { me: 'me', events: [], down: false })
})
it('finds the profile picture, and an address in a tag', async () => {
  h.events = [ev(0, JSON.stringify({ picture: `https://files.example/${A}` })), ev(20, 'look', [['imeta', `url https://files.example/${B}.jpg`]])]
  expect(await publicUse([A, B, C])).toEqual({ used: new Set([A, B]), complete: true })
})
it('any kind of event counts, except the record Stash keeps of the file', async () => {
  h.events = [ev(30030, '', [['emoji', 'cat', `https://files.example/${A}.png`]]), ev(1111, `see https://files.example/${B}`), ev(30078, '{}', [['d', 'f'], ['x', C]])]
  expect((await publicUse([A, B, C])).used).toEqual(new Set([A, B]))
})
it('knows what was published here, per account, until it is unpublished', async () => {
  notePublished(C, true)
  expect((await publicUse([C])).used).toEqual(new Set([C]))
  h.me = 'you'
  expect((await publicUse([C])).used).toEqual(new Set())
  h.me = 'me'
  notePublished(C, false)
  expect((await publicUse([C])).used).toEqual(new Set())
})
it('says when the posts could not be read', async () => {
  h.down = true
  notePublished(A, true)
  expect(await publicUse([A, B])).toEqual({ used: new Set([A]), complete: false })
})
