// Opening a public share link: /public/{sha256}#{key}.
//
// The key is in the URL fragment, which browsers never send to a server, so
// Stash's server sees only the blob hash. The blob is fetched through Stash
// (/api/files/{sha256}/download) and decrypted here with the same
// XChaCha20-Poly1305 code (stash-core Crypto, chunked or not) that encrypted
// it. libsodium comes from the app bundle; nothing loads from a CDN.

import { Crypto } from '@cloistr/stash-core/crypto'

export interface PublicLinkTarget {
  sha256: string
  key: Uint8Array
}

export type ParsedLink = { ok: true; link: PublicLinkTarget } | { ok: false; reason: 'bad-path' | 'no-key' | 'bad-key' }

const HASH = /^\/public\/([0-9a-f]{64})\/?$/

export function isPublicLinkPath(pathname: string): boolean {
  return HASH.test(pathname)
}

export function parsePublicLink(pathname: string, fragment: string): ParsedLink {
  const m = HASH.exec(pathname)
  if (!m) return { ok: false, reason: 'bad-path' }
  const encoded = fragment.replace(/^#/, '')
  if (!encoded) return { ok: false, reason: 'no-key' }
  let key: Uint8Array
  try {
    key = Crypto.base64urlToBytes(encoded)
  } catch {
    return { ok: false, reason: 'bad-key' }
  }
  if (key.length !== 32) return { ok: false, reason: 'bad-key' }
  return { ok: true, link: { sha256: m[1], key } }
}

export interface OpenedFile {
  bytes: Uint8Array
  name: string
}

type Fetch = (url: string) => Promise<Pick<Response, 'ok' | 'status' | 'json' | 'arrayBuffer'>>

const NAME_ATTEMPTS = 3
const NAME_MAX = 120
const NAME_TAIL = 20

// Characters that are not seen, or that change the order the others are shown
// in: "invoice<U+202E>fdp.exe" reads as "invoiceexe.pdf". The zero-width
// joiners (U+200C, U+200D) stay: Persian and emoji need them.
const UNSEEN =
  /[\p{Cc}\p{Cs}\u00AD\u061C\u180E\u200B\u200E\u200F\u2028-\u202E\u2060-\u206F\uFEFF\u{E0000}-\u{E007F}]/gu

/**
 * A name fit to show and to save under. It comes from the newest record that
 * names this hash, whoever wrote it: neither the link nor the server knows who
 * shared the file. So it may not hide what it is.
 */
export function cleanFileName(name: unknown): string | undefined {
  if (typeof name !== 'string') return undefined
  const clean = name
    .replace(UNSEEN, '')
    .replace(/[/\\:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[ .]+|[ .]+$/g, '')
  const chars = [...clean]
  if (chars.length <= NAME_MAX) return clean || undefined
  // The ending says what it is: keep it in sight.
  return [...chars.slice(0, NAME_MAX - NAME_TAIL - 1), '…', ...chars.slice(-NAME_TAIL)].join('')
}

/** The file's name, if the server can still read it (old-shape files). */
async function fileName(fetchFn: Fetch, sha256: string, waitMs: number): Promise<string | undefined> {
  try {
    let r = await fetchFn(`/api/public/${sha256}`)
    // 503: the server could not look the name up just now.
    for (let i = 1; r.status === 503 && i < NAME_ATTEMPTS; i++) {
      await new Promise((done) => setTimeout(done, waitMs * i))
      r = await fetchFn(`/api/public/${sha256}`)
    }
    if (!r.ok) return undefined
    return cleanFileName(((await r.json()) as { file_name?: unknown }).file_name)
  } catch {
    return undefined
  }
}

/** Download and decrypt. Throws a message fit to show the reader. */
export async function openPublicLink(link: PublicLinkTarget, fetchFn: Fetch = fetch, waitMs = 1000): Promise<OpenedFile> {
  await Crypto.init()
  const [name, res] = await Promise.all([fileName(fetchFn, link.sha256, waitMs), fetchFn(`/api/files/${link.sha256}/download`)])
  if (res.status === 404) throw new Error('This file is no longer available.')
  if (res.status === 403) throw new Error('This link has reached its download limit.')
  if (res.status === 429 || res.status >= 500) throw new Error('The file could not be downloaded just now. Try again in a minute.')
  if (!res.ok) throw new Error(`The file could not be downloaded (${res.status}).`)
  const stored = new Uint8Array(await res.arrayBuffer())
  let bytes: Uint8Array
  try {
    bytes = await Crypto.decryptFile(stored, link.key)
  } catch {
    throw new Error('The file could not be decrypted. The link may be incomplete or wrong.')
  }
  return { bytes, name: name ?? 'download' }
}
