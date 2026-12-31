// "Encrypt old files" names the shares that stop working, before it starts.
import { describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ events: [] as unknown[] }))
vi.mock('./relay', () => ({ Relay: { query: async () => h.events, subscribe: async () => [] } }))
vi.mock('./authBridge', () => ({ authPort: { isConnected: true, pubkey: 'me' }, getSigner: () => ({}) }))
import { Sharing } from './sharing'

const ev = (id: string, content: object | string, exp?: number) => ({
  id, kind: 30080, pubkey: 'me', created_at: 1, sig: '',
  tags: [['d', id], ['p', 'them'], ...(exp ? [['expiration', String(exp)]] : [])],
  content: typeof content === 'string' ? content : JSON.stringify(content),
})

describe('Sharing.outgoingShareCounts', () => {
  it('counts shares by file in one read, and says how many it could not open', async () => {
    vi.spyOn(Sharing, 'decryptFromSender').mockImplementation(async (_p, c) => {
      if (c === 'locked') throw new Error('no')
      return c
    })
    h.events = [ev('1', { fileId: 'a' }), ev('2', { fileId: 'a' }), ev('3', { fileId: 'b' }), ev('4', { folderId: 'f' }), ev('5', 'locked'), ev('6', { fileId: 'b' }, 1000)]
    const r = await Sharing.outgoingShareCounts()
    expect([...r.counts]).toEqual([['a', 2], ['b', 1]])
    expect(r.unread).toBe(1)
  })
})
