// @vitest-environment jsdom
// The file server stores two uploads at a time per pod and answers the next
// one 503 with Retry-After; the edge answers 503 as well. That is "later", not
// a failure, so an upload waits and tries again. Sending the same bytes twice
// is harmless: they are stored under their own hash.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { API, ApiError } from './api'

type Answer = { status: number; body?: string; retryAfter?: string }
let answers: Answer[]
let sentAt: number[]
const next = () => {
  sentAt.push(Date.now())
  return answers.length > 1 ? answers.shift()! : answers[0]
}

beforeEach(() => {
  vi.useFakeTimers()
  sentAt = []
  vi.stubGlobal('fetch', async () => {
    const a = next()
    return new Response(a.body ?? '', { status: a.status, headers: a.retryAfter ? { 'Retry-After': a.retryAfter } : {} })
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const ok = { status: 200, body: '{"sha256":"h"}' }
async function run(opts?: { onProgress?: (f: number) => void; renewAuth?: () => Promise<string> }) {
  const start = Date.now()
  const done = API.uploadFile(new Blob(['abc']), 'Nostr x', 'e2e', opts).then(
    (value) => ({ value }),
    (error: Error) => ({ error }),
  )
  await vi.runAllTimersAsync()
  return { ...((await done) as { value?: unknown; error?: Error }), waits: sentAt.map((t) => t - start) }
}

describe('API.uploadFile while the file server is busy', () => {
  it('waits as long as it is told to, then succeeds', async () => {
    answers = [{ status: 503, retryAfter: '3' }, ok]
    const r = await run()
    expect(r.value).toEqual({ sha256: 'h' })
    expect(r.waits).toHaveLength(2)
    expect(r.waits[1]).toBeGreaterThanOrEqual(3000)
    expect(r.waits[1]).toBeLessThan(5000)
  })

  it('without Retry-After it waits longer each time', async () => {
    answers = [{ status: 503 }, { status: 503 }, { status: 503 }, ok]
    const { value, waits } = await run()
    expect(value).toEqual({ sha256: 'h' })
    const gaps = waits.slice(1).map((t, i) => t - waits[i])
    expect(gaps[1]).toBeGreaterThan(gaps[0])
    expect(gaps[2]).toBeGreaterThan(gaps[1])
  })

  it('gives up in the end, says why, and never waits for an hour', async () => {
    answers = [{ status: 503, body: 'upstream connect error', retryAfter: '3600' }]
    const { error, waits } = await run()
    expect(error).toBeInstanceOf(ApiError)
    expect((error as ApiError).status).toBe(503)
    expect(error!.message).toBe('The file server is busy. Try again in a minute.')
    expect(waits).toHaveLength(5)
    expect(waits.at(-1)).toBeLessThan(150_000)
  })

  // The signature is good for 300 s; a large file can take longer than that to
  // send even once.
  it('signs again when the signature has run out, and only then', async () => {
    const seen: string[] = []
    let takes = 200_000
    vi.stubGlobal('fetch', async (_u: string, init: RequestInit) => {
      seen.push((init.headers as Record<string, string>)['X-Blossom-Auth'])
      await new Promise((r) => setTimeout(r, takes))
      return new Response(seen.length < 4 ? '' : ok.body, { status: seen.length < 4 ? 503 : 200 })
    })
    let n = 0
    const renewAuth = async () => `Nostr again${++n}`
    expect((await run({ renewAuth })).value).toEqual({ sha256: 'h' })
    expect(seen).toEqual(['Nostr x', 'Nostr x', 'Nostr again1', 'Nostr again1'])

    seen.length = 0
    n = 0
    takes = 10
    await run({ renewAuth })
    expect([...new Set(seen)]).toEqual(['Nostr x'])
  })

  it('stops when signing again is refused', async () => {
    let sent = 0
    vi.stubGlobal('fetch', async () => {
      sent++
      await new Promise((r) => setTimeout(r, 400_000))
      return new Response('', { status: 503 })
    })
    const { error } = await run({ renewAuth: () => Promise.reject(new Error('the account changed')) })
    expect([error!.message, sent]).toEqual(['the account changed', 1])
  })

  it('any other refusal is final at once', async () => {
    for (const status of [403, 413, 500, 502]) {
      sentAt = []
      answers = [{ status, body: 'no' }]
      const { error, waits } = await run()
      expect(error!.message).toBe('no')
      expect(waits).toHaveLength(1)
    }
  })

  it('an upload with progress (XMLHttpRequest) does the same', async () => {
    class FakeXHR {
      upload = { onprogress: null }
      onload: (() => void) | null = null
      status = 0
      responseText = ''
      retryAfter: string | null = null
      open() {}
      setRequestHeader() {}
      getResponseHeader(n: string) {
        return n.toLowerCase() === 'retry-after' ? this.retryAfter : null
      }
      send() {
        const a = next()
        this.status = a.status
        this.responseText = a.body ?? ''
        this.retryAfter = a.retryAfter ?? null
        setTimeout(() => this.onload!(), 10)
      }
    }
    vi.stubGlobal('XMLHttpRequest', FakeXHR)
    answers = [{ status: 503, retryAfter: '2' }, ok]
    const { value, waits } = await run({ onProgress: () => {} })
    expect(value).toEqual({ sha256: 'h' })
    expect(waits).toHaveLength(2)
    expect(waits[1]).toBeGreaterThanOrEqual(2000)
  })
})
