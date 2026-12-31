// The relay takes seconds per name in a deletion event (production 2026-12-30:
// 50 names, 34 s), so a big one timed out half done.
import { expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ sent: [] as Array<{ id: string; tags: string[][] }>, timeouts: 0, seq: 0 }))
vi.mock('./authBridge', () => ({
  authPort: {
    isConnected: true,
    pubkey: 'me',
    createDeleteAuth: async () => 'x',
    signEvent: async (e: object) => ({ ...e, id: `id${++h.seq}` }),
    publishEvent: async (e: { id: string; tags: string[][] }) => {
      h.sent.push(e)
      if (h.timeouts > 0) { h.timeouts--; throw Object.assign(new Error('publish timed out'), { name: 'PublishTimeoutError' }) }
    },
  },
  getSigner: () => ({}),
}))
vi.mock('./blobUse', async (real) => ({
  ...(await real<object>()),
  hashesInUse: async () => ({ hashes: new Set(), plainIds: new Set(), sealed: false, unread: 0, unreadIds: [] }),
}))
vi.mock('./api', () => ({ API: { deleteFile: async () => {} } }))
vi.mock('./versioning', () => ({ Versioning: { getVersionHistory: async () => [] } }))

import { repeatOnTimeout } from './deletions'
import { deleteFolders, permanentDeleteFiles } from './operations'
import type { StashFile, StashFolder } from './types'

const names = () => h.sent.map((e) => e.tags.map((t) => t[1].split(':')[2]))
const reset = () => { h.sent.length = 0; h.timeouts = 0 }

it('Empty Trash sends at most five names at a time, all of them once', async () => {
  reset()
  const files = Array.from({ length: 12 }, (_, i) => ({ id: `f${i}`, sha256: i.toString(16).padStart(64, '0'), name: 'x' }) as StashFile)
  await permanentDeleteFiles(files)
  expect(names().map((n) => n.length)).toEqual([5, 5, 2])
  expect(names().flat()).toEqual(files.map((f) => f.id))
})

it('one that times out is sent again, the very same event', async () => {
  reset()
  h.timeouts = 1
  await permanentDeleteFiles([{ id: 'a', sha256: 'a'.repeat(64), name: 'x' } as StashFile])
  expect(h.sent.map((e) => e.id)).toEqual([h.sent[0].id, h.sent[0].id])
})

it('folders go deepest first, so one that stops halfway can be deleted again', async () => {
  reset()
  const folders = Array.from({ length: 7 }, (_, i) => ({ id: `d${i}`, name: 'x', parent_id: i ? `d${i - 1}` : '' }) as StashFolder)
  await deleteFolders(['d0'], { folders, files: [], unreadable: [] })
  expect(names()).toEqual([['d6', 'd5', 'd4', 'd3', 'd2'], ['d1', 'd0']])
})

it('gives up after three timeouts, and at once on any other failure', async () => {
  const late = vi.fn(async () => { throw Object.assign(new Error('late'), { name: 'PublishTimeoutError' }) })
  await expect(repeatOnTimeout(late)).rejects.toThrow('late')
  expect(late).toHaveBeenCalledTimes(3)
  const refused = vi.fn(async () => { throw new Error('blocked') })
  await expect(repeatOnTimeout(refused)).rejects.toThrow('blocked')
  expect(refused).toHaveBeenCalledTimes(1)
})
