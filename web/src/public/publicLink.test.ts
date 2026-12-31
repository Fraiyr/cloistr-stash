import { beforeAll, describe, expect, it } from 'vitest'
import { Crypto } from '@cloistr/stash-core/crypto'
import { openPublicLink, parsePublicLink } from './publicLink'

const HASH = 'ab'.repeat(32)

beforeAll(async () => {
  await Crypto.init()
})

function fakeServer(blob: Uint8Array | null, meta: Record<string, unknown> | null = null) {
  const urls: string[] = []
  const fetchFn = async (url: string) => {
    urls.push(url)
    if (url === `/api/public/${HASH}`) {
      return { ok: !!meta, status: meta ? 200 : 404, json: async () => meta, arrayBuffer: async () => new ArrayBuffer(0) }
    }
    if (url === `/api/files/${HASH}/download`) {
      return {
        ok: !!blob,
        status: blob ? 200 : 404,
        json: async () => ({}),
        arrayBuffer: async () => (blob ? blob.slice().buffer : new ArrayBuffer(0)),
      }
    }
    throw new Error(`unexpected request ${url}`)
  }
  return { fetchFn, urls }
}

async function encrypted(plain: Uint8Array) {
  const key = Crypto.generateKey()
  const blob = await Crypto.encryptFile(plain, key)
  return { key, blob: new Uint8Array(blob as ArrayBuffer | Uint8Array) }
}

describe('parsePublicLink', () => {
  it('reads the hash from the path and the key from the fragment', async () => {
    const key = Crypto.generateKey()
    const p = parsePublicLink(`/public/${HASH}`, `#${Crypto.bytesToBase64url(key)}`)
    expect(p.ok && p.link.sha256).toBe(HASH)
    expect(p.ok && Array.from(p.link.key)).toEqual(Array.from(key))
  })

  it.each([
    [`/public/${HASH.toUpperCase()}`, '#x', 'bad-path'],
    [`/public/${HASH}x`, '#x', 'bad-path'],
    ['/public/abc', '#x', 'bad-path'],
    [`/public/${HASH}`, '', 'no-key'],
    [`/public/${HASH}`, '#', 'no-key'],
    [`/public/${HASH}`, '#AAAA', 'bad-key'],
  ])('%s %s -> %s', (path, frag, reason) => {
    expect(parsePublicLink(path, frag)).toEqual({ ok: false, reason })
  })
})

describe('openPublicLink', () => {
  it('decrypts a file Stash encrypted, with its name and type', async () => {
    const plain = new TextEncoder().encode('hello from a share link')
    const { key, blob } = await encrypted(plain)
    const { fetchFn } = fakeServer(blob, { file_name: 'note.txt', file_mime_type: 'text/plain' })
    const out = await openPublicLink({ sha256: HASH, key }, fetchFn)
    expect(new TextDecoder().decode(out.bytes)).toBe('hello from a share link')
    expect(out.name).toBe('note.txt')
    expect(out.mimeType).toBe('text/plain')
  })

  // The server answers 503 when the relay did not: the name is not lost, only late.
  it('asks again for the name when the server says "try again"', async () => {
    const { key, blob } = await encrypted(new TextEncoder().encode('x'))
    const { fetchFn } = fakeServer(blob, { file_name: 'note.txt', file_mime_type: 'text/plain' })
    let asked = 0
    const busyOnce = async (url: string) => {
      if (url.startsWith('/api/public/') && ++asked === 1) return { ...(await fetchFn(url)), ok: false, status: 503 }
      return fetchFn(url)
    }
    expect((await openPublicLink({ sha256: HASH, key }, busyOnce, 1)).name).toBe('note.txt')
    expect(asked).toBe(2)
  })

  it('still opens the file when its name stays unavailable', async () => {
    const { key, blob } = await encrypted(new TextEncoder().encode('x'))
    const { fetchFn } = fakeServer(blob, {})
    let asked = 0
    const busy = async (url: string) => {
      if (!url.startsWith('/api/public/')) return fetchFn(url)
      asked++
      return { ...(await fetchFn(url)), ok: false, status: 503 }
    }
    const out = await openPublicLink({ sha256: HASH, key }, busy, 1)
    expect([out.name, new TextDecoder().decode(out.bytes), asked]).toEqual(['download', 'x', 3])
  })

  it('says to try again when the storage does not answer', async () => {
    const down = async () => ({ ok: false, status: 502, json: async () => ({}), arrayBuffer: async () => new ArrayBuffer(0) })
    await expect(openPublicLink({ sha256: HASH, key: Crypto.generateKey() }, down, 1)).rejects.toThrow('Try again in a minute')
  })

  it('decrypts a chunked (large) file', async () => {
    const plain = new Uint8Array(Crypto.CHUNKED_THRESHOLD + 12345)
    for (let i = 0; i < plain.length; i += 4096) plain[i] = i & 0xff
    const { key, blob } = await encrypted(plain)
    expect(Crypto.isChunkedData(blob)).toBe(true)
    const { fetchFn } = fakeServer(blob)
    const out = await openPublicLink({ sha256: HASH, key }, fetchFn)
    expect(out.bytes.length).toBe(plain.length)
    expect(Crypto.constantTimeEqual(out.bytes, plain)).toBe(true)
    expect(out.name).toBe('download')
  })

  it('never sends the key in any request', async () => {
    const { key, blob } = await encrypted(new Uint8Array([1, 2, 3]))
    const { fetchFn, urls } = fakeServer(blob)
    await openPublicLink({ sha256: HASH, key }, fetchFn)
    const encoded = Crypto.bytesToBase64url(key)
    expect(urls.length).toBe(2)
    for (const u of urls) expect(u).not.toContain(encoded)
  })

  it('a wrong key says the link is wrong, not that the download failed', async () => {
    const { blob } = await encrypted(new Uint8Array([1, 2, 3]))
    const { fetchFn } = fakeServer(blob)
    await expect(openPublicLink({ sha256: HASH, key: Crypto.generateKey() }, fetchFn)).rejects.toThrow(/could not be decrypted/)
  })

  it('a missing blob says the file is gone', async () => {
    const { fetchFn } = fakeServer(null)
    await expect(openPublicLink({ sha256: HASH, key: Crypto.generateKey() }, fetchFn)).rejects.toThrow(/no longer available/)
  })
})
