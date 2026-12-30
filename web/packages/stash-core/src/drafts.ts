// Text typed in the editor that has not reached the relay yet, kept on this
// device so that a failed save, a closed tab or a slow relay loses no work.
//
// One draft per account and file, encrypted (XChaCha20-Poly1305) under a key
// derived from the root key: file contents must never sit on disk in the clear.

import { Crypto } from './crypto'
import { IndexedDBDriveIndexStore, type DriveIndexStore } from './driveIndex'
import { Keys } from './keys'

const CONTEXT_DRAFT = 'cloistr-stash-draft-v1'

export interface Draft {
  text: string
  /** When it was last typed, in milliseconds. */
  at: number
}

let store: DriveIndexStore = new IndexedDBDriveIndexStore('cloistr-stash-drafts', 'drafts')

/** Tests put a memory store here. */
export function useDraftStore(s: DriveIndexStore): void {
  store = s
}

const slot = (pubkey: string, fileId: string) => `${pubkey}:${fileId}`

async function draftKey(fileId: string): Promise<Uint8Array> {
  return Keys.deriveKey(await Keys.getRootKey(), fileId, CONTEXT_DRAFT)
}

// Writes and removals run in the order they were asked for, so a removal after
// a save cannot be overtaken by the write of an older draft.
let last: Promise<unknown> = Promise.resolve()
function inOrder<T>(work: () => Promise<T>): Promise<T> {
  const run = last.then(work, work)
  last = run.catch(() => {})
  return run
}

export function saveDraft(pubkey: string, fileId: string, text: string): Promise<void> {
  const at = Date.now()
  return inOrder(async () => {
    const key = await draftKey(fileId)
    try {
      await store.put(slot(pubkey, fileId), await Crypto.encryptFile(new TextEncoder().encode(JSON.stringify({ text, at })), key))
    } finally {
      Crypto.wipeKey(key)
    }
  })
}

/** The draft kept for this file, or null. One that cannot be opened is left in place. */
export function loadDraft(pubkey: string, fileId: string): Promise<Draft | null> {
  return inOrder(async () => {
    const data = await store.get(slot(pubkey, fileId))
    if (!data) return null
    const key = await draftKey(fileId)
    try {
      return JSON.parse(new TextDecoder().decode(await Crypto.decryptFile(data, key))) as Draft
    } finally {
      Crypto.wipeKey(key)
    }
  })
}

export function clearDraft(pubkey: string, fileId: string): Promise<void> {
  return inOrder(() => store.delete(slot(pubkey, fileId)))
}
