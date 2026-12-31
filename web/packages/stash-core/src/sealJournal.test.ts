// While a Stash is being sealed (specs/seal-drive T9), nothing that changes its
// files or folders may be published, on any device; before and after, all may.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { authPort, updateAuth, type Signer } from './authBridge'
import { Crypto } from './crypto'
import { buildOwnDrive } from './drive'
import { Keys } from './keys'
import { Relay } from './relay'
import { JOURNAL_D, SealingError } from './sealJournal'
import { uploadSigner } from './uploadAuth'
import type { SignedEvent } from './api'

const ME = 'a'.repeat(64)
const ROOT = new Uint8Array(32).fill(1)
const signed = (e: object, n = 1): SignedEvent => ({ created_at: 1, content: '', tags: [], ...e, id: String(n).padStart(64, '0'), pubkey: ME, sig: '' }) as unknown as SignedEvent

/** The journal as sealing will write it: its content is sealed, only the lock can be read. */
const journal = (locked: boolean, n = 1): SignedEvent =>
  signed({ kind: 30078, tags: [['d', JOURNAL_D], ...(locked ? [['locked', '1']] : [])], content: 'AbCd' }, n)

let onRelay: SignedEvent[] = []
let published: SignedEvent[] = []
const signEvent = vi.fn(async (e: object) => signed(e))

beforeEach(async () => {
  await Crypto.init()
  onRelay = []
  published = []
  signEvent.mockClear()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(Keys, 'init').mockResolvedValue(undefined as never)
  vi.spyOn(Keys, 'getRootKey').mockResolvedValue(ROOT)
  vi.spyOn(Relay, 'query').mockImplementation(async (filters) => {
    const d = (filters[0] as { '#d'?: string[] })['#d']
    return onRelay.filter((e) => !d || d.includes(e.tags.find((t) => t[0] === 'd')?.[1] ?? '')) as never
  })
  vi.spyOn(Relay, 'publish').mockImplementation(async (e) => {
    published.push(e as SignedEvent)
    return { success: true }
  })
  await updateAuth({ signEvent } as unknown as Signer, { isConnected: true, pubkey: ME })
})
afterEach(async () => {
  await updateAuth(null, { isConnected: false, pubkey: null })
  vi.restoreAllMocks()
})

const FILE = signed({ kind: 30078, tags: [['d', 'f1'], ['x', '1'.repeat(64)]], content: '{"name":"a"}' })
const CHANGES: [string, SignedEvent][] = [
  ['a file record', FILE],
  ['a sealed file record', signed({ kind: 30078, tags: [['d', 'z'], ['q', 'q']], content: 'AQ==' })],
  ['a folder or ring', signed({ kind: 30079, tags: [['d', 'r']] })],
  ['a deletion of a file by address', signed({ kind: 5, tags: [['a', `30078:${ME}:f1`]] })],
  ['a deletion of a folder by address', signed({ kind: 5, tags: [['a', `30079:${ME}:d1`]] })],
  ['a deletion by id', signed({ kind: 5, tags: [['e', '9'.repeat(64)]] })],
]
const OTHERS: [string, SignedEvent][] = [
  ['the root key', signed({ kind: 30078, tags: [['d', 'root-key'], ['key', 'x']] })],
  ['the relay list', signed({ kind: 30078, tags: [['d', 'cloistr-relays']] })],
  ['the key migration record', signed({ kind: 30078, tags: [['d', 'wrapped-key-migration']] })],
  ['a share', signed({ kind: 30080, tags: [['d', 's']] })],
  ['the end of a share', signed({ kind: 5, tags: [['a', `30080:${ME}:s`]] })],
]

it('the journal is no file and no lost file to the reader, with or without the root key', async () => {
  for (const root of [ROOT, null]) {
    const drive = await buildOwnDrive([journal(true)], ME, root)
    expect([drive.files, drive.folders, drive.unreadable]).toEqual([[], [], []])
  }
  expect((await buildOwnDrive([journal(true)], ME, ROOT)).shape).toBe('legacy')
})

describe('publishing while a Stash is being sealed', () => {
  it('refuses every change while it is locked, and lets the rest through', async () => {
    onRelay = [journal(true)]
    for (const [what, ev] of CHANGES) await expect(authPort.publishEvent(ev), what).rejects.toBeInstanceOf(SealingError)
    expect(published).toEqual([])
    for (const [, ev] of OTHERS) await authPort.publishEvent(ev)
    expect(published).toHaveLength(OTHERS.length)
  })

  it('lets changes through once it is not: a run stopped after that never locks anybody out', async () => {
    onRelay = [journal(false)]
    for (const [, ev] of CHANGES) await authPort.publishEvent(ev)
    expect(published).toHaveLength(CHANGES.length)
  })

  it('goes by the newest journal, and by the owner’s only', async () => {
    const at = (e: SignedEvent, created_at: number, pubkey = ME) => ({ ...e, created_at, pubkey })
    onRelay = [at(journal(false, 2), 6), at(journal(true), 5), at(journal(true, 3), 7, 'b'.repeat(64))]
    await authPort.publishEvent(FILE)
    expect(published).toHaveLength(1)
    onRelay = [at(journal(false), 5), at(journal(true, 2), 6)]
    await expect(authPort.publishEvent(FILE)).rejects.toBeInstanceOf(SealingError)
  })

  it('refuses when the relay does not answer', async () => {
    vi.mocked(Relay.query).mockRejectedValue(new Error('Subscription timeout'))
    await expect(authPort.publishEvent(FILE)).rejects.toThrow('could not be checked')
    expect(published).toEqual([])
  })

  it('needs no root key, so losing it locks nobody out', async () => {
    vi.mocked(Keys.getRootKey).mockRejectedValue(new Error('signer away'))
    onRelay = [journal(false)]
    await authPort.publishEvent(FILE)
    expect(published).toHaveLength(1)
  })

  it('refuses an upload before its first byte, and before the signer is asked', async () => {
    onRelay = [journal(true)]
    await expect(uploadSigner('1'.repeat(64), 10, undefined)()).rejects.toBeInstanceOf(SealingError)
    expect(signEvent).not.toHaveBeenCalled()
    // A public copy is no file record.
    await expect(uploadSigner('1'.repeat(64), 10, undefined, false)()).resolves.toMatch(/^Nostr /)
  })
})
