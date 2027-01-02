// The relay takes 5 events a second from somebody it does not know and refuses
// the rest. Stop sharing died on it in a browser (staging, 2027-01-01).
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const publish = vi.hoisted(() => vi.fn())
vi.mock('./relay', () => ({ Relay: { publish, configure: () => {}, disconnect: () => {} } }))
import { authPort, updateAuth } from './authBridge'
import { Keys } from './keys'

const ME = 'a'.repeat(64)
const ev = { id: '1', kind: 1, pubkey: ME, created_at: 1, tags: [], content: '', sig: '' }
const limited = () => new Error('rate-limited: trust level unknown allows 5 events/sec')
const signIn = (pubkey: string) => updateAuth({ getPublicKey: async () => pubkey } as never, { isConnected: true, pubkey })

beforeEach(async () => {
  // Signing in opens the key store, which needs a browser.
  vi.spyOn(Keys, 'init').mockImplementation(async () => {})
  vi.useFakeTimers()
  publish.mockReset()
  await signIn(ME)
})
afterEach(() => vi.useRealTimers())
const settle = async (p: Promise<void>) => {
  const said = p.then(() => 'sent', (e: Error) => e.message)
  await vi.advanceTimersByTimeAsync(15_000)
  return said
}

it('is sent again after a moment, the same event', async () => {
  publish.mockRejectedValueOnce(limited()).mockRejectedValueOnce(limited()).mockResolvedValueOnce({ success: true })
  expect(await settle(authPort.publishEvent(ev))).toBe('sent')
  expect(publish.mock.calls.map((c) => c[0])).toEqual([ev, ev, ev])
})
it('gives up within ten seconds, with what the relay said', async () => {
  publish.mockImplementation(async () => Promise.reject(limited()))
  expect(await settle(authPort.publishEvent(ev))).toMatch(/^rate-limited/)
  expect(publish).toHaveBeenCalledTimes(5)
})
it('any other refusal is told at once', async () => {
  publish.mockRejectedValue(new Error('blocked: no'))
  expect(await settle(authPort.publishEvent(ev))).toBe('blocked: no')
  expect(publish).toHaveBeenCalledTimes(1)
})
it('not once another account is signed in', async () => {
  publish.mockRejectedValue(limited())
  const sent = authPort.publishEvent(ev)
  await vi.advanceTimersByTimeAsync(0)
  await signIn('b'.repeat(64))
  expect(await settle(sent)).toMatch(/^rate-limited/)
  expect(publish).toHaveBeenCalledTimes(1)
})
