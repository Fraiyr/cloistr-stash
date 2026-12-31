// Spec R49: "no longer stored" is said only after the file server answered 404
// or 410 twice, some seconds apart. Anything else says to try again.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
vi.mock('./relay', () => ({ Relay: {} }))
vi.mock('./authBridge', () => ({ authPort: {}, getSigner: () => ({}) }))
import { ContentsGoneError, ContentsUnavailableError, readFileBytes } from './fileKey'

let answers: Array<number | 'down'>
let at: number[]
beforeEach(() => {
  vi.useFakeTimers()
  at = []
  vi.stubGlobal('fetch', async () => {
    at.push(Date.now())
    const a = answers.length > 1 ? answers.shift()! : answers[0]
    if (a === 'down') throw new TypeError('Failed to fetch')
    return new Response(a === 200 ? 'text' : 'no', { status: a })
  })
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })
const read = async () => {
  const p = readFileBytes({ sha256: 'a' }).catch((e: unknown) => e)
  await vi.runAllTimersAsync()
  return p
}

describe('readFileBytes when the contents do not come', () => {
  it.each([[[404]], [[410]], [[404, 410]]])('%s twice: gone', async (a) => {
    answers = [...a]
    expect(await read()).toBeInstanceOf(ContentsGoneError)
    expect(at).toHaveLength(2)
    expect(at[1] - at[0]).toBeGreaterThanOrEqual(3000)
  })
  it('there the second time: just the contents', async () => {
    answers = [404, 200]
    expect(new TextDecoder().decode((await read()) as Uint8Array)).toBe('text')
  })
  it.each([[[503]], [[502]], [[401]], [['down' as const]], [[404, 503]], [[404, 'down' as const]]])('%s: try again, never "gone"', async (a) => {
    answers = [...a]
    const e = await read()
    expect(e).toBeInstanceOf(ContentsUnavailableError)
    expect((e as Error).message).toContain('Try again')
  })
})
