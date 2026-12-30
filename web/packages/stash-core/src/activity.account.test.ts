// The activity log names files. One log for everyone using this browser showed
// one account's file names to the next.
import { beforeEach, expect, it, vi } from 'vitest'

const auth = vi.hoisted(() => ({ pubkey: 'A' as string | null }))
vi.mock('./authBridge', () => ({ authPort: auth }))
import { clearActivity, getActivityEntries, logActivity } from './activity'

let disk: Map<string, string>
beforeEach(() => {
  disk = new Map()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => disk.get(k) ?? null,
    setItem: (k: string, v: string) => void disk.set(k, v),
    removeItem: (k: string) => void disk.delete(k),
  })
  auth.pubkey = 'A'
})

it('each account has its own', () => {
  logActivity('upload', { name: 'diary.txt' })
  auth.pubkey = 'B'
  expect(getActivityEntries()).toEqual([])
  clearActivity()
  auth.pubkey = 'A'
  expect(getActivityEntries()).toHaveLength(1)
})

it('the old shared log is not shown to anyone, and goes', () => {
  disk.set('cloistr-activity-log', JSON.stringify([{ id: '1', type: 'upload', details: { name: 'x' }, timestamp: 1 }]))
  expect(getActivityEntries()).toEqual([])
  expect(disk.has('cloistr-activity-log')).toBe(false)
})
