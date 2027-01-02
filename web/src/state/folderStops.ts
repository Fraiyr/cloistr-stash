// "Stop sharing" a folder as this tab runs it. It can take hours, so it goes on
// with its dialog closed: what it says is kept here, per account and folder.
// What is true across tabs and devices is the job on the relay, not this.
// Smaller changes to who can open a folder are kept here for the same reason.

import { useSyncExternalStore } from 'react'
import { authPort } from '@cloistr/stash-core/authBridge'
import { stopPorts, UnreadableSharesError } from '@cloistr/stash-core/stopPorts'
import { continueStop, isWorkedOnElsewhere, OtherDeviceError, reencryptMovedOut, stopSharing, stopStatus, type StopProgress, type StopResult } from '@cloistr/stash-core/stopSharing'
import { busyWhileRunning, whileBusy } from '../pwaUpdate'

export interface StopRun {
  running: boolean
  step?: number
  /** Files a removed person can still open; absent while not known. */
  open?: number
  error?: string
  /** Another of the owner's devices is at it; this one looks again every minute. */
  elsewhere?: boolean
  /** That device finished it: the drive has to be read again. */
  finished?: boolean
  /** Shares that keep it from going on until they are withdrawn. */
  unread?: UnreadableSharesError['shares']
  /** Why files could not be given a new key, by file id. */
  failed?: ReadonlyMap<string, string>
}

const LOOK_AGAIN_MS = 60_000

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
    if (!lock) throw new Error('This is being done right now, here or in another tab.')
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
    if (err instanceof OtherDeviceError) {
      set(key, { running: false, open: before, elsewhere: true })
      return lookAgain(folderId, key)
    }
    console.error('stop sharing failed', err)
    // Not known any more how many are left: checkStop asks the relay.
    set(key, { running: false, error: (err as Error).message, unread: err instanceof UnreadableSharesError ? err.shares : undefined })
    await checkStop(folderId)
  }
}

export const startStop = (folderId: string, removed: string[], keep: Record<string, string[]>, onBegun: () => void): Promise<void> =>
  run(folderId, onBegun, async (on) => stopSharing(await stopPorts(), folderId, removed, keep, on))

export const resumeStop = (folderId: string): Promise<void> => run(folderId, () => {}, async (on) => continueStop(await stopPorts(), folderId, on))

/** While another device works: how far it is, and when it is done, as the relay has it. */
function lookAgain(folderId: string, key: string): void {
  setTimeout(async () => {
    const signedOut = () => keyOf(authPort.pubkey, folderId) !== key
    // This tab goes on itself by now.
    if (!runs.get(key)?.elsewhere) return
    // Another account is signed in: forgotten, so that it is looked up afresh when this one is back.
    if (signedOut()) return set(key, null)
    try {
      const ports = await stopPorts()
      const status = await stopStatus(ports, folderId)
      if (!runs.get(key)?.elsewhere) return
      if (signedOut()) return set(key, null) // the answer may be about the other one
      if (!status) return set(key, { running: false, finished: true })
      const elsewhere = isWorkedOnElsewhere(status.job, ports.device)
      set(key, { running: false, open: status.open, elsewhere })
      if (!elsewhere) return // it went away: Retry is offered here
    } catch (err) {
      console.warn('could not check how far the other device is', err)
    }
    lookAgain(folderId, key)
  }, LOOK_AGAIN_MS)
}

/** How far a stop is, when this tab does not know: after a reload, a failure, or begun on another device. */
export async function checkStop(folderId: string): Promise<void> {
  const key = keyOf(authPort.pubkey, folderId)
  const known = () => runs.get(key)?.running || runs.get(key)?.elsewhere || runs.get(key)?.open !== undefined
  if (known()) return
  try {
    const ports = await stopPorts()
    const status = await stopStatus(ports, folderId)
    if (!status || known()) return
    const elsewhere = isWorkedOnElsewhere(status.job, ports.device)
    set(key, { ...runs.get(key), running: false, open: status.open, elsewhere })
    if (elsewhere) lookAgain(folderId, key)
  } catch (err) {
    console.warn('could not check how far stop sharing is', err)
  }
}

/** A change that is not a stop: what is being done, or why it failed. */
export interface FolderAct {
  busy?: string
  error?: string
}

let acts: ReadonlyMap<string, FolderAct> = new Map()

export function useFolderAct(folderId: string): FolderAct | undefined {
  return useSyncExternalStore(subscribe, () => acts).get(keyOf(authPort.pubkey, folderId))
}

/** Do `fn`, one thing at a time per folder, also with the dialog closed. Returns why it failed. */
export async function runFolderAct(folderId: string, what: string, fn: () => Promise<void>): Promise<string | undefined> {
  const key = keyOf(authPort.pubkey, folderId)
  if (acts.get(key)?.busy) return
  const say = (act: FolderAct) => {
    acts = new Map(acts).set(key, act)
    listeners.forEach((l) => l())
  }
  say({ busy: what })
  try {
    await whileBusy(fn)
    say({})
  } catch (err) {
    console.error('changing who can open a folder failed', err)
    const error = (err as Error).message
    say({ error })
    return error
  }
}

/** Two at it would each make a copy of the file (it has no seed, as a stop has). */
export const reencryptFile = (d: string): Promise<void> =>
  inThisTabOnly(`${authPort.pubkey}:file:${d}`, async () => reencryptMovedOut(await stopPorts(), d))

/** For tests. */
export const forgetRuns = (): void => void ((runs = new Map()), (acts = new Map()))
