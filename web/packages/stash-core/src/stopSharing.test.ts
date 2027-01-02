// specs/folder-sharing, "Stop sharing". The relay is kept in memory. Two things
// are checked after every single record the job publishes, not only at the end:
// the people who stay can open every file, and the owner has every file. The
// removed person is played as somebody who reads all they can at every moment
// and forgets nothing.
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { SignedEvent } from './api'
import { Crypto } from './crypto'
import { loadOwnDrive, listSharedFolder, type QueryFn } from './drive'
import { addFile, createFolder, deleteFile, deleteFolder, readShareList, updateFile, updateFolder, type WriteContext } from './driveWrite'
import type { UnsignedEvent } from './relay'
import { FolderClosedError, openRing, ringD, rootContainerKey, type RingEntry, type SealedFileMeta } from './sealed'
import { CLAIM_SETTLES_MS, FILES_PER_PART, OtherDeviceError, WORKER_GONE_MS, isWorkedOnElsewhere, continueStop, finishSwitch, shareFolderWith, stopSharing, type OwnShare, type StopPorts } from './stopSharing'
import type { StashFile } from './types'

const OWNER = 'a'.repeat(64)
const ROOT = new Uint8Array(32).fill(1)
const ALICE = 'b'.repeat(64) // removed
const BOB = 'c'.repeat(64) // stays
const CAROL = 'd'.repeat(64) // has the subfolder only
const hex = (k: Uint8Array) => Crypto.bytesToHex(k)
const dOf = (e: { tags: string[][] }) => e.tags.find((t) => t[0] === 'd')?.[1]

class Stopped extends Error {}
beforeAll(() => Crypto.init())

function world() {
  let seq = 0
  let events = new Map<string, SignedEvent>()
  const shares = new Map<string, { pubkey: string; type: 'file' | 'folder'; target: string; keys: Uint8Array[] }>()
  const w = {
    published: 0,
    waited: [] as number[],
    /** Runs after every record that reaches the relay. */
    after: null as null | ((ev: SignedEvent) => Promise<void>),
    replaced: new Map<string, string>(),
    failFile: null as string | null,
  }
  const put = (ev: SignedEvent) => {
    if (ev.kind === 5) {
      for (const t of ev.tags) {
        const [kind, , d] = t[1].split(':')
        // As a relay does (NIP-09): not what is newer; and the deletion itself is kept.
        if ((events.get(`${kind}:${d}`)?.created_at ?? Infinity) <= ev.created_at) events.delete(`${kind}:${d}`)
      }
      events.set(`5:${ev.id}`, ev)
      return
    }
    const at = `${ev.kind}:${dOf(ev)}`
    const had = events.get(at)
    if (!had || ev.created_at > had.created_at || (ev.created_at === had.created_at && ev.id < had.id)) events.set(at, ev)
  }
  const sign = (ev: UnsignedEvent): SignedEvent => ({ ...ev, pubkey: OWNER, id: (++seq).toString(16).padStart(64, '0'), sig: '' })
  const query: QueryFn = async (filters) =>
    [...events.values()].filter((e) =>
      filters.some((f) => {
        const g = f as { kinds?: number[]; '#d'?: string[]; '#a'?: string[]; since?: number; until?: number }
        return (!g.kinds || g.kinds.includes(e.kind)) && (!g['#d'] || g['#d'].includes(dOf(e)!)) && (!g['#a'] || e.tags.some((t) => t[0] === 'a' && g['#a']!.includes(t[1]))) && e.created_at >= (g.since ?? 0) && e.created_at <= (g.until ?? Infinity)
      }),
    )
  const publish = async (ev: UnsignedEvent) => {
    const s = sign(ev)
    put(s)
    w.published++
    await w.after?.(s)
    return s
  }
  const env = async (key: Uint8Array, d: string) => `${d}.${hex(key)}`
  const unwrapOwner = async (e: string, d: string) => {
    if (!e.startsWith(`${d}.`)) throw new Error('not for this record')
    return Crypto.hexToBytes(e.split('.')[1])
  }
  const drive = () => loadOwnDrive(query, OWNER, ROOT, { unwrapOwner })
  /** What one of the owner's devices holds: its own listing, as old as it is. */
  const device = async (): Promise<WriteContext> => {
    const snap = await drive()
    return {
      pubkey: OWNER, query, publish, wrapForOwner: env, rootKey: ROOT,
      folderKeys: snap.folderKeys,
      parents: new Map(snap.folders.map((f) => [f.id, f.parent_id || null])),
      shareLists: snap.shareLists,
      stopJobs: snap.stopJobs,
      listedAt: Math.floor(Date.now() / 1000),
      finishSwitch: (id) => finishSwitch(ports, id),
    }
  }
  const ports: StopPorts = {
    pubkey: OWNER, query, publish, wrapForOwner: env, rootKey: ROOT, drive,
    ownShares: async () => [...shares].map(([id, s]): OwnShare => ({ id, pubkey: s.pubkey, type: s.type, target: s.target })),
    sendFolderKey: async (to, folder, key, next) => {
      shares.set(to.id, { pubkey: to.pubkey, type: 'folder', target: folder.id, keys: next ? [key, next] : [key] })
      w.published++
      await w.after?.(sign({ kind: 30080, created_at: 0, tags: [['d', to.id]], content: '' }))
    },
    withdrawShares: async (ids) => {
      ids.forEach((id) => shares.delete(id))
      w.published++
      await w.after?.(sign({ kind: 5, created_at: 0, tags: [], content: '' }))
    },
    // As Sharing.replaceWithNewCopy: the new copy first, then its shares, the original last; a retry goes on.
    replaceFile: async (file, reissue) => {
      if (w.failFile === file.name) throw new Error('file server away')
      const ctx = await device()
      const old = file.d as string
      let id = w.replaced.get(old)
      const snap = await drive()
      if (!id || !snap.files.some((f) => f.id === id)) {
        id = Crypto.generateFileId()
        w.replaced.set(old, id)
        await addFile(ctx, { key: Crypto.generateKey(), meta: { ...metaOf(id, file.name, (file.folder_id as string) || null), deletedAt: file.deleted_at } })
      }
      const now = (await drive()).fileKeys.get(id)!
      for (const s of reissue) shares.set(`${s.id}-${id}`, { pubkey: s.pubkey, type: 'file', target: id, keys: [now] })
      for (const s of reissue) shares.delete(s.id)
      await deleteFile(ctx, { d: old }, (file.folder_id as string) || null)
    },
    wait: async (ms) => void w.waited.push(ms),
    device: 'this',
  }
  /** File names somebody can open with the shares they hold now. */
  const canOpen = async (who: string): Promise<string[]> => {
    const names = new Set<string>()
    const walk = async (id: string, key: Uint8Array): Promise<boolean> => {
      const l = await listSharedFolder(query, OWNER, id, key)
      if (l.closed) return false
      for (const f of l.files) if (!f.deleted_at) names.add(f.name)
      for (const f of l.folders) await walk(f.id, l.folderKeys.get(f.id)!)
      return true
    }
    for (const s of shares.values()) {
      if (s.pubkey !== who) continue
      if (s.type === 'folder') for (const key of s.keys) if (await walk(s.target, key)) break
      if (s.type === 'file') for (const f of (await drive()).files) if (f.id === s.target && hex(s.keys[0]) === hex((await drive()).fileKeys.get(f.id!)!)) names.add(f.name)
    }
    return [...names].sort()
  }
  const copy = () => new Map(events)
  return { w, ports, query, drive, device, put, sign, shares, canOpen, publish, copy, get events() { return events }, set events(e) { events = e } }
}
type World = ReturnType<typeof world>

const metaOf = (id: string, name: string, folderId: string | null): SealedFileMeta => ({ id, name, folderId, sha256: 'e'.repeat(64) })
const idOf = (n: number) => n.toString(16).padStart(32, '0')

// A (shared with Alice and Bob): a1, a2, Trash: t1; in it B (shared with Carol): b1. Outside: r1.
async function scene(people = [ALICE, BOB]) {
  const s = world()
  const ctx = await s.device()
  const A = await createFolder(ctx, { id: idOf(1), name: 'A', parentId: null })
  const B = await createFolder(ctx, { id: idOf(2), name: 'B', parentId: A.id })
  const file = (n: number, name: string, folder: string | null) => addFile(ctx, { key: Crypto.generateKey(), meta: metaOf(idOf(n), name, folder) })
  const a1 = await file(10, 'a1', A.id)
  await file(11, 'a2', A.id)
  const t1 = await file(12, 't1', A.id)
  await updateFile(ctx, t1, (m) => ({ ...m, deletedAt: 5 }))
  await file(13, 'b1', B.id)
  await file(14, 'r1', null)
  for (const p of people) await shareFolderWith(s.ports, A.id, p)
  await shareFolderWith(s.ports, B.id, CAROL)
  return { s, A, B, a1 }
}

/** Somebody who had the folder's key and reads on with it after every record: every file key they ever saw. */
function reader(s: World, folder: RingEntry) {
  const keys = new Set<string>()
  const look = async () => {
    const walk = async (id: string, key: Uint8Array): Promise<void> => {
      const d = await ringD(key, id)
      const ev = s.events.get(`30079:${d}`)
      if (!ev) return
      const ring = await openRing(ev, key, id).catch((e) => {
        if (e instanceof FolderClosedError) return null
        throw e
      })
      for (const f of ring?.files ?? []) keys.add(hex(f.key))
      for (const f of ring?.folders ?? []) await walk(f.id, f.key)
    }
    await walk(folder.id, folder.key)
  }
  return { keys, look }
}

const names = async (s: World) => (await s.drive()).files.map((f) => f.name).sort()
const ALL = ['a1', 'a2', 'b1', 'r1', 't1']

async function assertDone(s: World, seen: Set<string>, all = ALL) {
  const drive = await s.drive()
  expect(drive.files.map((f) => f.name).sort()).toEqual(all)
  expect(drive.unreadable).toEqual([])
  expect(drive.stopJobs.size).toBe(0)
  const inA = drive.files.filter((f) => f.folder_id)
  for (const f of inA) expect(seen.has(hex(drive.fileKeys.get(f.id!)!)), `${f.name} is still open to the removed person`).toBe(false)
  for (const k of drive.folderKeys.values()) expect(seen.has(hex(k))).toBe(false)
  expect(await s.canOpen(ALICE)).toEqual([])
}

describe('stop sharing', () => {
  it('the removed person keeps nothing, the others everything, and a file shared by itself stays shared', async () => {
    const { s, A, B, a1 } = await scene()
    s.shares.set('one', { pubkey: BOB, type: 'file', target: a1.id, keys: [a1.key] })
    s.shares.set('two', { pubkey: ALICE, type: 'file', target: a1.id, keys: [a1.key] })
    const alice = reader(s, A)
    await alice.look()
    expect(await s.canOpen(ALICE)).toEqual(['a1', 'a2', 'b1'])
    s.w.after = alice.look
    expect(await stopSharing(s.ports, A.id, [ALICE])).toMatchObject({ done: true, open: 0 })
    await assertDone(s, alice.keys)
    expect(await s.canOpen(BOB)).toEqual(['a1', 'a2', 'b1'])
    expect(await s.canOpen(CAROL)).toEqual(['b1'])
    expect([...s.shares.values()].filter((x) => x.type === 'file').map((x) => x.pubkey)).toEqual([BOB])
    for (const x of s.shares.values()) expect(x.keys).toHaveLength(1)
    const ctx = await s.device()
    expect((await readShareList(ctx, A.id)).people.map((p) => p.pubkey)).toEqual([BOB])
    expect((await readShareList(ctx, B.id)).people.map((p) => p.pubkey)).toEqual([CAROL])
    expect(s.w.waited).toEqual([60_000])
    // What is added now is for those who stay only.
    await addFile(ctx, { key: Crypto.generateKey(), meta: metaOf(idOf(20), 'new', A.id) })
    expect(await s.canOpen(BOB)).toContain('new')
    await alice.look()
    await assertDone(s, alice.keys, [...ALL, 'new'].sort())
  })

  it('stopped after every single record: nobody who stays loses a file, the owner has them all, and going on finishes it', async () => {
    const whole = await scene()
    const before = whole.s.w.published
    await stopSharing(whole.s.ports, whole.A.id, [ALICE])
    const records = whole.s.w.published - before
    expect(records).toBeGreaterThan(30)
    for (let n = 1; n <= records; n++) {
      const { s, A } = await scene()
      const alice = reader(s, A)
      let left = n
      s.w.after = async () => {
        await alice.look()
        if (--left === 0) throw new Stopped()
      }
      // While a file is replaced, a stop is that file's failure, and the job says it is not done.
      const ended = await stopSharing(s.ports, A.id, [ALICE]).catch((e) => e)
      if (!(ended instanceof Stopped)) expect(ended, `record ${n}`).toMatchObject({ done: false })
      s.w.after = alice.look
      const at = `stopped after record ${n}`
      expect([...new Set(await names(s))], at).toEqual(ALL)
      expect(await s.canOpen(BOB), at).toEqual(['a1', 'a2', 'b1'])
      expect(await s.canOpen(CAROL), at).toEqual(['b1'])
      const job = (await s.drive()).stopJobs.get(A.id)
      if (job) expect((await continueStop(s.ports, A.id)).done, at).toBe(true)
      else if ((await s.canOpen(ALICE)).length) await stopSharing(s.ports, A.id, [ALICE])
      await assertDone(s, alice.keys)
      expect(await s.canOpen(BOB), at).toEqual(['a1', 'a2', 'b1'])
      expect(await s.canOpen(CAROL), at).toEqual(['b1'])
    }
  }, 120_000)

  describe('another device of the owner, with the listing it had before', () => {
    /** Runs `act` once, after the job's n-th record, for every n. */
    async function atEveryRecord(act: (s: World, device: WriteContext, A: RingEntry, B: RingEntry) => Promise<void>, check: (s: World, seen: Set<string>, at: string, failed: boolean) => Promise<void>) {
      for (let n = 1; ; n++) {
        const { s, A, B } = await scene()
        const other = await s.device()
        const alice = reader(s, A)
        let count = 0
        let acted = false
        let failed = false
        s.w.after = async () => {
          await alice.look()
          if (acted || ++count !== n) return
          acted = true
          await act(s, other, A, B).catch((e) => {
            if (!/new keys since it was loaded/.test((e as Error).message)) throw e
            failed = true
          })
        }
        const r = await stopSharing(s.ports, A.id, [ALICE])
        if (!acted) return expect(n).toBeGreaterThan(30)
        const at = `after record ${n}`
        expect(r, at).toMatchObject({ done: true })
        await check(s, alice.keys, at, failed)
      }
    }

    it('adds a file, by this version: it is never lost, and never left open', async () => {
      await atEveryRecord(
        async (_s, d, _A, B) => void (await addFile(d, { key: Crypto.generateKey(), meta: metaOf(idOf(30), 'late', B.id) })),
        async (s, seen, at, failed) => {
          const late = (await names(s)).filter((n) => n === 'late')
          expect(late.length, at).toBe(failed ? 0 : 1)
          // Reported as exposed, an upload gives it a new key itself; here it must not be needed once the job is done.
          const drive = await s.drive()
          if (!failed && drive.files.some((f) => f.name === 'late' && seen.has(hex(drive.fileKeys.get(f.id!)!)))) throw new Error(`${at}: late is open to the removed person`)
          if (!failed) expect(await s.canOpen(BOB), at).toContain('late')
        },
      )
    }, 120_000)

    it('writes back a ring it read before, whole (any older version): put right, nothing lost or open', async () => {
      for (const which of ['folder', 'parent'] as const) {
        for (let n = 1; ; n++) {
          const { s, A } = await scene()
          const root = { key: await rootContainerKey(ROOT), id: '' }
          const at30079 = `30079:${await ringD(which === 'folder' ? A.key : root.key, which === 'folder' ? A.id : '')}`
          const stale = s.events.get(at30079)!
          const alice = reader(s, A)
          let count = 0
          let acted = false
          s.w.after = async () => {
            await alice.look()
            if (acted || ++count !== n) return
            acted = true
            // Written over whatever is there; it began before, so it lands before the look.
            s.put(s.sign({ ...stale, created_at: s.events.get(at30079)!.created_at + 1 }))
          }
          s.ports.wait = async () => {
            if (!acted && count < n) count = Infinity // later than that, no write with an old view can land
          }
          expect(await stopSharing(s.ports, A.id, [ALICE])).toMatchObject({ done: true })
          if (!acted) {
            expect(n).toBeGreaterThan(15)
            break
          }
          s.w.after = null
          await alice.look()
          const where = `${which} ring, after record ${n}`
          expect(await names(s), where).toEqual(ALL)
          expect(await s.canOpen(BOB), where).toEqual(['a1', 'a2', 'b1'])
          await assertDone(s, alice.keys)
        }
      }
    }, 120_000)

    it('makes a subfolder and puts a file in it, or renames the folder, before the switch: carried over', async () => {
      const { s, A } = await scene()
      const other = await s.device()
      const alice = reader(s, A)
      let n = 0
      s.w.after = async () => {
        await alice.look()
        if (++n !== 8) return // while the rings are copied
        const C = await createFolder(other, { id: idOf(3), name: 'C', parentId: A.id })
        await addFile(other, { key: Crypto.generateKey(), meta: metaOf(idOf(31), 'c1', C.id) })
        await updateFolder(other, A, (m) => ({ ...m, name: 'Renamed' }))
      }
      expect(await stopSharing(s.ports, A.id, [ALICE])).toMatchObject({ done: true })
      await assertDone(s, alice.keys, [...ALL, 'c1'].sort())
      expect((await s.drive()).folders.map((f) => f.name).sort()).toEqual(['B', 'C', 'Renamed'])
      expect(await s.canOpen(BOB)).toEqual(['a1', 'a2', 'b1', 'c1'])
    })
  })

  it('standing still before the switch: what is added goes into the old ring, and those who stay see it', async () => {
    const { s, A } = await scene()
    const other = await s.device()
    s.w.after = async () => {
      if ((await s.drive()).stopJobs.get(A.id)?.step === 3) throw new Stopped()
    }
    await expect(stopSharing(s.ports, A.id, [ALICE])).rejects.toThrow(Stopped)
    s.w.after = null
    await addFile(other, { key: Crypto.generateKey(), meta: metaOf(idOf(40), 'weeks later', A.id) })
    expect(await s.canOpen(BOB)).toContain('weeks later')
    await continueStop(s.ports, A.id)
    expect(await s.canOpen(BOB)).toContain('weeks later')
  })

  it('a file that cannot be given a new key does not stop the others; it is not done, and says so', async () => {
    const { s, A } = await scene()
    const alice = reader(s, A)
    s.w.after = alice.look
    s.w.failFile = 'a2'
    const r = await stopSharing(s.ports, A.id, [ALICE])
    expect([r.done, r.open, [...r.failed.values()]]).toEqual([false, 1, ['file server away']])
    expect((await s.drive()).stopJobs.get(A.id)?.step).toBe(8)
    s.w.failFile = null
    expect((await continueStop(s.ports, A.id)).done).toBe(true)
    await assertDone(s, alice.keys)
  })

  // cloistr-pr, 2027-01-01: the drive is read in pages, and a record replaced in between is in none.
  describe('a record that is there, but that the listing missed', () => {
    /** Listings without the records `missing` names, while it says so. */
    const missing = (s: World, which: () => string | undefined) => {
      s.ports.drive = () => {
        const d = which()
        return loadOwnDrive(async (f) => (await s.query(f)).filter((e) => !d || dOf(e) !== d), OWNER, ROOT, { unwrapOwner: async (e) => Crypto.hexToBytes(e.split('.')[1]) })
      }
    }

    it('a file: looked for again, and not struck off', async () => {
      const { s, A, a1 } = await scene()
      const alice = reader(s, A)
      s.w.after = alice.look
      let listings = 0
      // The first listing after the wait is the look's; the second is the one the files are taken from.
      missing(s, () => (s.w.waited.length && ++listings === 2 ? a1.d : undefined))
      expect(await stopSharing(s.ports, A.id, [ALICE])).toMatchObject({ done: true })
      await assertDone(s, alice.keys)
    })

    it('a file that stays missing: never "done" while the removed person can open it', async () => {
      const { s, A, a1 } = await scene()
      const alice = reader(s, A)
      s.w.after = alice.look
      missing(s, () => (s.w.waited.length ? a1.d : undefined))
      const r = await stopSharing(s.ports, A.id, [ALICE])
      expect([r.done, r.open, [...r.failed.keys()]]).toEqual([false, 1, [a1.id]])
      expect((await s.drive()).stopJobs.size).toBe(1)
      missing(s, () => undefined)
      expect(await continueStop(s.ports, A.id)).toMatchObject({ done: true })
      await assertDone(s, alice.keys)
    })

    it('a file deleted for good meanwhile is no reason to stay unfinished', async () => {
      const { s, A, a1 } = await scene()
      s.w.failFile = 'a1'
      await stopSharing(s.ports, A.id, [ALICE])
      await deleteFile(await s.device(), a1, A.id)
      expect(await continueStop(s.ports, A.id)).toMatchObject({ done: true })
      expect(await names(s)).toEqual(ALL.filter((n) => n !== 'a1'))
    })

    it('the folder itself, in the last look, while an older ring stands above it: put right all the same', async () => {
      const { s, A } = await scene()
      const root = `30079:${await ringD(await rootContainerKey(ROOT), '')}`
      const stale = s.events.get(root)!
      let hit = false
      missing(s, () => {
        if (s.w.replaced.size < 4 || hit) return undefined // not the last look yet
        hit = true
        s.put(s.sign({ ...stale, created_at: s.events.get(root)!.created_at + 1 }))
        return A.d // the record the older ring names
      })
      await stopSharing(s.ports, A.id, [ALICE])
      expect(hit).toBe(true)
      expect(await names(s)).toEqual(ALL)
      expect((await s.drive()).unreadable).toEqual([])
      expect(await s.canOpen(BOB)).toEqual(['a1', 'a2', 'b1'])
    })
  })

  it('files moved out while it was shared are given a new key too', async () => {
    const { s, A, a1 } = await scene()
    const alice = reader(s, A)
    await alice.look()
    await updateFile(await s.device(), a1, (m) => ({ ...m, folderId: null }))
    expect((await s.drive()).shareLists.get(A.id)!.left).toHaveLength(1)
    await stopSharing(s.ports, A.id, [ALICE])
    const drive = await s.drive()
    expect(alice.keys.has(hex(drive.fileKeys.get(drive.files.find((f) => f.name === 'a1')!.id!)!))).toBe(false)
    expect(drive.shareLists.get(A.id)!.left).toEqual([])
    await assertDone(s, alice.keys)
  })

  it('a subfolder the removed person keeps by a share of their own is left as it is', async () => {
    const { s, A, B } = await scene()
    await shareFolderWith(s.ports, B.id, ALICE)
    await stopSharing(s.ports, A.id, [ALICE], { [B.id]: [ALICE] })
    expect(await s.canOpen(ALICE)).toEqual(['b1'])
    expect(await s.canOpen(BOB)).toEqual(['a1', 'a2', 'b1'])
    expect(hex((await s.drive()).folderKeys.get(B.id)!)).toBe(hex(B.key))
  })

  it('two people removed, one keeps the subfolder: it gets a new key, and they get that', async () => {
    const { s, A, B } = await scene()
    await shareFolderWith(s.ports, B.id, ALICE)
    const bob = reader(s, A)
    s.w.after = bob.look
    await stopSharing(s.ports, A.id, [ALICE, BOB], { [B.id]: [ALICE] })
    expect(await s.canOpen(ALICE)).toEqual(['b1'])
    expect(await s.canOpen(BOB)).toEqual([])
    const drive = await s.drive()
    for (const f of drive.files.filter((x) => x.folder_id)) expect(bob.keys.has(hex(drive.fileKeys.get(f.id!)!))).toBe(false)
  })

  it('one at a time: refused for the folder, one above and one inside, and a new share as well', async () => {
    const { s, A, B } = await scene()
    s.w.failFile = 'b1'
    await stopSharing(s.ports, B.id, [CAROL])
    const words = 'Finish "Stop sharing" for “B” first.'
    await expect(stopSharing(s.ports, A.id, [ALICE])).rejects.toThrow(words)
    await expect(stopSharing(s.ports, B.id, [CAROL])).rejects.toThrow(words)
    await expect(shareFolderWith(s.ports, B.id, ALICE)).rejects.toThrow(words)
    await expect(shareFolderWith(s.ports, A.id, CAROL)).rejects.toThrow(words)
  })

  it('the next person is taken out of the same folder at once, and a share given again', async () => {
    const { s, A } = await scene()
    expect(await stopSharing(s.ports, A.id, [ALICE])).toMatchObject({ done: true })
    expect(await stopSharing(s.ports, A.id, [BOB])).toMatchObject({ done: true })
    expect(await s.canOpen(BOB)).toEqual([])
    await shareFolderWith(s.ports, A.id, ALICE)
    expect(await s.canOpen(ALICE)).toEqual(['a1', 'a2', 'b1'])
    expect(await stopSharing(s.ports, A.id, [ALICE])).toMatchObject({ done: true })
    expect(await s.canOpen(ALICE)).toEqual([])
    expect((await s.drive()).stopJobs.size).toBe(0)
  })

  it('refused, with the name, while the person has the folder through one above it', async () => {
    const { s, B } = await scene()
    await shareFolderWith(s.ports, B.id, ALICE)
    const before = s.copy()
    await expect(stopSharing(s.ports, B.id, [ALICE])).rejects.toThrow('“A” contains this folder and is shared with the same person')
    expect(s.copy()).toEqual(before)
  })

  it('nobody keeps a subfolder that is not shared with them', async () => {
    const { s, A, B } = await scene()
    await shareFolderWith(s.ports, B.id, ALICE)
    const before = s.copy()
    for (const keep of [{ [B.id]: [BOB] }, { [B.id]: [CAROL] }, { [A.id]: [ALICE] }, { [idOf(9)]: [ALICE] }]) {
      await expect(stopSharing(s.ports, A.id, [ALICE], keep)).rejects.toThrow('not shared with them')
    }
    expect(s.copy()).toEqual(before)
  })

  it('a device that finds it at the switch finishes that before it adds a file: those who stay see it at once', async () => {
    for (const at of ['switched', 'step 4']) {
      const { s, A, B } = await scene()
      const root = `30079:${await ringD(await rootContainerKey(ROOT), '')}`
      const before = s.events.get(root)!.id
      s.w.after = async () => {
        const step = (await s.drive()).stopJobs.get(A.id)?.step
        if (at === 'switched' ? s.events.get(root)!.id !== before : step === 4) throw new Stopped()
      }
      await expect(stopSharing(s.ports, A.id, [ALICE])).rejects.toThrow(Stopped)
      s.w.after = null
      const other = await s.device()
      await addFile(other, { key: Crypto.generateKey(), meta: metaOf(idOf(41), 'new', B.id) })
      expect(await s.canOpen(BOB), at).toContain('new')
      expect(await s.canOpen(CAROL), at).toContain('new')
      expect(await s.canOpen(ALICE), at).not.toContain('new')
      expect((await s.drive()).stopJobs.get(A.id)!.step).toBe(5)
      expect((await continueStop(s.ports, A.id)).done).toBe(true)
    }
  })

  // cloistr-audit, 2027-01-01: the job was looked for only among what changed in the last day.
  it('a stop that stood still for two weeks after the switch is finished before anything is added', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const { s, A } = await scene()
      s.w.after = async () => {
        if ((await s.drive()).stopJobs.get(A.id)?.step === 4) throw new Stopped()
      }
      await expect(stopSharing(s.ports, A.id, [ALICE])).rejects.toThrow(Stopped)
      s.w.after = null
      vi.setSystemTime(Date.now() + 14 * 86_400_000)
      await addFile(await s.device(), { key: Crypto.generateKey(), meta: metaOf(idOf(41), 'new', A.id) })
      expect(await s.canOpen(BOB)).toContain('new')
      expect(await s.canOpen(ALICE)).not.toContain('new')
    } finally {
      vi.useRealTimers()
    }
  })

  it('a device that cannot finish the switch adds nothing', async () => {
    const { s, A } = await scene()
    s.w.after = async () => {
      if ((await s.drive()).stopJobs.get(A.id)?.step === 4) throw new Stopped()
    }
    await expect(stopSharing(s.ports, A.id, [ALICE])).rejects.toThrow(Stopped)
    s.w.after = null
    const other = { ...(await s.device()), finishSwitch: undefined }
    const before = s.w.published
    await expect(addFile(other, { key: Crypto.generateKey(), meta: metaOf(idOf(41), 'new', A.id) })).rejects.toThrow('finish that first')
    expect(s.w.published).toBe(before)
  })

  it('a shared folder, one with a stop open, or one holding such a folder is not deleted', async () => {
    const { s, A, B } = await scene()
    const ctx = await s.device()
    await expect(deleteFolder(ctx, A, null, { folders: [B], files: [] })).rejects.toThrow('stop sharing it first')
    s.w.failFile = 'b1'
    await stopSharing(s.ports, B.id, [CAROL])
    await expect(deleteFolder(await s.device(), { ...B, key: (await s.drive()).folderKeys.get(B.id)! }, A.id, { folders: [], files: [] })).rejects.toThrow('finish that first')
    expect(await names(s)).toEqual(ALL)
  })

  describe('two devices that both want to finish it', () => {
    const settled = [() => 'went on', (err: unknown) => err] as const
    const unfinished = async () => {
      const made = await scene()
      made.s.w.failFile = 'a2'
      await stopSharing(made.s.ports, made.A.id, [ALICE])
      made.s.w.failFile = null
      return made
    }
    it('the other one waits while this one is at work, and may go on once it is gone', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        const { s, A } = await unfinished()
        const other: StopPorts = { ...s.ports, device: 'other' }
        const before = (await names(s)).length
        await expect(continueStop(other, A.id)).rejects.toThrow(OtherDeviceError)
        expect(isWorkedOnElsewhere((await s.drive()).stopJobs.get(A.id)!, 'other')).toBe(true)
        expect(await names(s)).toHaveLength(before)
        vi.setSystemTime(Date.now() + WORKER_GONE_MS + 1000)
        expect(await continueStop(other, A.id)).toMatchObject({ done: true })
        expect(await names(s)).toEqual(ALL)
      } finally {
        vi.useRealTimers()
      }
    })
    it('both at the same moment: one goes on, the other steps back, and no file is there twice', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        const { s, A } = await unfinished()
        vi.setSystemTime(Date.now() + WORKER_GONE_MS + 1000)
        const signal = () => {
          let fire!: () => void
          const on = new Promise<void>((r) => (fire = r))
          return { on, fire }
        }
        const [earlyWaits, lateWaits] = [signal(), signal()]
        const early: StopPorts = { ...s.ports, device: 'early', wait: async (ms) => void (ms === CLAIM_SETTLES_MS && (earlyWaits.fire(), await lateWaits.on)) }
        let first: Promise<unknown> | null = null
        const late: StopPorts = {
          ...s.ports,
          device: 'late',
          wait: async (ms) => void (ms === CLAIM_SETTLES_MS && lateWaits.fire()),
          // It has read the job as free; the other one takes it before this one's claim lands.
          publish: async (ev) => {
            if (!first) {
              first = continueStop(early, A.id)
              first.catch(() => {})
              await earlyWaits.on
              return s.ports.publish({ ...ev, created_at: ev.created_at + 1 })
            }
            return s.ports.publish(ev)
          },
        }
        const second = continueStop(late, A.id).finally(lateWaits.fire) // or it stepped back before it came to wait
        const results = [await second.then(...settled), await first!.then(...settled)]
        expect(results.filter((r) => r === 'went on')).toHaveLength(1)
        expect(results.filter((r) => r instanceof OtherDeviceError)).toHaveLength(1)
        expect(await names(s)).toEqual(ALL)
      } finally {
        vi.useRealTimers()
      }
    })
  })

  it('an old-shape drive shares nothing', async () => {
    const s = world()
    await expect(shareFolderWith(s.ports, idOf(1), ALICE)).rejects.toThrow('your Stash has to be sealed first')
    expect(s.w.published).toBe(0)
  })

  it('if the job cannot be saved, nothing has started', async () => {
    const { s, A } = await scene()
    const before = s.copy()
    const publish = s.ports.publish
    s.ports.publish = async () => {
      throw new Error('relay away')
    }
    await expect(stopSharing(s.ports, A.id, [ALICE])).rejects.toThrow('relay away')
    s.ports.publish = publish
    expect(s.copy()).toEqual(before)
  })

  it('5,000 files: kept in records of 500, each finished once', async () => {
    const { s, A } = await scene()
    // Straight into the ring: one write each would take minutes here and proves nothing.
    const ringAt = `30079:${await ringD(A.key, A.id)}`
    const { sealRing, sealFileEvent, folderQ, randomD } = await import('./sealed')
    const ring = await openRing(s.events.get(ringAt)!, A.key, A.id)
    const q = await folderQ(A.key, A.id)
    for (let i = 0; i < 4996; i++) {
      const e = { d: randomD(), id: idOf(1000 + i), key: Crypto.generateKey() }
      ring.files.push(e)
      s.put(s.sign(await sealFileEvent({ d: e.d, q, fileKey: e.key, meta: metaOf(e.id, `f${i}`, A.id), ownerEnvelope: `${e.d}.${hex(e.key)}` })))
    }
    s.put(s.sign({ ...(await sealRing({ folderKey: A.key, folderId: A.id, ...ring })), created_at: s.events.get(ringAt)!.created_at + 1 }))
    const done: StashFile[] = []
    s.ports.replaceFile = async (file) => void (done.push(file), s.events.delete(`30078:${file.d}`))
    const read = s.ports.query
    s.ports.query = async (f) => read(f)
    s.ports.drive = () => loadOwnDrive(async (filters) => ((filters[0] as { until?: number }).until === undefined ? read(filters) : []), OWNER, ROOT, { pageSize: 50_000 })
    const r = await stopSharing(s.ports, A.id, [ALICE])
    expect(r).toMatchObject({ done: true, open: 0 })
    expect(done).toHaveLength(5000)
    expect(new Set(done.map((f) => f.d)).size).toBe(5000)
    expect(FILES_PER_PART).toBe(500)
  }, 180_000)
})
