// Text typed in the editor that has not reached the relay yet, kept on this
// device so that a failed save, a closed tab or a slow relay loses no work.
//
// One entry per account, file and editor: two tabs on one file each keep their
// own and never touch the other's. Encrypted (XChaCha20-Poly1305) under a key
// derived from the root key, the file's name included: neither may sit on disk
// in the clear.
//
// An entry filed under one account but encrypted with another's key would be
// lost to the first and open to the second. So an editor gets its entry, key
// included, when it opens a file (openDraftSlot), and whatever it writes later
// belongs to that account, also the last words before an account switch or a
// sign-out. Reading and removing name their account and refuse for another.

import { Crypto } from './crypto'
import { IndexedDBDriveIndexStore, type DriveIndexStore } from './driveIndex'
import { Keys, type AccountFence } from './keys'

const CONTEXT_DRAFT = 'cloistr-stash-draft-v1'

export interface DraftText {
  text: string
  /** The file's sha256 when this was typed; a different one now means the file was changed since. */
  base: string
  name: string
}

export interface Draft extends DraftText {
  /** Which editor kept it. */
  editor: string
  fileId: string
  /** When it was last typed, in milliseconds. */
  at: number
}

export interface DraftStore extends DriveIndexStore {
  keys(): Promise<string[]>
}

export class IndexedDBDraftStore extends IndexedDBDriveIndexStore implements DraftStore {
  constructor() {
    super('cloistr-stash-drafts', 'drafts')
  }
  async keys(): Promise<string[]> {
    return (await this.run<IDBValidKey[]>('readonly', (s) => s.getAllKeys())).map(String)
  }
}

let store: DraftStore = new IndexedDBDraftStore()

/** Tests put a memory store here. */
export function setDraftStore(s: DraftStore): void {
  store = s
}

const listeners = new Set<() => void>()
const changed = () => listeners.forEach((f) => f())
export function onDraftsChange(f: () => void): () => void {
  listeners.add(f)
  return () => void listeners.delete(f)
}

// The first release kept one text per file, without an editor.
const slot = (pubkey: string, fileId: string, editor: string) => `${pubkey}:${fileId}${editor && `:${editor}`}`

function requireFence(fence: AccountFence | null | undefined): AccountFence {
  if (!fence) throw new Error('not signed in')
  Keys.assertAccount(fence)
  return fence
}

async function withKey<T>(fence: AccountFence, fileId: string, use: (key: Uint8Array) => Promise<T>): Promise<T> {
  const root = await Keys.getRootKey()
  // The root key is whoever's is signed in now; refuse it if that changed.
  Keys.assertAccount(fence)
  const key = await Keys.deriveKey(root, fileId, CONTEXT_DRAFT)
  try {
    return await use(key)
  } finally {
    Crypto.wipeKey(key)
  }
}

// Writes and removals run in the order they were asked for, so a removal after
// a save cannot be overtaken by the write of an older text.
let last: Promise<unknown> = Promise.resolve()
function inOrder<T>(work: () => Promise<T>): Promise<T> {
  const run = last.then(work, work)
  last = run.catch(() => {})
  return run
}

/** One editor's own entry. */
export interface DraftSlot {
  /** Resolves once the text is on disk. Rejects when it is not. */
  save(d: DraftText): Promise<void>
  clear(): Promise<void>
  /** Wipe the key, once the writes asked for so far are done. */
  close(): void
}

/** The entry of one editor for one file, for the account signed in now. */
export async function openDraftSlot(fence: AccountFence | null | undefined, editor: string, fileId: string): Promise<DraftSlot> {
  const f = requireFence(fence)
  const key = await withKey(f, fileId, async (k) => new Uint8Array(k))
  const name = slot(f.pubkey, fileId, editor)
  let closed = false
  return {
    save(d) {
      if (closed) return Promise.reject(new Error('the editor was closed'))
      const at = Date.now()
      return inOrder(async () => {
        await store.put(name, await Crypto.encryptFile(new TextEncoder().encode(JSON.stringify({ ...d, at })), key))
        changed()
      })
    },
    clear: () =>
      inOrder(async () => {
        await store.delete(name)
        changed()
      }),
    close() {
      if (closed) return
      closed = true
      void inOrder(async () => Crypto.wipeKey(key))
    },
  }
}

/**
 * This account's kept texts, newest first: for one file, or all. One that
 * cannot be opened is left out here and left in place on the device.
 */
export function listDrafts(fence: AccountFence | null | undefined, onlyFile?: string): Promise<Draft[]> {
  return inOrder(async () => {
    const f = requireFence(fence)
    const out: Draft[] = []
    for (const k of await store.keys()) {
      const [pubkey, fileId, editor] = k.split(':')
      if (pubkey !== f.pubkey || (onlyFile !== undefined && fileId !== onlyFile)) continue
      const data = await store.get(k)
      if (!data) continue
      try {
        const d = await withKey(f, fileId, async (key) => JSON.parse(new TextDecoder().decode(await Crypto.decryptFile(data, key))) as Draft)
        out.push({ ...d, base: d.base ?? '', name: d.name ?? '', fileId, editor: editor ?? '' })
      } catch (err) {
        Keys.assertAccount(f)
        console.warn('drafts: a kept text could not be opened', (err as Error).message)
      }
    }
    return out.sort((a, b) => b.at - a.at)
  })
}

export function clearDraft(fence: AccountFence | null | undefined, editor: string, fileId: string): Promise<void> {
  return inOrder(async () => {
    const f = requireFence(fence)
    await store.delete(slot(f.pubkey, fileId, editor))
    changed()
  })
}

// ── Which kept texts belong to an editor that is open now ──────────────────

const lockName = (editor: string) => `cloistr-stash-editor:${editor}`

/** Marks an editor as open, in every tab of this browser, until released. */
export function holdEditor(editor: string): () => void {
  let release = () => {}
  const until = new Promise<void>((r) => (release = r))
  const locks = globalThis.navigator?.locks
  if (!locks) return () => changed()
  // Once released, its text belongs in the list of kept texts.
  void locks.request(lockName(editor), () => until).then(changed, () => {})
  return release
}

/** The kept texts no open editor is still working on. */
export async function notOpenElsewhere(drafts: Draft[]): Promise<Draft[]> {
  const held = (await globalThis.navigator?.locks?.query().catch(() => null))?.held ?? []
  const open = new Set(held.map((l) => l.name))
  return drafts.filter((d) => !open.has(lockName(d.editor)))
}
