// specs/folder-sharing: what a dialog says before it does anything, read from
// the owner's listing.
import { describe, expect, it } from 'vitest'
import type { DriveSnapshot } from './drive'
import { accessUnknown, enteringBy, fileAccess, folderAccess, folderContents, isFullySealed, leavingBy, peopleIn, stopPlan } from './folderAccess'
import type { StashFile } from './types'

const sha = (n: number) => n.toString(16).padStart(64, '0')
const [ALICE, BOB, CAROL] = ['a', 'b', 'c'].map((c) => c.repeat(64))
const file = (d: string, folder: string, over: object = {}) =>
  ({ d, id: `id-${d}`, name: d, folder_id: folder, sealed: true, sha256: sha(d.charCodeAt(0) * 256 + d.charCodeAt(1)), encrypted_size: 100, ...over }) as unknown as StashFile
const people = (...who: string[]) => who.map((pubkey, i) => ({ pubkey, since: 1, share: `s${i}` }))

/** Trips (Carol) > Photos (Alice, Bob) > Raw (Alice); Other. x1 was moved out of Photos. */
function drive(over: Partial<DriveSnapshot> = {}): DriveSnapshot {
  return {
    files: [
      file('p1', 'photos', { versions: [{ sha256: sha(1) }, { sha256: sha(2) }] }),
      file('p2', 'photos', { deleted_at: 5 }),
      file('r1', 'raw'),
      file('x1', 'other'),
      file('t1', ''),
    ],
    folders: [
      { id: 'trips', name: 'Trips', sealed: true },
      { id: 'photos', name: 'Photos', parent_id: 'trips', sealed: true },
      { id: 'raw', name: 'Raw', parent_id: 'photos', sealed: true },
      { id: 'other', name: 'Other', sealed: true },
    ],
    shareLists: new Map([
      ['trips', { people: people(CAROL), left: [] }],
      ['photos', { people: people(ALICE, BOB), left: [{ d: 'x1', id: 'id-x1', people: [ALICE] }] }],
      ['raw', { people: people(ALICE), left: [] }],
    ]),
    stopJobs: new Map(),
    unreadable: [],
    shape: 'sealed',
    ...over,
  } as unknown as DriveSnapshot
}

describe('who can open what', () => {
  it('counts what is in a folder at any depth, Trash left out', () => {
    expect(folderContents(drive(), 'photos')).toEqual({ files: 2, subfolders: 1 })
    expect(folderContents(drive(), 'trips')).toEqual({ files: 2, subfolders: 2 })
  })

  it('names the people, the shared folders above, and the files moved out', () => {
    const a = folderAccess(drive(), 'photos')
    expect(a.people.map((p) => p.pubkey)).toEqual([ALICE, BOB])
    expect(a.through).toEqual([{ id: 'trips', name: 'Trips', people: [CAROL] }])
    expect(a.left).toEqual([{ d: 'x1', name: 'x1', people: [ALICE] }])
    expect([a.stop, a.blockedBy]).toEqual([undefined, undefined])
  })

  it('a stop above or inside blocks, and is named; its own is the stop itself', () => {
    const stopped = (id: string) => drive({ stopJobs: new Map([[id, { folderId: id, removed: [ALICE] }]]) as never })
    expect(folderAccess(stopped('raw'), 'photos').blockedBy).toEqual({ id: 'raw', name: 'Raw' })
    expect(folderAccess(stopped('trips'), 'photos').blockedBy).toEqual({ id: 'trips', name: 'Trips' })
    expect(folderAccess(stopped('other'), 'photos').blockedBy).toBeUndefined()
    expect(folderAccess(stopped('photos'), 'photos')).toMatchObject({ stop: { removed: [ALICE] } })
    expect(folderAccess(stopped('photos'), 'photos').blockedBy).toBeUndefined()
  })

  it('a file: open through every shared folder it is in, and those it was moved out of', () => {
    const d = drive()
    expect(fileAccess(d, d.files[2]).through.map((f) => f.name)).toEqual(['Raw', 'Photos', 'Trips'])
    expect(fileAccess(d, d.files[3])).toEqual({ through: [], movedOutOf: [{ id: 'photos', name: 'Photos', people: [ALICE] }] })
  })

  it('a move: what it leaves and what it comes into, not the shared folders it stays in', () => {
    const d = drive()
    const [p1, , r1, , t1] = d.files
    expect(leavingBy(d, r1, 'photos').map((f) => f.name)).toEqual(['Raw'])
    expect(leavingBy(d, r1, '').map((f) => f.name)).toEqual(['Raw', 'Photos', 'Trips'])
    expect(leavingBy(d, p1, 'raw')).toEqual([])
    expect(leavingBy(d, t1, 'raw')).toEqual([])
    expect(enteringBy(d, t1, 'photos').map((f) => f.name)).toEqual(['Photos', 'Trips'])
    expect(enteringBy(d, r1, 'photos')).toEqual([])
    expect(peopleIn(d, 'raw')).toBe(3) // Alice has two of them, and counts once
    expect(peopleIn(d, 'other')).toBe(0)
  })

  it('half sealed is not sealed; a share list that cannot be read is said', () => {
    expect(isFullySealed(drive())).toBe(true)
    expect(isFullySealed(drive({ files: [file('o1', '', { sealed: false })] }))).toBe(false)
    expect(isFullySealed(drive({ shape: 'legacy' }))).toBe(false)
    expect(accessUnknown(drive())).toBe(false)
    expect(accessUnknown(drive({ unreadable: [{ kind: 30079, d: 'x', reason: 'stop: odd' }] }))).toBe(true)
  })
})

describe('what stopping will do', () => {
  const shares = [
    { id: '1', pubkey: ALICE, type: 'file' as const, target: 'id-p1' },
    { id: '2', pubkey: BOB, type: 'file' as const, target: 'id-p1' },
    { id: '3', pubkey: ALICE, type: 'file' as const, target: 'id-t1' },
  ]
  it('counts Trash, subfolders, files moved out and files that cannot be read', () => {
    const d = drive({ unreadable: [{ kind: 30078, d: 'u', reason: 'x', in: 'raw' }, { kind: 30078, d: 'v', reason: 'x', in: 'other' }] })
    expect(stopPlan(d, shares, 'photos', [ALICE])).toEqual({
      files: 5, size: 400, room: 100, versions: 2, stay: [BOB], own: [{ id: 'raw', name: 'Raw', pubkey: ALICE }], fileShares: 1, above: [],
    })
  })
  it('a file moved out counts only for the people who can open it', () => {
    expect(stopPlan(drive(), [], 'photos', [BOB])).toMatchObject({ files: 3, own: [], stay: [ALICE] })
  })
  it('names the folder above that is shared with the same person', () => {
    expect(stopPlan(drive(), [], 'raw', [CAROL]).above).toEqual([{ id: 'trips', name: 'Trips' }])
  })
})
