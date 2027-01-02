// The relay closes its connections when it is updated (code 1001). Stash opened
// the next one only when something was asked, and what was out at that moment
// waited for its timeout (seen on production 2027-01-01: 15 s on opening Trash).
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Relay } from './relay'

class FakeSocket {
  static OPEN = 1
  static made: FakeSocket[] = []
  readyState = 0
  sent: unknown[][] = []
  onopen: (() => void) | null = null
  onerror: ((e: unknown) => void) | null = null
  onclose: ((e?: unknown) => void) | null = null
  onmessage: ((m: { data: string }) => void) | null = null
  constructor() {
    FakeSocket.made.push(this)
  }
  send(raw: string) {
    this.sent.push(JSON.parse(raw))
  }
  close() {
    this.readyState = 3
    this.onclose?.()
  }
  open() {
    this.readyState = 1
    this.onopen?.()
  }
  fail() {
    this.readyState = 3
    this.onerror?.(new Error('refused'))
    this.onclose?.()
  }
}
const made = FakeSocket.made
const event = { id: 'e'.repeat(64), pubkey: 'p', kind: 1, created_at: 1, tags: [], content: '', sig: 's' }

beforeEach(async () => {
  vi.useFakeTimers()
  let n = 0 // next to nothing, but never the same: request ids are made from it too
  vi.spyOn(Math, 'random').mockImplementation(() => ++n * 1e-9)
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  made.length = 0
  vi.stubGlobal('WebSocket', FakeSocket)
  Relay.disconnect()
  Relay.defaultUrl = 'wss://relay.test.invalid'
  const first = Relay.connect()
  made[0].open()
  await first
})
afterEach(() => {
  Relay.disconnect()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('when the relay closes the connection', () => {
  it('another is opened by itself, after 1, 2 and 5 s, then only at the next use', async () => {
    made[0].close()
    for (const [wait, n] of [[1000, 2], [2000, 3], [5000, 4]]) {
      await vi.advanceTimersByTimeAsync(wait - 1)
      expect(made.length).toBe(n - 1)
      await vi.advanceTimersByTimeAsync(1)
      expect(made.length).toBe(n)
      made[n - 1].fail()
      await vi.advanceTimersByTimeAsync(0)
    }
    await vi.advanceTimersByTimeAsync(60_000)
    expect(made.length).toBe(4)
    const use = Relay.connect()
    made[4].open()
    await expect(use).resolves.toBe(true)
  })

  it('what was out is asked again on the new one, and answered from it', async () => {
    const read = Relay.query([{ kinds: [30078] }])
    const save = Relay.publish(event)
    await vi.advanceTimersByTimeAsync(0)
    const subId = made[0].sent[0][1]
    made[0].onmessage!({ data: JSON.stringify(['EVENT', subId, { id: 'half' }]) })
    made[0].close()
    await vi.advanceTimersByTimeAsync(1000)
    made[1].open()
    expect(made[1].sent).toEqual([['REQ', subId, { kinds: [30078] }], ['EVENT', event]])
    made[1].onmessage!({ data: JSON.stringify(['EVENT', subId, { id: 'whole' }]) })
    made[1].onmessage!({ data: JSON.stringify(['EOSE', subId]) })
    made[1].onmessage!({ data: JSON.stringify(['OK', event.id, true, '']) })
    await expect(read).resolves.toEqual([{ id: 'whole' }])
    await expect(save).resolves.toMatchObject({ success: true })
  })

  it('a use in the meantime opens it at once, asks its own question once, and the old ones again', async () => {
    const before = Relay.query([{ kinds: [1] }])
    await vi.advanceTimersByTimeAsync(0)
    made[0].close()
    const now = Relay.query([{ kinds: [2] }])
    made[1].open()
    await vi.advanceTimersByTimeAsync(0)
    expect(made[1].sent.map((m) => m[2])).toEqual([{ kinds: [1] }, { kinds: [2] }])
    for (const m of [...made[1].sent]) made[1].onmessage!({ data: JSON.stringify(['EOSE', m[1]]) })
    await expect(Promise.all([before, now])).resolves.toEqual([[], []])
    await vi.advanceTimersByTimeAsync(10_000)
    expect(made.length).toBe(2)
  })

  it('not all tabs at the same moment: up to 3 s later, by chance', async () => {
    vi.mocked(Math.random).mockReturnValue(0.9)
    made[0].close()
    await vi.advanceTimersByTimeAsync(3699)
    expect(made.length).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(made.length).toBe(2)
  })

  it('not after we closed it ourselves (sign-out, another account)', async () => {
    Relay.disconnect()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(made.length).toBe(1)
  })
})
