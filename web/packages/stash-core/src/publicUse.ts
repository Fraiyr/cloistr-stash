// Which stored bytes the person uses in public, as far as can be known: their
// own profile and posts on our relay, and what was published from this browser.
// Stash keeps no list of published files: a public one would tell everyone.

import { authPort } from './authBridge'
import { fetchAll } from './drive'
import { Relay } from './relay'

/** Profile, notes, pictures, videos, file metadata, articles. */
const PUBLIC_KINDS = [0, 1, 20, 21, 22, 1063, 30023]

const key = (pubkey: string) => `cloistr-stash-published:${pubkey}`

function published(pubkey: string): string[] {
  try {
    const v: unknown = JSON.parse(globalThis.localStorage?.getItem(key(pubkey)) ?? '[]')
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []
  } catch {
    return []
  }
}

/** Note, or forget, that these bytes are published. This browser only. */
export function notePublished(sha256: string, is: boolean): void {
  const pubkey = authPort.pubkey
  if (!pubkey) return
  const rest = published(pubkey).filter((x) => x !== sha256)
  try {
    globalThis.localStorage?.setItem(key(pubkey), JSON.stringify(is ? [...rest, sha256] : rest))
  } catch {
    // Storage blocked: the posts are still looked at.
  }
}

/** Those of `hashes` in public use. `complete` is false when the posts could not be read. */
export async function publicUse(hashes: string[]): Promise<{ used: Set<string>; complete: boolean }> {
  const pubkey = authPort.pubkey
  if (!pubkey || hashes.length === 0) return { used: new Set(), complete: true }
  const noted = published(pubkey)
  const used = new Set(hashes.filter((h) => noted.includes(h)))
  try {
    for (const ev of await fetchAll((filters) => Relay.query(filters), { kinds: PUBLIC_KINDS, authors: [pubkey] })) {
      const text = JSON.stringify([ev.content, ev.tags])
      for (const h of hashes) if (text.includes(h)) used.add(h)
    }
    return { used, complete: true }
  } catch {
    return { used, complete: false }
  }
}
