// Public, unencrypted copies whose upload did not end cleanly. Live
// 2026-12-30: "Publish publicly" said "Upload failed" while the copy was
// stored and served to anyone. Such a copy is noted BEFORE its upload starts
// and stays noted, across reloads, until it is published or known to be gone.
//
// Kept in localStorage: the copy's hash, the file's id and the account. Never
// the file's name.

import { API } from './api'

export interface PublicCopy {
  pubkey: string
  sha256: string
  fileId: string
}

const KEY = 'cloistr-stash-unsettled-public-copies'
let memory: PublicCopy[] = []
const uploading = new Set<string>()
const listeners = new Set<() => void>()

function read(): PublicCopy[] {
  try {
    const v = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? 'null')
    if (Array.isArray(v)) memory = v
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
  listeners.forEach((f) => f())
}

const same = (a: PublicCopy, b: PublicCopy) => a.pubkey === b.pubkey && a.sha256 === b.sha256
const others = (c: PublicCopy) => read().filter((x) => !same(x, c))

/** Note the copy, before its upload starts. */
export function beginPublicCopy(c: PublicCopy): void {
  uploading.add(c.sha256)
  write([...others(c), c])
}

/** The upload stopped without a clean end: show the copy until it is settled. */
export function publicCopyUnsettled(c: PublicCopy): void {
  uploading.delete(c.sha256)
  listeners.forEach((f) => f())
}

/** Published, or known to be gone. */
export function settlePublicCopy(c: PublicCopy): void {
  uploading.delete(c.sha256)
  write(others(c))
}

/** This account's copies that may be public; one being uploaded right now is left out. */
export function unsettledPublicCopies(pubkey: string | null | undefined): PublicCopy[] {
  return read().filter((c) => c.pubkey === pubkey && !uploading.has(c.sha256))
}

export function onPublicCopiesChange(f: () => void): () => void {
  listeners.add(f)
  return () => void listeners.delete(f)
}

/** Whether these bytes are served now. Throws when that cannot be told. */
export async function isServed(sha256: string): Promise<boolean> {
  const res = await fetch(API.getDownloadURL(sha256), { cache: 'no-store' })
  void res.body?.cancel().catch(() => {}) // only the status matters
  if (res.status === 404 || res.status === 410) return false
  if (res.ok) return true
  throw new Error(`could not check (${res.status})`)
}
