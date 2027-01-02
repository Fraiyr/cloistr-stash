import { describe, it, expect } from 'vitest'
import { workboxOptions } from '../vite.config'

const [config, page] = workboxOptions.runtimeCaching
const asks = (rule: typeof config, url: string, mode = 'navigate') => {
  const u = new URL(url, 'https://stash.cloistr.xyz')
  return (rule.urlPattern as (o: object) => boolean)({ url: u, sameOrigin: u.origin === 'https://stash.cloistr.xyz', request: { mode } })
}
const workerAnswers = (url: string) => asks(page, url)

const HASH = 'a'.repeat(64)

describe('service worker never answers share links', () => {
  it('answers pages by one rule only: from the server, and from the store without a network', () => {
    expect(workboxOptions.navigateFallback).toBeNull()
    expect(page.handler).toBe('NetworkOnly')
    expect(page.options).toEqual({ precacheFallback: { fallbackURL: '/index.html' } })
    expect(asks(page, '/', 'cors')).toBe(false)
  })

  it.each([
    `/public/${HASH}`,
    `/public/${HASH}#key`,
    `/public/${HASH}?download=1`,
    '/public/not-a-hash', // the server answers 400, not the cached app
    '/embed/files',
    '/embed',
  ])('leaves %s to the server', (url) => {
    expect(workerAnswers(url), `${url} would get cached index.html without the server's headers`).toBe(false)
  })

  it.each(['/', '/shared', '/folder/abc'])('still answers app route %s offline', (url) => {
    expect(workerAnswers(url)).toBe(true)
  })
})

describe('/config.js and the service worker', () => {
  const rule = config
  const matches = (url: string) => asks(config, url, 'no-cors')

  it('comes from the server whenever there is one, and from its last answer offline', () => {
    expect(workboxOptions.runtimeCaching).toHaveLength(2)
    expect(rule.handler).toBe('NetworkFirst')
    expect(matches('/config.js')).toBe(true)
    // Precached, it would pin the addresses of the day the app was built.
    expect(workboxOptions.globIgnores).toContain('config.js')
  })

  it('touches nothing else', () => {
    for (const url of ['/api/files', '/', `/public/${HASH}`, '/assets/config.js', 'https://elsewhere.example/config.js']) expect(matches(url), url).toBe(false)
  })
})
