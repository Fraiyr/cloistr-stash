// @vitest-environment jsdom
// Live 2026-12-30: the app said "Upload failed" and the unencrypted copy was
// public all the same. A failed publish takes its copy down, checks that it is
// gone, and otherwise says it may still be public until that is settled.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => {
  vi.stubGlobal('window', { __CLOISTR_CONFIG__: { blossomUrl: 'https://blobs.example', relayUrl: 'wss://r.example', discoveryUrl: 'https://discover.test.invalid', signerUrl: 'https://signer.test.invalid', environment: 'test' } })
  return {
    stored: new Set<string>(),
    uploads: 0,
    deletes: 0,
    deleteTakes: 0, // milliseconds
    lands: true, // the failing upload leaves its bytes behind
    fails: true,
    refuseDelete: false,
    alsoElsewhere: false, // somebody else published the same bytes
    checkStatus: 0, // answer the "is it served" check with this instead
    statusAfterUpload: 0, // the same, from the upload on
  }
})
vi.mock('./authBridge', () => ({
  authPort: { isConnected: true, pubkey: 'me', createUploadAuth: async () => 'x', createDeleteAuth: async () => 'x' },
  getSigner: () => ({}),
}))
vi.mock('./blobUse', async (real) => ({
  ...(await real<object>()),
  hashesInUse: async () => ({ hashes: new Set(), plainIds: new Set(), sealed: false, unread: 0, unreadIds: [] }),
}))
vi.mock('./api', () => ({
  API: {
    getDownloadURL: (sha: string) => `https://stash.example/${sha}`,
    uploadFile: async (b: Blob) => {
      h.uploads++
      h.checkStatus = h.statusAfterUpload
      const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', await b.arrayBuffer()))].map((x) => x.toString(16).padStart(2, '0')).join('')
      if (!h.fails || h.lands) h.stored.add(sha)
      if (h.fails) throw new Error('Upload failed')
      return { sha256: sha }
    },
    deleteFile: async (sha: string) => {
      h.deletes++
      if (h.deleteTakes) await new Promise((r) => setTimeout(r, h.deleteTakes))
      if (h.refuseDelete) throw new Error('Delete failed')
      if (!h.alsoElsewhere) h.stored.delete(sha)
    },
  },
}))

import { lookAtPublicCopy, MayBePublicError, PublishedBySomebodyElseError, publishPublicly, takeDownPublicCopy } from './publish'
import { askedOnce, beginPublicCopy, LANDING_WINDOW_MS, mayTakeDownUnasked, publicCopyFailed, settlePublicCopy, unsettledPublicCopies } from './publicCopies'

const KEY = 'cloistr-stash-unsettled-public-copies'
const MINUTE = 60_000

const file = { id: 'f1', name: 'secret name.txt', sha256: 'enc' } as never
const bytes = async () => new TextEncoder().encode('hello')
const publish = () => publishPublicly(file, bytes).catch((e: unknown) => e as Error)
let disk: Map<string, string>

beforeEach(() => {
  Object.assign(h, { uploads: 0, deletes: 0, deleteTakes: 0, lands: true, fails: true, refuseDelete: false, alsoElsewhere: false, checkStatus: 0, statusAfterUpload: 0 })
  h.stored.clear()
  disk = new Map()
  vi.stubGlobal('localStorage', { getItem: (k: string) => disk.get(k) ?? null, setItem: (k: string, v: string) => void disk.set(k, v) })
  disk.set('cloistr-stash-unsettled-public-copies', '[]')
  vi.stubGlobal('fetch', async (u: string) => new Response('', { status: h.checkStatus || (h.stored.has(u.split('/').pop()!) ? 200 : 404) }))
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

it('an upload that fails but landed is taken down, and it says nothing is public', async () => {
  const err = await publish()
  expect(err).not.toBeInstanceOf(MayBePublicError)
  expect((err as Error).message).toMatch(/Not published.*Upload failed.*left behind is taken down/)
  expect(h.stored.size).toBe(0)
  // Watched on, quietly: a second upload of it could still land.
  expect(await unsettledPublicCopies('me')).toMatchObject([{ failed: true, down: true }])
})

it.each([
  ['the delete is refused', () => { h.refuseDelete = true }],
  ['the check cannot be made', () => { h.statusAfterUpload = 503 }],
])('%s: it says the file may still be public, and that stays until it is taken down', async (_n, arrange) => {
  arrange()
  const err = await publish()
  expect(err).toBeInstanceOf(MayBePublicError)
  expect((err as Error).message).toMatch(/may still be public/)
  const [copy] = await unsettledPublicCopies('me')
  expect(copy.fileId).toBe('f1')
  expect(await unsettledPublicCopies('someone else')).toEqual([])
  expect([...disk.values()].join()).not.toContain('secret name')

  await expect(takeDownPublicCopy(copy)).rejects.toBeInstanceOf(MayBePublicError)
  h.refuseDelete = false
  h.checkStatus = 0
  expect(await takeDownPublicCopy(copy)).toBe('taken down')
  expect(h.stored.size).toBe(0)
})

it('publishing again after that settles it', async () => {
  h.refuseDelete = true
  await publish()
  h.fails = false
  expect(await publish()).toMatchObject({ url: expect.stringContaining('https://blobs.example/') })
  expect(await unsettledPublicCopies('me')).toEqual([])
})

it('a copy that was public before this attempt is not taken down by its failure', async () => {
  h.fails = false
  await publish()
  h.fails = true
  const err = await publish()
  expect((err as Error).message).toMatch(/already public/)
  expect(h.stored.size).toBe(1)
})

it('nothing is uploaded when it cannot be told whether a copy is already public', async () => {
  h.checkStatus = 503
  const err = await publish()
  expect((err as Error).message).toMatch(/Nothing was uploaded/)
  expect(h.uploads).toBe(0)
  expect(h.stored.size).toBe(0)
})

describe('"not there" is proof only once no upload can land any more', () => {
  const FRESH = { pubkey: 'me', sha256: 'c'.repeat(64), fileId: 'f1' }
  const failedNote = () => publicCopyFailed(beginPublicCopy(FRESH))

  it('a publish that failed with nothing there says it will look again, and keeps the note', async () => {
    h.lands = false
    const err = await publish()
    expect((err as Error).message).toMatch(/Not published: Upload failed\. We will check again that no public copy appears\./)
    expect(await unsettledPublicCopies('me')).toHaveLength(1)
  })

  it('one that lands 5 s later is found and taken down', async () => {
    vi.useFakeTimers()
    try {
      const note = failedNote()
      expect(await lookAtPublicCopy(note)).toBe('watched')
      vi.advanceTimersByTime(5000)
      h.stored.add(FRESH.sha256)
      expect(await lookAtPublicCopy(note)).toBe('watched')
      expect(h.stored.size).toBe(0)
      vi.advanceTimersByTime(LANDING_WINDOW_MS)
      expect(await lookAtPublicCopy((await unsettledPublicCopies('me'))[0])).toBe('settled')
      expect(await unsettledPublicCopies('me')).toEqual([])
    } finally {
      vi.useRealTimers()
    }
  })

  it('a long upload that fails after 20 minutes is watched from its failure on', async () => {
    vi.useFakeTimers()
    try {
      const begun = beginPublicCopy(FRESH)
      vi.advanceTimersByTime(20 * MINUTE)
      const note = publicCopyFailed(begun)
      expect(await lookAtPublicCopy(note)).toBe('watched')
      expect(await unsettledPublicCopies('me')).toHaveLength(1)
      vi.advanceTimersByTime(5000)
      h.stored.add(FRESH.sha256)
      await lookAtPublicCopy(note)
      expect(h.stored.size).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a closed tab during a long upload: counted from the first look that finds nobody uploading', async () => {
    vi.useFakeTimers()
    try {
      disk.set(KEY, JSON.stringify([{ ...FRESH, at: Date.now() - 25 * MINUTE }]))
      expect(await lookAtPublicCopy((await unsettledPublicCopies('me'))[0])).toBe('watched')
      vi.advanceTimersByTime(14 * MINUTE)
      expect(await lookAtPublicCopy((await unsettledPublicCopies('me'))[0])).toBe('watched')
      vi.advanceTimersByTime(2 * MINUTE)
      expect(await lookAtPublicCopy((await unsettledPublicCopies('me'))[0])).toBe('settled')
    } finally {
      vi.useRealTimers()
    }
  })

  it('published on purpose since: a failed note from another visit, or over a minute old, deletes nothing', async () => {
    h.stored.add(FRESH.sha256)
    disk.set(KEY, JSON.stringify([{ ...FRESH, at: Date.now() - 60 * MINUTE, failed: true }]))
    expect(await lookAtPublicCopy((await unsettledPublicCopies('me'))[0])).toBe('may be public')
    vi.useFakeTimers()
    try {
      const note = failedNote()
      vi.advanceTimersByTime(MINUTE + 1)
      expect(await lookAtPublicCopy(note)).toBe('may be public')
    } finally {
      vi.useRealTimers()
    }
    expect(h.stored.size).toBe(1)
  })

  it('a retry that has just begun is not taken down by a look', async () => {
    const note = failedNote()
    h.stored.add(FRESH.sha256)
    const retry = beginPublicCopy(FRESH)
    expect(await lookAtPublicCopy(note)).toBe('watched')
    expect(h.stored.size).toBe(1)
    settlePublicCopy(retry) // its upload ends
  })

  it('a quick retry that succeeds while a look waits for its answer is not taken down', async () => {
    const note = failedNote()
    let answer = () => {}
    vi.stubGlobal('fetch', () => new Promise((r) => (answer = () => r(new Response('', { status: 200 })))))
    const looking = lookAtPublicCopy(note)
    const retry = beginPublicCopy(FRESH) // the retry uploads and is published
    h.stored.add(FRESH.sha256)
    settlePublicCopy(retry)
    answer()
    await looking
    expect(h.stored.size).toBe(1)
  })

  // Live 2026-12-31: the notice looked at the moment the publish took its copy
  // down. Both asked for a delete, and the one that lost could fail.
  it('the publish and the notice take one copy down together, with one delete', async () => {
    const note = failedNote()
    h.stored.add(FRESH.sha256)
    h.deleteTakes = 30
    const [said, state] = await Promise.all([takeDownPublicCopy(note), lookAtPublicCopy(note)])
    expect([said, state, h.deletes]).toEqual(['taken down', 'watched', 1])
  })

  it('a take-down that fails late says nothing about the next attempt', () => {
    vi.useFakeTimers()
    try {
      const first = failedNote()
      vi.advanceTimersByTime(3000)
      const second = failedNote()
      askedOnce(first)
      expect(mayTakeDownUnasked(second)).toBe(true)
      askedOnce(second)
      expect(mayTakeDownUnasked(second)).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a closed tab: its fresh note stays, and what landed is not taken down unasked', async () => {
    disk.set('cloistr-stash-unsettled-public-copies', JSON.stringify([{ ...FRESH, at: Date.now() - 3000 }]))
    const [note] = await unsettledPublicCopies('me')
    expect(await lookAtPublicCopy(note)).toBe('watched')
    expect(await unsettledPublicCopies('me')).toHaveLength(1)
    h.stored.add(FRESH.sha256)
    expect(await lookAtPublicCopy(note)).toBe('may be public')
    expect(h.stored.size).toBe(1)
  })

  it('a second tab leaves alone what the first one is uploading', async () => {
    const name = `cloistr-stash-publishing:${FRESH.sha256}`
    disk.set('cloistr-stash-unsettled-public-copies', JSON.stringify([{ ...FRESH, at: Date.now() }]))
    vi.stubGlobal('navigator', { locks: { query: async () => ({ held: [{ name }] }) } })
    expect(await unsettledPublicCopies('me')).toEqual([])
    expect(disk.get('cloistr-stash-unsettled-public-copies')).toContain(FRESH.sha256)
    vi.stubGlobal('navigator', { locks: { query: async () => ({ held: [] }) } })
    expect(await unsettledPublicCopies('me')).toHaveLength(1)
    vi.stubGlobal('navigator', {}) // a browser without locks, as in the other tests
  })
})

it('somebody else published the same bytes: ours is gone, and it says so', async () => {
  h.alsoElsewhere = true
  expect(await publish()).toBeInstanceOf(PublishedBySomebodyElseError)
})

it('a look that hangs gives up', async () => {
  let signal: AbortSignal | undefined
  vi.stubGlobal('fetch', async (_u: string, o: RequestInit) => { signal = o.signal!; return new Response('', { status: 404 }) })
  await publish()
  expect(signal).toBeInstanceOf(AbortSignal)
})

it('a failed retry over an earlier copy that landed says it may be public, and leaves it', async () => {
  h.refuseDelete = true
  await publish() // fails, lands, cannot be taken down
  h.refuseDelete = false
  const err = await publish()
  expect(err).toBeInstanceOf(MayBePublicError)
  expect((err as Error).message).not.toMatch(/already public before/)
  expect(h.stored.size).toBe(1)
  expect(await lookAtPublicCopy((await unsettledPublicCopies('me'))[0])).toBe('may be public')
})
