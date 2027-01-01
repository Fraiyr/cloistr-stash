// cloistr-audit on !238: an account switch stops a revoke-and-re-encrypt
// partway, which is the safe direction, but nothing said so. Once the new copy
// is published and before the old blob is gone, people the file was shared
// with can still open the old copy, so a half-done revoke must never read as
// done. The revoke now throws RevokeIncompleteError naming how far it got,
// keeps that record, and Sharing.retryRevoke finishes it, only for the account
// that started it.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const { ME, OTHER, acct, published, calls, gate, holdAt, relay, drive } = vi.hoisted(() => ({
  ME: '4d4b6cd1361032ca9bd2aeb9d900aa4d45d9ead80ac9423374c451a7254d0766',
  OTHER: 'b'.repeat(64),
  acct: {
    pubkey: '4d4b6cd1361032ca9bd2aeb9d900aa4d45d9ead80ac9423374c451a7254d0766',
  },
  published: [] as Array<{ kind: number; by: string; a: string[]; tags?: string[][]; content?: string }>,
  calls: {
    upload: 0,
    del: 0,
    notices: 0,
    deleted: [] as string[],
    sealedDeleted: [] as string[],
  },
  // What the relay holds, by event id; `metadata` makes the new record's publish
  // fail after landing ('lost') or without landing ('dropped').
  relay: {
    events: new Map<string, { id: string; kind: number; pubkey?: string; created_at?: number; tags?: string[][] }>(),
    n: 0,
    metadata: 'ok' as 'ok' | 'lost' | 'dropped' | 'not-kept',
  },
  drive: {
    sealed: false,
    fileKey: null as Uint8Array | null,
    added: [] as Array<{ id: string; name: string; folderId: string | null }>,
    // Makes the sealed add throw before it signs anything, as wrapForOwner does on an account switch.
    failBeforeSign: null as Error | null,
  },
  holdAt: { step: 'upload' as 'upload' | 'delete' | 'notice' | 'record' },
  // The first Blossom auth signature waits here, as a NIP-46 round trip does.
  gate: {
    held: null as Promise<void> | null,
    release: () => {},
    signed: false,
  },
}))

async function signBlossom() {
  if (gate.held && !gate.signed) {
    gate.signed = true
    await gate.held
  }
  return 'Nostr x'
}

const signer = {
  getPublicKey: async () => acct.pubkey,
  nip44Encrypt: async (_pk: string, pt: string) => `nip44:${pt}`,
  nip44Decrypt: async (_pk: string, ct: string) => ct.replace('nip44:', ''),
}

vi.mock('./relay', () => ({
  Relay: {
    subscribe: async () => [],
    query: async (filters: Array<{ kinds: number[]; authors: string[]; '#d': string[] }>) =>
      [...relay.events.values()].filter((e) =>
        filters.some(
          (f) => f.kinds.includes(e.kind) && f.authors.includes(e.pubkey!) && e.tags!.some((t) => t[0] === 'd' && f['#d'].includes(t[1])),
        ),
      ),
  },
}))
vi.mock('./authBridge', () => ({
  authPort: {
    isConnected: true,
    get pubkey() {
      return acct.pubkey
    },
    createUploadAuth: async () => (holdAt.step === 'upload' ? signBlossom() : 'Nostr x'),
    createDeleteAuth: async () => 'Nostr x',
    signEvent: async (e: { kind: number; tags?: string[][] }) => {
      // The revoke signs its blob removal (24242) here, then the share-record
      // removals (5 naming 30080), then the old file record's removal (5 naming 30078).
      const names = (k: string) => (e.tags ?? []).some((t) => t[0] === 'a' && t[1].startsWith(k))
      if (
        (holdAt.step === 'delete' && e.kind === 24242) ||
        (holdAt.step === 'notice' && e.kind === 5 && names('30080:')) ||
        (holdAt.step === 'record' && e.kind === 5 && names('30078:'))
      )
        await signBlossom()
      return { ...e, id: `id-${++relay.n}`, sig: 'sig', pubkey: acct.pubkey }
    },
    publishEvent: async (e: { id: string; kind: number; tags?: string[][] }) => {
      if (e.kind === 30078 && relay.metadata === 'dropped') throw new Error('publish timed out')
      // 'not-kept': the relay says yes and does not have it afterwards.
      if (!(e.kind === 30078 && relay.metadata === 'not-kept')) relay.events.set(e.id, e)
      if (e.kind === 30078 && relay.metadata === 'lost') throw new Error('publish timed out')
      const a = (e.tags ?? []).filter((t) => t[0] === 'a').map((t) => t[1])
      if (e.kind === 5 && a.some((x) => x.startsWith('30080:'))) calls.notices++
      published.push({
        kind: e.kind,
        by: acct.pubkey,
        a,
        tags: e.tags ?? [],
        content: (e as { content?: string }).content,
      })
    },
  },
  getSigner: () => signer,
}))
// Off: every upload is taken. On: a real store, which can fail.
const server = vi.hoisted(() => ({ on: false, lies: false, last: '', keep: (_b: Uint8Array): Promise<{ sha256: string }> => Promise.reject(new Error('off')) }))
vi.mock('./api', () => ({
  API: {
    uploadFile: async (b: Blob) => {
      calls.upload++
      if (server.on) return server.keep(new Uint8Array(await b.arrayBuffer()))
      server.last = await Crypto.hash(new Uint8Array(await b.arrayBuffer()))
      return { sha256: server.lies ? 'f'.repeat(64) : server.last }
    },
    deleteFile: async (sha: string) => {
      if (gone.on) throw Object.assign(new Error('gone'), { status: 404 })
      calls.deleted.push(sha)
      calls.del++
      return {}
    },
    getDownloadURL: (sha: string) => `https://blossom.test/${sha}`,
  },
}))
vi.mock('./search', () => ({ Search: { indexFile: async () => {} } }))
// Blobs another record names; 'unreadable' makes the check itself fail.
const others = vi.hoisted(() => ({ inUse: [] as string[], stored: [] as string[], unreadable: false, unread: 0, newGone: false }))
vi.mock('./blobUse', async (real) => ({
  ...(await real<object>()),
  hashesInUse: async (_fence: unknown, except: string) => {
    if (others.unreadable) throw new Error('could not check')
    expect(except).toBe('file-1')
    return { hashes: new Set([...others.inUse, ...others.stored, ...(others.newGone ? [] : [server.last])]), plainIds: new Set(), sealed: false, unread: others.unread, unreadIds: ['u1', 'u2', 'u3'].slice(0, others.unread) }
  },
}))
vi.mock('./sealedDrive', () => ({
  // The drive is loaded, as for any file on the screen.
  sealedFileKey: (f: { sealed?: boolean }) => (f.sealed ? drive.fileKey?.slice() : undefined),
  writesSealed: async () => drive.sealed,
  writeContext: async () => ({}),
}))
vi.mock('./driveWrite', () => ({
  // As the real one: the sealed file event (kind 30078, no plaintext tags), then the ring.
  addFile: async (
    ctx: { publish: (e: unknown) => Promise<unknown> },
    args: { meta: { id: string; name: string; folderId: string | null } },
  ) => {
    if (drive.failBeforeSign) throw drive.failBeforeSign
    drive.added.push(args.meta)
    await ctx.publish({
      kind: 30078,
      created_at: 1,
      tags: [
        ['d', `d-${args.meta.id}`],
        ['q', 'q'],
      ],
      content: 'sealed',
    })
    await ctx.publish({ kind: 30079, created_at: 1, tags: [['d', 'ring']], content: 'ring' })
    return { d: `d-${args.meta.id}`, id: args.meta.id, key: new Uint8Array(32) }
  },
  deleteFile: async (_ctx: unknown, ref: { d: string }) => {
    calls.sealedDeleted.push(ref.d)
  },
}))
const history = vi.hoisted(() => ({ versions: [] as Array<{ sha256: string }> }))
const gone = vi.hoisted(() => ({ on: false }))
vi.mock('./versioning', () => ({
  Versioning: { getVersionHistory: async () => history.versions },
}))

import { Keys, AccountChangedError } from './keys'
import type { AuthPort } from './keys'
import { Crypto } from './crypto'
import { InMemoryKeyStorage } from './key-storage'
import { Sharing, RevokeIncompleteError } from './sharing'

const settle = () => new Promise((r) => setTimeout(r, 20))
const OLD = 'a'.repeat(64)
const FILE = {
  id: 'file-1',
  pubkey: '4d4b6cd1361032ca9bd2aeb9d900aa4d45d9ead80ac9423374c451a7254d0766',
  file_id: 'file-1',
  sha256: OLD,
  name: 'r.txt',
} as never

function setAccount(pk: string) {
  Keys.clearCache()
  acct.pubkey = pk
  Keys.userPubkey = pk
}

/** Start a revoke, switch account at `step`, then let that signature return. */
async function revokeSwitchingAt(step: 'upload' | 'delete' | 'notice' | 'record', file = FILE): Promise<unknown> {
  holdAt.step = step
  gate.held = new Promise<void>((r) => (gate.release = r))
  gate.signed = false
  const run = Sharing.revokeAndReencryptFile(file).catch((e: unknown) => e)
  for (let i = 0; i < 50 && !gate.signed; i++) await settle()
  expect(gate.signed).toBe(true)
  setAccount(OTHER)
  gate.release()
  const out = await run
  await settle()
  holdAt.step = 'upload'
  gate.held = null
  return out
}

beforeEach(async () => {
  await Crypto.init()
  Keys.setStorage(new InMemoryKeyStorage())
  const auth: AuthPort = {
    isConnected: true,
    nip04Encrypt: vi.fn(async (_pk, pt) => `nip04:${pt}`),
    nip04Decrypt: vi.fn(async (_pk, ct) => ct.replace('nip04:', '')),
    nip44Encrypt: vi.fn(async (_pk, pt) => `nip44:${pt}`),
    nip44Decrypt: vi.fn(async (_pk, ct) => ct.replace('nip44:', '')),
    createRootKeyEvent: vi.fn(),
    publishEvent: vi.fn(),
  }
  Keys.configure({ auth })
  Keys.nip44Writes = true
  setAccount(ME)
  Keys.keyCache.clear()
  await Keys.storeEncryptedKey('root', Crypto.generateKey(), null)
  const key = await Keys.getFileKey(null, 'file-1')
  drive.fileKey = key.slice()
  const blob = await Crypto.encryptFile(new Uint8Array([7, 7, 7]), key)
  vi.stubGlobal('fetch', async () => new Response(blob as BodyInit))
  vi.spyOn(Sharing, 'listOutgoingSharesForFile').mockResolvedValue([{ id: 'share-1' }] as never)
  published.length = 0
  relay.events.clear()
  relay.metadata = 'ok'
  drive.sealed = false
  drive.added.length = 0
  drive.failBeforeSign = null
  Object.assign(calls, {
    upload: 0,
    del: 0,
    notices: 0,
    deleted: [],
    sealedDeleted: [],
  })
  gate.held = null
  gate.signed = false
  Sharing.clearPendingRevoke('file-1')
  others.inUse = []
  others.unreadable = false
  others.unread = 0
  others.newGone = false
  history.versions = []
  gone.on = false
  server.lies = false
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  Keys.clearCache()
  Keys.storage = null
})

describe('a revoke and the copy it uploads', () => {
  it('stored under another hash than ours: stops, and the old copy stays', async () => {
    server.lies = true
    const err = (await Sharing.revokeAndReencryptFile(FILE).catch((e: unknown) => e)) as Error
    expect(err.message).toMatch(/stored something else/)
    expect([calls.deleted, published]).toEqual([[], []])
  })
})

describe('a revoke never deletes bytes another record names', () => {
  it.each([
    ['another record names them', () => { others.inUse = [OLD] }, /another file/],
    ['the records cannot be read', () => { others.unreadable = true }, /could not check/],
  ])('%s: stops as unfinished with the old copy kept, and Retry finishes it', async (_name, arrange, why) => {
    arrange()
    const out = await Sharing.revokeAndReencryptFile(FILE).catch((e: unknown) => e)
    expect(out).toBeInstanceOf(RevokeIncompleteError)
    expect((out as Error).message).toMatch(why)
    expect((out as RevokeIncompleteError).pending.stage).toBe('old-copy-remains')
    expect(calls.deleted).toEqual([])

    others.inUse = []
    others.unreadable = false
    await Sharing.retryRevoke(FILE)
    expect(calls.deleted).toEqual([OLD])
    expect(Sharing.pendingRevoke('file-1')).toBeNull()
  })
})

describe('a revoke and what it leaves of the old file', () => {
  const V1 = '1'.repeat(64)
  const V2 = '2'.repeat(64)
  const versioned = { ...(FILE as object), versions: [{ sha256: V1, version: 1 }], tags: ['tax', 'work'] } as never

  it('earlier versions are counted for the question, and their bytes go before the old copy', async () => {
    history.versions = [{ sha256: V2 }, { sha256: V1 }]
    expect((await Sharing.earlierVersions(versioned)).sort()).toEqual([V1, V2])
    await Sharing.revokeAndReencryptFile(versioned)
    expect(calls.deleted.slice(0, -1).sort()).toEqual([V1, V2])
    expect(calls.deleted.at(-1)).toBe(OLD)
  })

  it('a version another file uses is kept', async () => {
    others.inUse = [V1]
    await Sharing.revokeAndReencryptFile(versioned)
    expect(calls.deleted).toEqual([OLD])
  })

  it('tags are carried over to the new copy', async () => {
    await Sharing.revokeAndReencryptFile(versioned)
    const rec = published.find((e) => e.kind === 30078)!
    expect(rec.tags!.filter((t) => t[0] === 't').map((t) => t[1])).toEqual(['tax', 'work'])
  })

  it('a file that cannot be opened stops it only when the old copy is stored unencrypted', async () => {
    others.unread = 1
    const plain = { ...(FILE as object), encrypted: false, encryption: undefined } as never
    const out = await Sharing.revokeAndReencryptFile(plain).catch((e: unknown) => e)
    expect(out).toBeInstanceOf(RevokeIncompleteError)
    expect(calls.deleted).toEqual([])
    Sharing.clearPendingRevoke('file-1')
    await Sharing.revokeAndReencryptFile({ ...(FILE as object), encrypted: true } as never)
    expect(calls.deleted).toEqual([OLD])
  })

  it('bytes already gone (a delete whose answer was lost) finish it', async () => {
    gone.on = true
    await Sharing.revokeAndReencryptFile(FILE)
    expect(Sharing.pendingRevoke('file-1')).toBeNull()
  })

  it('a page that only says "not found" is a failure, not a delete', async () => {
    const { API } = await import('./api')
    vi.spyOn(API, 'deleteFile').mockRejectedValue(Object.assign(new Error('404 page not found'), { status: 502 }))
    const out = await Sharing.revokeAndReencryptFile(FILE).catch((e: unknown) => e)
    expect((out as RevokeIncompleteError).pending.stage).toBe('old-copy-remains')
  })

  it('a tab closed at any step after the new record is signed still has it to finish', async () => {
    const { API } = await import('./api')
    const { authPort } = await import('./authBridge')
    const seen: Array<string | undefined> = []
    const note = () => seen.push(Sharing.pendingRevoke('file-1')?.stage)
    const publish = authPort.publishEvent.bind(authPort)
    vi.spyOn(authPort, 'publishEvent').mockImplementation(async (e) => (note(), publish(e)))
    const del = API.deleteFile.bind(API)
    vi.spyOn(API, 'deleteFile').mockImplementation(async (...a: Parameters<typeof del>) => (note(), del(...a)))
    await Sharing.revokeAndReencryptFile(FILE)
    // New record, old bytes, share withdrawal, old record.
    expect(seen).toEqual(['old-copy-remains', 'old-copy-remains', 'share-notices', 'old-record'])
    expect(Sharing.pendingRevoke('file-1')).toBeNull()
  })

  it.each([
    ['its record is gone', () => { others.newGone = true }],
    ['its bytes are gone', () => { vi.stubGlobal('fetch', async () => new Response('', { status: 404 })) }],
  ])('the new copy deleted before Retry (%s): the old one is kept, and Retry starts over', async (_n, lose) => {
    relay.metadata = 'lost'
    await Sharing.revokeAndReencryptFile(FILE).catch(() => {})
    relay.metadata = 'ok'
    lose()
    const out = await Sharing.retryRevoke(FILE).catch((e: unknown) => e)
    expect((out as Error).message).toMatch(/old one was kept/)
    expect(calls.deleted).toEqual([])
    expect(Sharing.pendingRevoke('file-1')).toMatchObject({ stage: 'not-started', oldSha256: OLD })
  })

  it('the new record renamed before Retry: the newer one counts, nothing is published again', async () => {
    relay.metadata = 'lost'
    const out = (await Sharing.revokeAndReencryptFile(FILE).catch((e: unknown) => e)) as RevokeIncompleteError
    relay.metadata = 'ok'
    const ev = out.pending.newEvent!
    relay.events.delete(ev.id)
    relay.events.set('renamed', { ...ev, id: 'renamed', created_at: ev.created_at + 5 })
    const before = published.length
    await Sharing.retryRevoke(FILE)
    expect(published.slice(before).filter((e) => e.kind === 30078)).toEqual([])
    expect(calls.deleted).toEqual([OLD])
    expect(Sharing.pendingRevoke('file-1')).toBeNull()
  })
})

describe('a revoke stopped by an account switch is reported, kept, and finished on retry', () => {
  it('stopped before the new copy is published: nothing changed, retry runs it again', async () => {
    const out = await revokeSwitchingAt('upload')
    expect(out).toBeInstanceOf(RevokeIncompleteError)
    expect((out as RevokeIncompleteError).pending.stage).toBe('not-started')
    expect(Sharing.pendingRevoke('file-1')?.stage).toBe('not-started')
    expect(calls.del).toBe(0)

    setAccount(ME)
    await Sharing.retryRevoke(FILE)
    expect(calls.deleted).toEqual([OLD])
    expect(Sharing.pendingRevoke('file-1')).toBeNull()
  })

  it('stopped with the old copy still stored: reported as such, retry removes it without re-encrypting again', async () => {
    const out = await revokeSwitchingAt('delete')
    expect(out).toBeInstanceOf(RevokeIncompleteError)
    const pending = (out as RevokeIncompleteError).pending
    expect(pending).toMatchObject({
      stage: 'old-copy-remains',
      pubkey: ME,
      fileId: 'file-1',
      oldSha256: OLD,
    })
    expect(calls.del).toBe(0)
    expect(Sharing.pendingRevoke('file-1')).toEqual(pending)

    setAccount(ME)
    const uploadsBefore = calls.upload
    const result = await Sharing.retryRevoke(FILE)
    expect(calls.upload).toBe(uploadsBefore)
    expect(calls.deleted).toEqual([OLD])
    expect(calls.notices).toBe(1)
    expect(result.newFileId).toBe(pending.newFileId)
    expect(Sharing.pendingRevoke('file-1')).toBeNull()
  })

  it('stopped while withdrawing share records: not reported as done, retry withdraws them', async () => {
    const out = await revokeSwitchingAt('notice')
    expect(out).toBeInstanceOf(RevokeIncompleteError)
    expect((out as RevokeIncompleteError).pending.stage).toBe('share-notices')
    expect(calls.deleted).toEqual([OLD])
    expect(calls.notices).toBe(0)

    setAccount(ME)
    await Sharing.retryRevoke(FILE)
    expect(calls.notices).toBe(1)
    expect(calls.deleted).toEqual([OLD])
    expect(Sharing.pendingRevoke('file-1')).toBeNull()
  })

  it('a retry under a different account is refused and sends nothing', async () => {
    await revokeSwitchingAt('delete')
    const sent = { ...calls }
    await expect(Sharing.retryRevoke(FILE)).rejects.toThrow(/account/i)
    expect(calls.del).toBe(sent.del)
    expect(calls.upload).toBe(sent.upload)
    expect(Sharing.pendingRevoke('file-1')?.stage).toBe('old-copy-remains')
  })
})

// Orchestrator ruling on !239: a finished revoke left the OLD file's metadata
// record (kind 30078 under the old file id) listed beside the new copy, naming
// a blob that is gone. Withdrawing it is now the last stage of the revoke, so a
// stop there is reported and retried like the others.
const RECORD = `30078:${ME}:file-1`
const recordDeletions = () => published.filter((e) => e.kind === 5 && e.a.includes(RECORD))

describe('a finished revoke withdraws the old file record', () => {
  it('a completed revoke publishes a deletion of the old record, under the starting account', async () => {
    await Sharing.revokeAndReencryptFile(FILE)
    expect(recordDeletions().map(({ kind, by, a }) => ({ kind, by, a }))).toEqual([{ kind: 5, by: ME, a: [RECORD] }])
    expect(Sharing.pendingRevoke('file-1')).toBeNull()
  })

  it('the new copy is never named in the deletion', async () => {
    const result = await Sharing.revokeAndReencryptFile(FILE)
    expect(published.some((e) => e.kind === 5 && e.a.some((a) => a.endsWith(`:${result.newFileId}`)))).toBe(false)
  })

  it('a sealed old file is removed through the sealed delete, by its d', async () => {
    const sealed = {
      ...(FILE as object),
      sealed: true,
      d: 'sealed-d-1',
      folder_id: null,
    } as never
    await Sharing.revokeAndReencryptFile(sealed)
    expect(calls.sealedDeleted).toEqual(['sealed-d-1'])
    expect(recordDeletions()).toEqual([])
  })

  it('stopped while withdrawing the old record: reported, kept, and finished on retry', async () => {
    const out = await revokeSwitchingAt('record')
    expect(out).toBeInstanceOf(RevokeIncompleteError)
    expect((out as RevokeIncompleteError).pending.stage).toBe('old-record')
    expect(calls.deleted).toEqual([OLD])
    expect(calls.notices).toBe(1)
    expect(recordDeletions()).toEqual([])
    expect(Sharing.pendingRevoke('file-1')?.stage).toBe('old-record')

    setAccount(ME)
    await Sharing.retryRevoke(FILE)
    expect(recordDeletions().map(({ kind, by, a }) => ({ kind, by, a }))).toEqual([{ kind: 5, by: ME, a: [RECORD] }])
    expect(calls.notices).toBe(1)
    expect(Sharing.pendingRevoke('file-1')).toBeNull()
  })

  it('a relay failure on the old record is reported and retryable, not swallowed', async () => {
    const real = (await import('./authBridge')).authPort.publishEvent
    const spy = vi
      .spyOn((await import('./authBridge')).authPort, 'publishEvent')
      .mockImplementation(async (event: unknown) => {
        const e = event as { kind: number; tags?: string[][] }
        if (e.kind === 5 && (e.tags ?? []).some((t) => t[1] === RECORD)) throw new Error('relay rejected')
        return real(e as never)
      })
    await expect(Sharing.revokeAndReencryptFile(FILE)).rejects.toBeInstanceOf(RevokeIncompleteError)
    expect(Sharing.pendingRevoke('file-1')?.stage).toBe('old-record')
    spy.mockRestore()

    await Sharing.retryRevoke(FILE)
    expect(recordDeletions().map(({ kind, by, a }) => ({ kind, by, a }))).toEqual([{ kind: 5, by: ME, a: [RECORD] }])
    expect(Sharing.pendingRevoke('file-1')).toBeNull()
  })
})

// cloistr-audit on !239: a publish of the new copy's record that lands but whose
// answer is lost threw with no record kept, so the owner's next revoke made a
// second copy. Now it is kept as 'old-copy-remains' with the signed record, and
// a retry asks the relay for that record before publishing it again. The old
// blob is never removed until the new record is known to be on the relay.
const newRecords = () => published.filter((e) => e.kind === 30078)

describe('a lost answer on the new record publish', () => {
  it('landed: kept as unfinished, retry finds it and does not publish a second copy', async () => {
    relay.metadata = 'lost'
    const out = await Sharing.revokeAndReencryptFile(FILE).catch((e: unknown) => e)
    expect(out).toBeInstanceOf(RevokeIncompleteError)
    const pending = (out as RevokeIncompleteError).pending
    expect(pending.stage).toBe('old-copy-remains')
    expect(pending.newEvent?.kind).toBe(30078)
    expect(relay.events.has(pending.newEvent!.id)).toBe(true)
    expect(calls.del).toBe(0)

    relay.metadata = 'ok'
    const uploads = calls.upload
    const result = await Sharing.retryRevoke(FILE)
    expect(newRecords()).toHaveLength(0)
    expect(calls.upload).toBe(uploads)
    expect(calls.deleted).toEqual([OLD])
    expect(result.newFileId).toBe(pending.newFileId)
    expect(Sharing.pendingRevoke('file-1')).toBeNull()
  })

  it('never landed: retry publishes that same record once, then finishes', async () => {
    relay.metadata = 'dropped'
    const out = await Sharing.revokeAndReencryptFile(FILE).catch((e: unknown) => e)
    expect(out).toBeInstanceOf(RevokeIncompleteError)
    const id = (out as RevokeIncompleteError).pending.newEvent!.id
    expect(relay.events.has(id)).toBe(false)
    expect(calls.del).toBe(0)

    relay.metadata = 'ok'
    await Sharing.retryRevoke(FILE)
    expect(newRecords()).toHaveLength(1)
    expect(relay.events.has(id)).toBe(true)
    expect(calls.deleted).toEqual([OLD])
    expect(Sharing.pendingRevoke('file-1')).toBeNull()
  })

  // Spec R51: the old bytes go only once the new record is read back.
  it.each([false, true])('accepted but not there when read back: the old blob stays (sealed drive: %s)', async (sealed) => {
    drive.sealed = sealed
    relay.metadata = 'not-kept'
    const out = await Sharing.revokeAndReencryptFile(FILE).catch((e: unknown) => e)
    expect(out).toBeInstanceOf(RevokeIncompleteError)
    expect(calls.del).toBe(0)
    expect((out as RevokeIncompleteError).pending).toMatchObject({ stage: 'old-copy-remains', newEvent: { kind: 30078 } })

    relay.metadata = 'ok'
    await Sharing.retryRevoke(FILE)
    expect(calls.deleted).toEqual([OLD])
  })

  it('still not on the relay and the publish fails again: the old blob stays and it stays unfinished', async () => {
    relay.metadata = 'dropped'
    await Sharing.revokeAndReencryptFile(FILE).catch(() => {})
    await expect(Sharing.retryRevoke(FILE)).rejects.toBeInstanceOf(RevokeIncompleteError)
    expect(calls.del).toBe(0)
    expect(Sharing.pendingRevoke('file-1')?.stage).toBe('old-copy-remains')
  })
})

// Orchestrator ruling on !240: a revoke of a sealed file published the new
// copy as an old-shape kind 30078 with its name, size and type in the clear,
// undoing the sealing for that file. In a sealed drive, or for a sealed file,
// the new copy is now added sealed, the same way an upload adds one.
const plaintextRecords = () =>
  published.filter(
    (e) =>
      e.kind === 30078 &&
      ((e.tags ?? []).some((t) => ['name', 'm', 'size', 'ox'].includes(t[0])) || (e.content ?? '').includes('r.txt')),
  )
const SEALED = { ...(FILE as object), sealed: true, d: 'sealed-d-1', folder_id: null } as never

describe('a revoke never unseals a file', () => {
  it('a sealed file: the new copy is added sealed, no plaintext record is published', async () => {
    drive.sealed = true
    const result = await Sharing.revokeAndReencryptFile(SEALED)
    expect(plaintextRecords()).toEqual([])
    expect(drive.added).toEqual([expect.objectContaining({ id: result.newFileId, name: 'r.txt', folderId: null })])
    expect(calls.sealedDeleted).toEqual(['sealed-d-1'])
  })

  it('a sealed file even when the drive check says otherwise: still sealed', async () => {
    drive.sealed = false
    await Sharing.revokeAndReencryptFile(SEALED)
    expect(plaintextRecords()).toEqual([])
    expect(drive.added).toHaveLength(1)
  })

  it('an old-shape file in a sealed drive: the new copy is sealed too', async () => {
    drive.sealed = true
    await Sharing.revokeAndReencryptFile(FILE)
    expect(plaintextRecords()).toEqual([])
    expect(drive.added).toHaveLength(1)
  })

  it('a lost answer on the sealed record: kept with that record, retry finds it, no second copy', async () => {
    drive.sealed = true
    relay.metadata = 'lost'
    const out = await Sharing.revokeAndReencryptFile(SEALED).catch((e: unknown) => e)
    expect(out).toBeInstanceOf(RevokeIncompleteError)
    const pending = (out as RevokeIncompleteError).pending
    expect(pending.stage).toBe('old-copy-remains')
    expect(pending.newEvent?.kind).toBe(30078)
    expect(calls.del).toBe(0)

    relay.metadata = 'ok'
    await Sharing.retryRevoke(SEALED)
    expect(drive.added).toHaveLength(1)
    // One sealed record on the relay: the one that landed, never a second.
    expect([...relay.events.values()].filter((e) => e.kind === 30078)).toHaveLength(1)
    expect(published.filter((e) => e.kind === 30078)).toHaveLength(0)
    expect(calls.deleted).toEqual([OLD])
    expect(plaintextRecords()).toEqual([])
    expect(Sharing.pendingRevoke('file-1')).toBeNull()
  })

  // cloistr-audit on !241: a failure inside the sealed add before its record is
  // signed was recorded as 'old-copy-remains' with no record, so Retry removed
  // the old blob while no new copy existed: the file was lost.
  it('stopped before the sealed record is signed: the old blob is kept, retry re-runs it', async () => {
    drive.sealed = true
    drive.failBeforeSign = new AccountChangedError()
    const out = await Sharing.revokeAndReencryptFile(SEALED).catch((e: unknown) => e)
    expect(out).toBeInstanceOf(RevokeIncompleteError)
    expect((out as RevokeIncompleteError).pending.stage).toBe('not-started')
    expect(calls.del).toBe(0)

    // Still failing on retry: the old blob stays and nothing claims a new copy.
    const again = await Sharing.retryRevoke(SEALED).catch((e: unknown) => e)
    expect(again).toBeInstanceOf(RevokeIncompleteError)
    expect(calls.del).toBe(0)
    expect(calls.sealedDeleted).toEqual([])

    drive.failBeforeSign = null
    await Sharing.retryRevoke(SEALED)
    expect(drive.added).toHaveLength(1)
    expect(calls.deleted).toEqual([OLD])
    expect(Sharing.pendingRevoke('file-1')).toBeNull()
  })
})

// Spec R56: "Encrypt old files". The old version trusted whatever the download
// answered, an empty body included, and then deleted the original.
describe('encrypting a file stored unencrypted', () => {
  const PLAIN = new TextEncoder().encode('old and plain')
  let old: never
  let served: Uint8Array
  // The new copy: what the server says its hash is, and what it gives back.
  let answer: { hash?: string; back?: (b: Uint8Array) => Uint8Array }
  beforeEach(async () => {
    served = PLAIN
    answer = {}
    others.stored = []
    const copies = new Map<string, Uint8Array>()
    server.on = true
    server.keep = async (b) => {
      const sha256 = await Crypto.hash(b)
      copies.set(sha256, b)
      others.stored = [sha256]
      return { sha256: answer.hash ?? sha256 }
    }
    vi.stubGlobal('fetch', async (u: string) => {
      const copy = copies.get(u.split('/').pop()!)
      return new Response((copy ? (answer.back?.(copy) ?? copy) : served) as BodyInit)
    })
    old = { ...(FILE as object), sha256: await Crypto.hash(PLAIN), tags: ['tax'], mime_type: 'text/plain' } as never
  })
  afterEach(() => { server.on = false; others.stored = [] })
  const run = () => Sharing.encryptOldFile(old).catch((e: unknown) => e) as Promise<Error>
  const untouched = () => {
    expect([calls.upload, calls.deleted, published]).toEqual([0, [], []])
    expect(Sharing.pendingRevoke('file-1')).toBeNull()
  }

  it('makes an encrypted copy with its tags, then removes the original and its record', async () => {
    const encrypt = vi.spyOn(Crypto, 'encryptFile')
    expect(await run()).toMatchObject({ oldFileId: 'file-1', originalKept: false })
    expect(encrypt.mock.calls[0][0]).toEqual(PLAIN)
    const record = published.find((e) => e.kind === 30078)!
    expect(record.tags).toContainEqual(['t', 'tax'])
    expect(calls.deleted).toEqual([(old as { sha256: string }).sha256])
    expect(published.at(-1)!.a).toEqual([`30078:${ME}:file-1`])
  })

  it.each([
    ['an empty answer', () => { served = new Uint8Array() }, /not the ones/],
    ['other bytes', () => { served = new Uint8Array([1]) }, /not the ones/],
    ['an error page', () => vi.stubGlobal('fetch', async () => new Response(PLAIN, { status: 502 })), /502/],
    ['files that cannot be read', () => { others.unread = 2 }, /2 of your files cannot be opened/],
    ['records that cannot be read', () => { others.unreadable = true }, /could not check/],
  ])('%s: stops and changes nothing', async (_n, arrange, why) => {
    arrange()
    expect((await run()).message).toMatch(why)
    untouched()
  })

  // The only readable original is deleted afterwards.
  it.each([
    ['is stored under another hash', () => { answer.hash = 'f'.repeat(64) }, /stored something else/],
    ['comes back different', () => { answer.back = (b) => b.slice(0, -1) }, /came back different/],
    ['does not open with the key its record would hold', () => vi.spyOn(Keys, 'unwrapFileKeyFromOwner').mockImplementation(async () => new Uint8Array(32)), /does not open/],
  ])('a new copy that %s: nothing is published or deleted', async (_n, arrange, why) => {
    arrange()
    expect((await run()).message).toMatch(why)
    // Its own copy goes again, or each try would leave one more in the person's
    // space. One stored as something else is not ours to name.
    expect(calls.deleted).toEqual(answer.hash ? [] : others.stored)
    expect(calls.deleted).not.toContain((old as { sha256: string }).sha256)
    expect(published).toEqual([])
    expect(Sharing.pendingRevoke('file-1')).toBeNull()
  })

  it('a copy that cannot be removed again does not hide why it stopped', async () => {
    answer.back = (b) => b.slice(0, -1)
    gone.on = true
    expect((await run()).message).toMatch(/came back different/)
  })

  it('files that cannot be read stop it, unless the person says to go on', async () => {
    others.unread = 2
    expect(await run()).toMatchObject({ name: 'MayBeUsedError', unread: 2 })
    // Told of one, two are unreadable now: refused anew, nothing gone.
    await expect(Sharing.encryptOldFile(old, { agreed: ['u1'] })).rejects.toMatchObject({ ids: ['u1', 'u2'] })
    expect([calls.deleted, published]).toEqual([[], []])
    await Sharing.encryptOldFile(old, { agreed: ['u1', 'u2'] })
    expect(calls.deleted).toEqual([(old as { sha256: string }).sha256])
  })

  it('one more file unreadable after the new copy is there: the original stays, and what was agreed does not cover it', async () => {
    others.unread = 1
    const publish = relay.events.set.bind(relay.events)
    const more = vi.spyOn(relay.events, 'set').mockImplementation((k, v) => { others.unread = 2; return publish(k, v) })
    const out = await Sharing.encryptOldFile(old, { agreed: ['u1'] }).catch((e: unknown) => e)
    expect(out).toBeInstanceOf(RevokeIncompleteError)
    expect((out as RevokeIncompleteError).reason).toMatchObject({ ids: ['u1', 'u2'] })
    expect(calls.deleted).toEqual([])
    more.mockRestore()
    await Sharing.retryRevoke(old, { agreed: ['u1', 'u2'] })
    expect(calls.deleted).toEqual([(old as { sha256: string }).sha256])
  })

  it('the new record is the one that cannot be read: the original stays, whatever was agreed', async () => {
    others.unread = 1
    others.newGone = true
    const keep = server.keep
    server.keep = async (b) => { const r = await keep(b); others.stored = []; return r }
    const out = await Sharing.encryptOldFile(old, { agreed: ['u1'] }).catch((e: unknown) => e)
    expect((out as Error).message).toMatch(/new copy cannot be read yet/)
    expect(calls.deleted).toEqual([])
    expect(Sharing.pendingRevoke('file-1')).toMatchObject({ stage: 'old-copy-remains' })
  })

  it('a file that is encrypted after all, without saying so, is left alone', async () => {
    const cipher = await Crypto.encryptFile(PLAIN, await Keys.getFileKey(null, 'file-1'))
    served = new Uint8Array(cipher as Uint8Array)
    old = { ...(old as object), sha256: await Crypto.hash(served) } as never
    expect((await run()).message).toMatch(/already encrypted/)
    untouched()
    expect((await Sharing.encryptOldFile({ ...(old as object), encrypted: true } as never).catch((e: Error) => e) as Error).message).toMatch(/already encrypted/)
  })

  it('the original goes only after the new record is read back', async () => {
    relay.metadata = 'not-kept'
    expect(await run()).toBeInstanceOf(RevokeIncompleteError)
    expect(calls.deleted).toEqual([])
    relay.metadata = 'ok'
    await Sharing.retryRevoke(old)
    expect(calls.deleted).toEqual([(old as { sha256: string }).sha256])
    expect(calls.upload).toBe(1)
  })

  // Two files with the same contents share their stored data. Each used to
  // wait for the other to go first.
  it('data another file still uses stays, and the file is finished all the same', async () => {
    others.inUse = [(old as { sha256: string }).sha256]
    expect(await run()).toMatchObject({ originalKept: true })
    expect(calls.deleted).toEqual([])
    expect(published.at(-1)!.a).toEqual([`30078:${ME}:file-1`])
    expect(Sharing.pendingRevoke('file-1')).toBeNull()
  })
})
