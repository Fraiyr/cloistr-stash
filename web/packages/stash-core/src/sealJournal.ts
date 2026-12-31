// The lock while a Stash is being sealed (specs/seal-drive T9): nothing that
// changes its files or folders is published, on any of the person's devices.
//
// Sealing keeps one record per account, its journal. The lock is a tag on it in
// the clear, not part of its sealed content: a person whose root key is lost or
// away could not open the content, and would be locked out for good. That an
// account is sealing shows to an outsider anyway.
//
// Asked at the relay before every change, never remembered: another device may
// have started a moment ago. Sealing itself publishes past it.

import { Relay } from './relay'
import type { SignedEvent } from './api'

const FILE_KIND = 30078
const FOLDER_KIND = 30079
const DELETE_KIND = 5

export const JOURNAL_D = 'stash-sealing'
/** Records of kind 30078 that are neither files nor touched by sealing. */
const NOT_FILES = new Set(['root-key', 'cloistr-relays', 'wrapped-key-migration'])

export class SealingError extends Error {
  constructor() {
    super('Your Stash is being sealed. Nothing was changed; changes work again when that is finished.')
    this.name = 'SealingError'
  }
}

type Ev = Pick<SignedEvent, 'kind' | 'tags'>

/** Whether publishing this changes a file, a folder or a key ring. */
export function changesDrive(ev: Ev): boolean {
  if (ev.kind === FOLDER_KIND) return true
  if (ev.kind === FILE_KIND) return !NOT_FILES.has(ev.tags.find((t) => t[0] === 'd')?.[1] ?? '')
  return (
    ev.kind === DELETE_KIND &&
    ev.tags.some((t) => t[0] === 'e' || (t[0] === 'a' && (t[1]?.startsWith(`${FILE_KIND}:`) || t[1]?.startsWith(`${FOLDER_KIND}:`))))
  )
}

/** Throws while `pubkey`'s Stash is being sealed, and when that cannot be told. */
export async function assertNotSealing(pubkey: string): Promise<void> {
  let found: SignedEvent[]
  try {
    found = (await Relay.query([{ kinds: [FILE_KIND], authors: [pubkey], '#d': [JOURNAL_D] }])) as SignedEvent[]
  } catch (err) {
    throw new Error(`Whether your Stash is being sealed could not be checked (${(err as Error).message}). Nothing was changed; try again.`)
  }
  const own = found.filter((ev) => ev.pubkey === pubkey)
  if (own.length === 0) return
  // NIP-01: the newest counts, on a tie the lowest id.
  const newest = own.reduce((a, b) => (b.created_at > a.created_at || (b.created_at === a.created_at && b.id < a.id) ? b : a))
  if (newest.tags.some((t) => t[0] === 'locked')) throw new SealingError()
}
