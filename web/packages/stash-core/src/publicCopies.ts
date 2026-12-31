// Public, unencrypted copies whose upload did not end cleanly. Live
// 2026-12-30: "Publish publicly" said "Upload failed" while the copy was
// stored and served to anyone. Such a copy is noted BEFORE its upload starts
// and stays noted, across tabs and reloads, until it is published, or not
// served LANDING_WINDOW_MS after the upload ended: before that, "not served"
// can still mean "not landed yet", also after one was taken down (a retry).
//
// Kept in localStorage: the copy's hash, the file's id and the account. Never
// the file's name.

import { API } from './api'

export interface PublicCopy {
  pubkey: string
  sha256: string
  fileId: string
  /** When its upload began or, once it failed, when it failed, in milliseconds. */
  at: number
  /** Without a known end (a closed tab): when a look first found nobody uploading it. */
  idle?: number
  /** The app was told that the upload failed; without it, its outcome is unknown (a closed tab). */
  failed?: boolean
  /** Seen and taken down: watched until its time is up, but no longer news. */
  down?: boolean
}

/** How long an upload may still land after the browser stopped sending it. */
export const LANDING_WINDOW_MS = 15 * 60_000
const LOOK_TIMEOUT_MS = 15_000

const KEY = 'cloistr-stash-unsettled-public-copies'
let memory: PublicCopy[] = []
const listeners = new Set<() => void>()
const changed = () => listeners.forEach((f) => f())

function read(): PublicCopy[] {
  try {
    const v = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? 'null')
    if (Array.isArray(v)) memory = v.map((c) => ({ ...c, at: Number(c.at) || 0 }))
  } catch {
    // Unreadable or no storage: what this page knows still counts.
  }
  return memory
}

function write(next: PublicCopy[]): void {
  memory = next
  try {
    globalThis.localStorage?.setItem(KEY, JSON.stringify(next))
  } catch {
    // Memory only.
  }
  changed()
}

const same = (a: PublicCopy, b: PublicCopy) => a.pubkey === b.pubkey && a.sha256 === b.sha256
const others = (c: PublicCopy) => read().filter((x) => !same(x, c))

// ── Which copies are being uploaded now, in any tab ────────────────────────

const lockName = (sha256: string) => `cloistr-stash-publishing:${sha256}`
const uploadingHere = new Map<string, () => void>()

async function uploading(): Promise<Set<string>> {
  const held = (await globalThis.navigator?.locks?.query().catch(() => null))?.held ?? []
  return new Set([...[...uploadingHere.keys()].map(lockName), ...held.map((l) => l.name ?? '')])
}

function stopUploading(sha256: string): void {
  uploadingHere.get(sha256)?.()
  uploadingHere.delete(sha256)
}

/** Whether some tab is uploading these bytes right now. */
export async function isUploading(sha256: string): Promise<boolean> {
  return (await uploading()).has(lockName(sha256))
}

/** The note this account has for these bytes, if any. */
export function notedPublicCopy(pubkey: string, sha256: string): PublicCopy | undefined {
  return read().find((c) => c.pubkey === pubkey && c.sha256 === sha256)
}

/** Note the copy, before its upload starts. */
export function beginPublicCopy(c: Pick<PublicCopy, 'pubkey' | 'sha256' | 'fileId'>): PublicCopy {
  const copy = { ...c, at: Date.now() }
  // A new attempt: what turns up now is no longer surely the failed one.
  failedHere.delete(c.sha256)
  const until = new Promise<void>((r) => uploadingHere.set(c.sha256, r))
  void globalThis.navigator?.locks?.request(lockName(c.sha256), () => until).then(changed, () => {})
  write([...others(copy), copy])
  return copy
}

// Failures in this page, by hash. Only these may be taken down unasked, and
// only right after: later, or on another visit, the same bytes may be public
// because the person published them on purpose, from here or another app.
const failedHere = new Map<string, number>()
const UNASKED_MS = 60_000

/** Whether a copy that turns up now is surely the failed one. */
export function mayTakeDownUnasked(c: PublicCopy, now = Date.now()): boolean {
  const at = failedHere.get(c.sha256)
  return at !== undefined && at === c.at && now - at < UNASKED_MS
}

/** Not again for this failure: the signer was asked once. */
export function askedOnce(c: PublicCopy): void {
  if (failedHere.get(c.sha256) === c.at) failedHere.delete(c.sha256)
}

/**
 * The upload failed: keep the note, its bytes may be there or still land.
 * `wasThere` says that they were served before this attempt.
 */
export function publicCopyFailed(c: PublicCopy, wasThere = false): PublicCopy {
  const copy = { pubkey: c.pubkey, sha256: c.sha256, fileId: c.fileId, at: Date.now(), failed: true }
  if (wasThere) failedHere.delete(c.sha256)
  else failedHere.set(c.sha256, copy.at)
  stopUploading(c.sha256)
  write([...others(c), copy])
  return copy
}

/** Not served now: settled when no upload can land any more, watched until then. */
export function publicCopyNotServed(c: PublicCopy, down = false): void {
  if (pastLanding(c)) return settlePublicCopy(c)
  if (down && !c.down) write([...others(c), { ...c, failed: true, down: true }])
}

/** Published, or known to be gone for good. */
export function settlePublicCopy(c: PublicCopy): void {
  stopUploading(c.sha256)
  write(others(c))
}

/** Whether a copy that is not served now can no longer appear. */
export function pastLanding(c: PublicCopy, now = Date.now()): boolean {
  const ended = c.failed ? c.at : c.idle
  return ended !== undefined && now - ended > LANDING_WINDOW_MS
}

/** This account's noted copies; one being uploaded right now, in any tab, is left out. */
export async function unsettledPublicCopies(pubkey: string | null | undefined): Promise<PublicCopy[]> {
  const busy = await uploading()
  const free = (c: PublicCopy) => c.pubkey === pubkey && !busy.has(lockName(c.sha256))
  const all = read()
  // A closed tab: nobody knows when its upload ended, so count from now.
  if (all.some((c) => free(c) && !c.failed && c.idle === undefined)) {
    memory = all.map((c) => (free(c) && !c.failed && c.idle === undefined ? { ...c, idle: Date.now() } : c))
    try {
      globalThis.localStorage?.setItem(KEY, JSON.stringify(memory))
    } catch {
      // Memory only.
    }
  }
  return read().filter(free)
}

/** Called when the notes change, here or in another tab. */
export function onPublicCopiesChange(f: () => void): () => void {
  const other = (e: StorageEvent) => {
    if (e.key === KEY) f()
  }
  listeners.add(f)
  globalThis.addEventListener?.('storage', other)
  return () => {
    listeners.delete(f)
    globalThis.removeEventListener?.('storage', other)
  }
}

/** Whether these bytes are served now. Throws when that cannot be told. */
export async function isServed(sha256: string): Promise<boolean> {
  const res = await fetch(API.getDownloadURL(sha256), { cache: 'no-store', signal: AbortSignal.timeout(LOOK_TIMEOUT_MS) })
  void res.body?.cancel().catch(() => {}) // only the status matters
  if (res.status === 404 || res.status === 410) return false
  if (res.ok) return true
  throw new Error(`could not check (${res.status})`)
}
