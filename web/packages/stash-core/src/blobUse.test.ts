// cloistr-audit 2026-12-29: Stash deleted stored bytes that another of the
// owner's records still named. Two unencrypted files with the same contents
// have one hash, and so has the public copy of a file kept unencrypted. These
// run the real delete paths against a relay and a blob store held in memory.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { ME, relay, stored } = vi.hoisted(() => {
  vi.stubGlobal('window', { __CLOISTR_CONFIG__: { blossomUrl: 'https://blobs.example', relayUrl: 'wss://r.example', discoveryUrl: 'https://discover.test.invalid', signerUrl: 'https://signer.test.invalid', environment: 'test' } })
  return {
    ME: 'a'.repeat(64),
    relay: { events: [] as Array<Record<string, any>>, fail: null as Error | null, seq: 0,
      // How many kind 5s end half done: the first record it names goes, the kind 5 is not kept, the publish times out.
      halfDone: 0,
      halfDelete(e: Record<string, any>) {
        const d = e.tags[0][1].split(':')[2]
        this.events = this.events.filter((x) => !x.tags.some((t: string[]) => t[0] === 'd' && t[1] === d))
      },
    },
    stored: new Set<string>(),
  }
})

vi.mock('./authBridge', () => ({
  authPort: {
    isConnected: true,
    pubkey: ME,
    signEvent: async (e: object) => ({ ...e, id: (++relay.seq).toString(16).padStart(64, '0'), pubkey: ME, sig: '' }),
    publishEvent: async (e: Record<string, any>) => { if (e.kind === 5 && relay.halfDone > 0) { relay.halfDone--; relay.halfDelete(e); throw new Error('publish timed out') } relay.events.push({ id: (++relay.seq).toString(16).padStart(64, '0'), pubkey: ME, sig: '', ...e }) },
    createDeleteAuth: async () => 'Nostr x',
    createUploadAuth: async () => 'Nostr x',
  },
  getSigner: () => ({}),
}))

import { Keys } from './keys'
import { Relay, type SignedEvent } from './relay'
import { BlobUseUnknownError, MayBeUsedError, hashesInUse, signerAnswers } from './blobUse'
import { BlobDeleteError, permanentDeleteFile, permanentDeleteFiles } from './operations'
import { unpublish } from './publish'
import { folderQ, randomD, rootContainerKey, sealFileEvent, sealRing } from './sealed'
import type { StashFile } from './types'

const X = '1'.repeat(64)
const Y = '2'.repeat(64)
/** The bytes deleted with the server's own check skipped. */
const handled: string[] = []
const ROOT = new Uint8Array(32).fill(1)

/** An old-shape record on the relay, and the file as Stash lists it. */
function record(id: string, sha256: string, extra: string[][] = []): StashFile {
  relay.events.push({
    id: (++relay.seq).toString(16).padStart(64, '0'), pubkey: ME, sig: '', kind: 30078, created_at: 1_760_000_000 + relay.seq,
    tags: [['d', id], ['x', sha256], ...extra], content: JSON.stringify({ name: `${id}.txt` }),
  })
  return { id, sha256, name: `${id}.txt` } as StashFile
}

async function sealedRecord(id: string, sha256: string, inRing = true): Promise<void> {
  const root = await rootContainerKey(ROOT)
  const f = { id: id.padEnd(32, '0'), key: new Uint8Array(32).fill(9), d: randomD() }
  const put = (e: object) => relay.events.push({ ...e, id: (++relay.seq).toString(16).padStart(64, '0'), pubkey: ME, sig: '' })
  put(await sealRing({ folderKey: root, folderId: '', files: inRing ? [f] : [], folders: [], tombstones: [] }))
  put(await sealFileEvent({
    d: f.d, q: await folderQ(root, ''), fileKey: f.key,
    meta: { id: f.id, name: 'sealed', folderId: null, sha256, plaintextHash: Y, size: 1, encryptedSize: 2, mimeType: 'text/plain' },
  }))
}

beforeEach(() => {
  relay.events.length = 0
  relay.fail = null
  relay.halfDone = 0
  stored.clear()
  handled.length = 0
  stored.add(X).add(Y)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(Keys, 'getRootKey').mockResolvedValue(ROOT)
  vi.spyOn(Relay, 'query').mockImplementation(async (filters) => {
    if (relay.fail) throw relay.fail
    const f = filters[0] as { until?: number }
    return relay.events.filter((e) => f.until === undefined || e.created_at <= f.until) as unknown as SignedEvent[]
  })
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (init?.method === 'DELETE') {
      const sha = String(url).split('/').pop()!
      if ((init.headers as Record<string, string>)['X-Stash-Record-Handled']) handled.push(sha)
      stored.delete(sha)
    }
    return new Response('{}', { status: 200 })
  })
})
afterEach(() => vi.restoreAllMocks())

describe('permanent delete keeps bytes another record names', () => {
  it('two unencrypted files with the same contents: the other keeps its bytes, and the last one takes them', async () => {
    const one = record('one', X)
    const two = record('two', X)
    await permanentDeleteFile(one)
    expect(stored.has(X)).toBe(true)
    await permanentDeleteFile(two)
    expect(stored.has(X)).toBe(false)
  })

  it('a file in Trash still counts', async () => {
    const one = record('one', X)
    record('two', X, [['deleted_at', '1760000000']])
    await permanentDeleteFile(one)
    expect(stored.has(X)).toBe(true)
  })

  it('so does an earlier version of another file', async () => {
    const one = record('one', X)
    record('two', Y, [['v', X, '1', '1760000000', ME]])
    await permanentDeleteFile(one)
    expect(stored.has(X)).toBe(true)
  })

  it('and a sealed record', async () => {
    const one = record('one', X)
    await sealedRecord('5ea1ed', X)
    await permanentDeleteFile(one)
    expect(stored.has(X)).toBe(true)
  })

  it('and the second record of a file that is being sealed, though the list shows only one', async () => {
    const id = '5ea1ed'.padEnd(32, '0')
    record(id, X)
    await sealedRecord('5ea1ed', Y)
    const used = await hashesInUse()
    expect(used.hashes).toEqual(new Set([X, Y]))
    // Also when that file itself is left out of the check (a revoke).
    expect((await hashesInUse(undefined, id)).hashes.has(X)).toBe(true)
    expect(used.plainIds.has(id)).toBe(true)
  })

  it('Empty Trash: both of a pair go, a hash a live file names stays', async () => {
    const a = record('a', X)
    const b = record('b', X)
    const c = record('c', Y)
    record('live', Y)
    await permanentDeleteFiles([a, b, c])
    expect([...stored]).toEqual([Y])
  })
})

describe('a long Empty Trash reads the records again as it goes', () => {
  const sha = (n: number) => n.toString(16).padStart(64, '0')

  it('a record that appears midway keeps its bytes', async () => {
    const files = Array.from({ length: 30 }, (_, i) => record(`f${i}`, sha(i)))
    files.forEach((f) => stored.add(f.sha256))
    const real = globalThis.fetch
    let n = 0
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (++n === 10) record('late', sha(25))
      return real(url, init)
    })
    await permanentDeleteFiles(files)
    expect(files.filter((f) => stored.has(f.sha256)).map((f) => f.id)).toEqual(['f25'])
  })

  it('a read that fails midway keeps the rest, and names them', async () => {
    const files = Array.from({ length: 30 }, (_, i) => record(`f${i}`, sha(i)))
    files.forEach((f) => stored.add(f.sha256))
    const real = globalThis.fetch
    let n = 0
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (++n === 10) relay.fail = new Error('Subscription timeout')
      return real(url, init)
    })
    const err = await permanentDeleteFiles(files).catch((e: unknown) => e)
    expect((err as BlobDeleteError).sha256s).toHaveLength(10)
    expect(files.filter((f) => stored.has(f.sha256))).toHaveLength(10)
  })
})

describe('the file being revoked is left out of the check', () => {
  it('its own record does not count, another one does', async () => {
    record('one', X)
    expect((await hashesInUse(undefined, 'one')).hashes.has(X)).toBe(false)
    record('two', X)
    expect((await hashesInUse(undefined, 'one')).hashes.has(X)).toBe(true)
  })
})

// The record stays as well (spec R48): it used to go first, and the bytes were
// then left in storage with nothing naming them.
describe('records that cannot all be read stop a permanent delete of unencrypted data', () => {
  const listed = (id: string) => !relay.events.some((e) => e.kind === 5 && JSON.stringify(e.tags).includes(`:${id}"`))
  it('the relay read fails', async () => {
    const one = record('one', X)
    relay.fail = new Error('Subscription timeout')
    await expect(permanentDeleteFile(one)).rejects.toBeInstanceOf(BlobUseUnknownError)
    expect([stored.has(X), listed('one')]).toEqual([true, true])
  })

  it('a sealed file cannot be opened, for a file stored unencrypted', async () => {
    const one = record('one', X)
    await sealedRecord('5ea1ed', X, false)
    await expect(permanentDeleteFile(one)).rejects.toBeInstanceOf(MayBeUsedError)
    expect([stored.has(X), listed('one')]).toEqual([true, true])
  })

  it('the root key is unavailable and there are sealed files', async () => {
    const one = record('one', X)
    await sealedRecord('5ea1ed', X)
    vi.mocked(Keys.getRootKey).mockRejectedValue(new Error('signer down'))
    await expect(permanentDeleteFile(one)).rejects.toBeInstanceOf(MayBeUsedError)
    expect([stored.has(X), listed('one')]).toEqual([true, true])
  })

  it('goes on only for the files the person was told of, in Empty Trash and Unpublish too', async () => {
    const dOf = () => relay.events.filter((e) => e.kind === 30078 && e.tags.some((t: string[]) => t[0] === 'q')).map((e) => e.tags.find((t: string[]) => t[0] === 'd')![1] as string)
    await sealedRecord('5ea1ed', Y, false)
    const [first] = dOf()
    await sealedRecord('5ea1ee', Y, false)
    const one = record('one', X)
    for (const go of [() => permanentDeleteFile(one, { agreed: [first] }), () => permanentDeleteFiles([one], { agreed: [first] })]) {
      await expect(go()).rejects.toMatchObject({ name: 'MayBeUsedError', unread: 2 })
      expect([stored.has(X), listed('one')]).toEqual([true, true])
    }
    const agreed = dOf()
    await permanentDeleteFile(one, { agreed })
    expect([stored.has(X), listed('one')]).toEqual([false, false])
    stored.add(X)
    await permanentDeleteFiles([record('two', X)], { agreed })
    expect(stored.has(X)).toBe(false)
    stored.add(X)
    await expect(unpublish(X, { agreed: [first] })).rejects.toMatchObject({ name: 'MayBeUsedError', unread: 2 })
    expect(stored.has(X)).toBe(true)
    await unpublish(X, { agreed })
    expect(stored.has(X)).toBe(false)
  })
})

describe('signerAnswers', () => {
  it('only when the root key is there and what it encrypts comes back', async () => {
    const enc = vi.spyOn(Keys, 'selfEncrypt').mockImplementation(async (_p, t) => `e:${t}`)
    vi.spyOn(Keys, 'selfDecrypt').mockImplementation(async (_p, c) => c.slice(2))
    expect(await signerAnswers()).toBe(true)
    enc.mockRejectedValueOnce(new Error('refused'))
    expect(await signerAnswers()).toBe(false)
    vi.mocked(Keys.getRootKey).mockRejectedValueOnce(new Error('down'))
    expect(await signerAnswers()).toBe(false)
  })
})

describe('a kind 5 that ends half done', () => {
  it('Empty Trash reads back what is left and goes on with it', async () => {
    relay.halfDone = 2
    await permanentDeleteFiles([record('a', X), record('b', Y), record('c', X)])
    expect([...stored]).toEqual([])
    expect(relay.events.at(-1)!.tags).toEqual([['a', `30078:${ME}:c`]])
  })

  it('records that never go keep their bytes, the others lose theirs, and it is an error', async () => {
    const files = [record('a', X), record('b', Y)]
    relay.halfDone = 99
    relay.halfDelete = (e) => { if (e.tags.length > 1) relay.events = relay.events.filter((x) => x.tags[0][1] !== 'a') }
    await expect(permanentDeleteFiles(files)).rejects.toThrow('publish timed out')
    expect([...stored]).toEqual([Y])
  })
})

describe('an encrypted file has bytes no other file can have', () => {
  it('goes even when another record cannot be opened', async () => {
    const one = { ...record('one', X), encrypted: true } as StashFile
    await sealedRecord('5ea1ed', Y, false)
    await permanentDeleteFile(one)
    expect(stored.has(X)).toBe(false)
  })
})

it('bytes that are already gone count as deleted', async () => {
  vi.stubGlobal('fetch', async () => new Response('gone', { status: 404 }))
  await expect(permanentDeleteFile(record('one', X))).resolves.toBeUndefined()
  vi.stubGlobal('fetch', async () => new Response('404 page not found', { status: 502 }))
  await expect(permanentDeleteFile(record('two', X))).rejects.toBeInstanceOf(BlobDeleteError)
})

describe("the server's own check is skipped only in a sealed drive", () => {
  it('an old-shape drive leaves it on, for a permanent delete and for Unpublish', async () => {
    await permanentDeleteFile(record('one', X))
    await unpublish(Y)
    expect([...stored]).toEqual([])
    expect(handled).toEqual([])
  })

  it('a sealed drive skips it: the server cannot read those records', async () => {
    const one = record('one', X)
    await sealedRecord('5ea1ed', '3'.repeat(64))
    await permanentDeleteFile(one)
    await unpublish(Y)
    expect(handled).toEqual([X, Y])
  })
})

describe('unpublish', () => {
  it('never deletes the original of a file kept unencrypted, and says the link still works', async () => {
    record('one', X)
    await expect(unpublish(X)).rejects.toThrow(/stored unencrypted.*can still open it/)
    expect(stored.has(X)).toBe(true)
  })

  it('removes nothing when the records cannot be read', async () => {
    relay.fail = new Error('Subscription timeout')
    await expect(unpublish(X)).rejects.toThrow(/Nothing was removed/)
    expect(stored.has(X)).toBe(true)
  })

  it('removes nothing when one of the files cannot be opened, and says so', async () => {
    await sealedRecord('5ea1ed', Y, false)
    await expect(unpublish(X)).rejects.toThrow(/Nothing was removed.*1 of your files cannot be opened/)
    expect(stored.has(X)).toBe(true)
  })

  it('removes a public copy no record names', async () => {
    record('one', Y)
    await unpublish(X)
    expect([...stored]).toEqual([Y])
  })
})

// The server refuses with 409 "cannot_tell" when the drive has sealed records,
// which it cannot read. The app may not know of one yet, sealed on another
// device a moment ago; then it reads everything itself and asks again.
describe('the server cannot tell whether the bytes are in use', () => {
  let asked: number
  let onRefusal: () => Promise<void> | void
  beforeEach(() => {
    asked = 0
    onRefusal = () => {}
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method !== 'DELETE') return new Response('{}')
      asked++
      if (!(init.headers as Record<string, string>)['X-Stash-Record-Handled']) {
        await onRefusal()
        return new Response(JSON.stringify({ error: 'cannot_tell', message: 'Your Stash hides which files it holds.' }), { status: 409 })
      }
      stored.delete(String(url).split('/').pop()!)
      return new Response('{}')
    })
  })

  it.each([
    ['a permanent delete', () => permanentDeleteFile(record('one', X))],
    ['Unpublish', () => unpublish(X)],
  ])('%s: reads every record again, then says that it has', async (_n, go) => {
    onRefusal = () => sealedRecord('5ea1ed', Y)
    await go()
    expect([stored.has(X), asked]).toEqual([false, 2])
  })
  it('a record found on the second look keeps the bytes', async () => {
    onRefusal = () => sealedRecord('5ea1ed', X)
    await permanentDeleteFile(record('one', X))
    expect([stored.has(X), asked]).toEqual([true, 1])
    stored.add(X)
    await expect(unpublish(X)).rejects.toThrow(/Not unpublished/)
    expect(stored.has(X)).toBe(true)
  })
  it('so does one that cannot be opened', async () => {
    onRefusal = () => sealedRecord('5ea1ed', Y, false)
    await expect(unpublish(X)).rejects.toMatchObject({ name: 'MayBeUsedError', unread: 1 })
    expect([stored.has(X), asked]).toEqual([true, 1])
  })
  // The server refused because it saw a sealed record; a read without any is behind.
  it('a second look that finds no sealed record at all is not believed', async () => {
    const one = record('one', X)
    await expect(unpublish(Y)).rejects.toThrow(/Could not check whether another file uses this data/)
    expect([stored.has(Y), asked]).toEqual([true, 1])
    asked = 0
    await permanentDeleteFile(one).catch(() => {})
    expect([stored.has(X), asked]).toEqual([true, 1])
  })
  it('any other refusal is not asked again, and is said in words', async () => {
    vi.stubGlobal('fetch', async (_u: string, init?: RequestInit) => {
      if (init?.method === 'DELETE') asked++
      return new Response(JSON.stringify({ error: 'listed_in_stash', message: 'Stash still lists this file.' }), { status: 409 })
    })
    const err = (await unpublish(X).catch((e: unknown) => e)) as Error & { code?: string }
    expect([err.message, err.code, asked]).toEqual(['Stash still lists this file.', 'listed_in_stash', 1])
  })
})
