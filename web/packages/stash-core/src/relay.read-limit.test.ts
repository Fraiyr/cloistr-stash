// The relay refuses reads from an address that asks too often. Stop sharing,
// on two devices at once, ended on it (staging, 2027-01-01).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Relay } from './relay'

const LIMITED = 'rate-limited: there is a bug in the client, no one should be making so many requests'
let answers: (string | null)[]
let asked: number

beforeEach(() => {
  vi.useFakeTimers()
  asked = 0
  vi.stubGlobal('WebSocket', { OPEN: 1 })
  Relay.connected = true
  Relay.socket = { readyState: 1 } as never
  vi.spyOn(Relay, 'send').mockImplementation((msg: unknown) => {
    const [type, id] = msg as [string, string]
    if (type !== 'REQ') return
    asked++
    const refused = answers.length > 1 ? answers.shift() : answers[0]
    queueMicrotask(() => Relay.handleMessage(JSON.stringify(refused ? ['CLOSED', id, refused] : ['EOSE', id])))
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  Relay.connected = false
  Relay.socket = null as never
})
const read = async () => {
  const said = Relay.query([{ kinds: [1] }]).then((e) => e.length, (e: Error) => e.message)
  await vi.advanceTimersByTimeAsync(40_000)
  return said
}

it('asks again after a while', async () => {
  answers = [LIMITED, LIMITED, null]
  expect(await read()).toBe(0)
  expect(asked).toBe(3)
})
it('gives up in the end, with what the relay said', async () => {
  answers = [LIMITED]
  expect(await read()).toContain('rate-limited')
  expect(asked).toBe(5)
})
it('any other refusal is told at once', async () => {
  answers = ['restricted: not for you']
  expect(await read()).toContain('restricted')
  expect(asked).toBe(1)
})
