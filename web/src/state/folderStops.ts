// "Stop sharing" a folder as this tab runs it. It can take hours, so it goes on
// with its dialog closed: what it says is kept here, per account and folder.
// What is true across tabs and devices is the job on the relay, not this.

import { useSyncExternalStore } from 'react'
import { authPort } from '@cloistr/stash-core/authBridge'
import { stopPorts, UnreadableSharesError } from '@cloistr/stash-core/stopPorts'
import { continueStop, stopSharing, stopStatus, type StopProgress, type StopResult } from '@cloistr/stash-core/stopSharing'
import { busyWhileRunning } from '../pwaUpdate'

export interface StopRun {
  running: boolean
  step?: number
  /** Files a removed person can still open; absent while not known. */
  open?: number
  error?: string
  /** Shares that keep it from going on until they are withdrawn. */
  unread?: UnreadableSharesError['shares']
  /** Why files could not be given a new key, by file id. */
  failed?: ReadonlyMap<string, string>
}

let runs: ReadonlyMap<string, StopRun> = new Map()
const listeners = new Set<() => void>()
const keyOf = (account: string | null, folderId: string) => `${account}:${folderId}`

function set(key: string, run: StopRun | null): void {
  const next = new Map(runs)
  if (run) next.set(key, run)
  else next.delete(key)
  runs = next
  listeners.forEach((l) => l())
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export function useStopRun(folderId: string): StopRun | undefined {
  return useSyncExternalStore(subscribe, () => runs).get(keyOf(authPort.pubkey, folderId))
}

/** Two tabs at it at the same moment would each upload a new copy of a file. */
async function inThisTabOnly<T>(key: string, fn: () => Promise<T>): Promise<T> {
  if (typeof navigator === 'undefined' || !navigator.locks) return fn()
  return (await navigator.locks.request(`stash-stop:${key}`, { ifAvailable: true }, (lock) => {
    if (!lock) throw new Error('Another tab is doing this right now.')
    return fn()
  })) as T
}

const guarded = busyWhileRunning(inThisTabOnly<StopResult>)

/** `onBegun`: the job is on the relay, so a listing read from now on has it. */
async function run(folderId: string, onBegun: () => void, job: (onProgress: (p: StopProgress) => void) => Promise<StopResult>): Promise<void> {
  const key = keyOf(authPort.pubkey, folderId)
  if (runs.get(key)?.running) return
  const before = runs.get(key)?.open
  set(key, { running: true, open: before })
  try {
    let begun = false
    const onProgress = (p: StopProgress) => {
      set(key, { running: true, step: p.step, open: p.open })
      if (!begun) onBegun()
      begun = true
    }
    const result = await guarded(key, () => job(onProgress))
    set(key, result.done ? null : { running: false, open: result.open, failed: result.failed })
  } catch (err) {
    console.error('stop sharing failed', err)
    // Not known any more how many are left: checkStop asks the relay.
    set(key, { running: false, error: (err as Error).message, unread: err instanceof UnreadableSharesError ? err.shares : undefined })
    await checkStop(folderId)
  }
}

export const startStop = (folderId: string, removed: string[], keep: Record<string, string[]>, onBegun: () => void): Promise<void> =>
  run(folderId, onBegun, async (on) => stopSharing(await stopPorts(), folderId, removed, keep, on))

export const resumeStop = (folderId: string): Promise<void> => run(folderId, () => {}, async (on) => continueStop(await stopPorts(), folderId, on))

/** How far a stop is, when this tab does not know: after a reload, a failure, or begun on another device. */
export async function checkStop(folderId: string): Promise<void> {
  const key = keyOf(authPort.pubkey, folderId)
  const known = () => runs.get(key)?.running || runs.get(key)?.open !== undefined
  if (known()) return
  try {
    const status = await stopStatus(await stopPorts(), folderId)
    if (status && !known()) set(key, { ...runs.get(key), running: false, open: status.open })
  } catch (err) {
    console.warn('could not check how far stop sharing is', err)
  }
}

/** For tests. */
export const forgetRuns = (): void => void (runs = new Map())
