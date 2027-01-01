// Found on the 2026-12-29 live walk (spec R25): deleting an old-shape folder
// published a kind 5 for the folder only, so its files kept pointing at a
// folder that was gone: not in My Files, not in Trash. A sealed folder took
// its files with it for good. The confirm box said neither. Now every file
// under the folder goes to Trash, at the root, BEFORE the folder goes.
import { describe, it, expect, vi, beforeEach } from 'vitest'

const { ME, calls, failOn, sealed } = vi.hoisted(() => ({
  ME: 'a'.repeat(64),
  calls: [] as string[],
  failOn: { id: '' },
  sealed: { ids: new Set<string>() },
}))

vi.mock('./authBridge', () => ({
  authPort: {
    isConnected: true,
    pubkey: ME,
    signEvent: async (e: Record<string, unknown>) => ({ ...e, id: 'id', sig: 'sig', pubkey: ME }),
    publishEvent: async (e: { kind: number; tags: string[][] }) => {
      calls.push(`publish:${e.kind}:${e.tags.filter((t) => t[0] === 'a').map((t) => t[1].split(':').slice(0, 1) + ':' + t[1].split(':')[2]).sort().join(',')}`)
    },
  },
  getSigner: () => ({}),
}))
vi.mock('./editEvent', async (orig) => ({
  ...((await orig()) as object),
  editOwnEvent: async (_kind: number, id: string, change: (d: { content: Record<string, unknown>; tags: string[][] }) => unknown) => {
    if (id === failOn.id) throw new Error('relay has no record')
    const draft = { content: {} as Record<string, unknown>, tags: [['d', id], ['folder', 'x'], ['owner_key', 'ENV']] }
    await change(draft)
    calls.push(`file:${id}:folder=${draft.tags.find((t) => t[0] === 'folder')?.[1] ?? 'root'}:trashed=${'deleted_at' in draft.content}`)
  },
}))
const { shared } = vi.hoisted(() => ({ shared: { on: false } }))
vi.mock('./driveWrite', () => ({
  assertNotShared: async () => {
    if (shared.on) throw new Error('stop sharing it first')
  },
  updateFile: async (_c: unknown, ref: { id: string }, change: (m: Record<string, unknown>) => Record<string, unknown>) => {
    const m = change({ folderId: 'x' })
    calls.push(`sealed-file:${ref.id}:folder=${m.folderId ?? 'root'}:trashed=${!!m.deletedAt}`)
  },
  deleteFolder: async (_c: unknown, ref: { id: string }, _p: unknown, sub: { folders: { id: string }[]; files: { id: string }[] }) => {
    calls.push(`sealed-folder:${ref.id}:folders=${sub.folders.map((f) => f.id).join(',')}:files=${sub.files.map((f) => f.id).join(',')}`)
  },
}))
vi.mock('./sealedDrive', () => ({
  writeContext: async () => ({}),
  fileRef: (f: { id: string }) => ({ id: f.id }),
  folderRef: (id: string) => ({ id }),
  sealedFolder: (id: string) => (sealed.ids.has(id) ? { id, parent_id: null } : undefined),
  subtreeOf: () => ({ folders: [{ id: 'sub' }], files: [{ id: 'in-sub' }] }),
  writesSealed: async () => false,
}))

import { deleteFolders, restoreFile } from './operations'
import type { StashFile, StashFolder } from './types'

const folder = (id: string, parent_id: string | null, s = false) => ({ id, parent_id, name: id, sealed: s }) as unknown as StashFolder
const file = (id: string, folder_id: string, more: object = {}) => ({ id, folder_id, name: id, sha256: id, ...more }) as unknown as StashFile

beforeEach(() => {
  calls.length = 0
  failOn.id = ''
  sealed.ids.clear()
})

describe('deleting a folder sends its files to Trash', () => {
  const drive = {
    folders: [folder('dir', null), folder('sub', 'dir'), folder('other', null)],
    files: [file('top', 'dir'), file('deep', 'sub'), file('already', 'dir', { deleted_at: 5 }), file('elsewhere', 'other'), file('at-root', '')],
    unreadable: [],
  }

  it('old shape: every file at any depth goes to Trash at the root, then the folder and its subfolders', async () => {
    await deleteFolders(['dir'], drive)
    expect(calls).toEqual([
      'file:top:folder=root:trashed=true',
      'file:deep:folder=root:trashed=true',
      'file:already:folder=root:trashed=false', // in Trash already: keeps its own date
      'publish:5:30079:dir,30079:sub',
    ])
  })

  it('a file that cannot be moved keeps the folder: nothing is stranded', async () => {
    failOn.id = 'deep'
    await expect(deleteFolders(['dir'], drive)).rejects.toThrow('relay has no record')
    expect(calls.some((c) => c.startsWith('publish:5'))).toBe(false)
  })

  it('a shared one is refused before any of its files is moved', async () => {
    sealed.ids.add('dir')
    shared.on = true
    const drive = { folders: [folder('dir', null, true)], files: [file('in-dir', 'dir', { sealed: true })], unreadable: [] }
    await expect(deleteFolders(['dir'], drive).finally(() => (shared.on = false))).rejects.toThrow('stop sharing it first')
    expect(calls).toEqual([])
  })

  it('sealed: the files are trashed first and the folder delete no longer names them', async () => {
    sealed.ids.add('dir').add('sub')
    await deleteFolders(['dir'], {
      folders: [folder('dir', null, true), folder('sub', 'dir', true)],
      files: [file('in-sub', 'sub', { sealed: true })],
      unreadable: [],
    })
    expect(calls).toEqual(['sealed-file:in-sub:folder=root:trashed=true', 'sealed-folder:dir:folders=sub:files='])
  })

  // Review: a sealed file that cannot be read now is not in `files`, so it
  // would stay behind, pointing at a folder that is gone.
  it('anyway: the readable files go to Trash, then the folder goes (spec R48)', async () => {
    sealed.ids.add('dir')
    const files = [file('ok', 'dir', { sealed: true })]
    const d = { folders: [folder('dir', null, true)], files, unreadable: [{ d: 'x' }] }
    const err = (await deleteFolders(['dir'], d).catch((e: unknown) => e)) as { ids: string[] }
    expect([err.ids, calls]).toEqual([['x'], []])
    // Agreed for one, two unreadable now: refused anew, nothing gone.
    await expect(deleteFolders(['dir'], { ...d, unreadable: [{ d: 'x' }, { d: 'y' }] }, { agreed: ['x'] })).rejects.toMatchObject({ ids: ['x', 'y'] })
    expect(calls).toEqual([])
    await deleteFolders(['dir'], d, { agreed: ['x'] })
    expect(calls.map((c) => c.split(':').slice(0, 2).join(':'))).toEqual(['sealed-file:ok', 'sealed-folder:dir'])
  })

  it('sealed: refuses before touching anything while part of the drive cannot be read', async () => {
    sealed.ids.add('dir')
    const partial = {
      folders: [folder('dir', null, true)],
      files: [file('ok', 'dir', { sealed: true })],
      unreadable: [{ kind: 30078, d: 'x', reason: 'signer down' }],
    }
    await expect(deleteFolders(['dir'], partial)).rejects.toThrow(/Nothing was deleted/)
    // Its name is sealed too, so the record's short id stands in for it, with what to do.
    const said = await deleteFolders(['dir'], { ...partial, unreadable: [{ d: 'abcdef0123456789' }] }).catch((e: Error) => e.message)
    expect(said).toMatch(/1 file .*record abcdef01/)
    expect(said).toMatch(/signer.*reload/)
    expect(said).toMatch(/one by one/)
    expect(calls).toEqual([])
  })

  // Review on !284: with the signer unreachable a sealed folder is not in the
  // listing, so a deletion of its plain id was published and reported as done.
  it('a folder that is not in the listing is refused, not announced as deleted', async () => {
    await expect(deleteFolders(['dir'], { folders: [], files: [], unreadable: [{ d: 'aaaaaaaa1' }] })).rejects.toThrow(/Nothing was deleted.*try again/)
    await expect(deleteFolders(['other', 'gone'], drive)).rejects.toThrow(/Nothing was deleted/)
    expect(calls).toEqual([])
  })

  it('a folder selected together with its own subfolder is deleted once', async () => {
    await deleteFolders(['dir', 'sub'], { folders: drive.folders, files: [], unreadable: [] })
    expect(calls).toEqual(['publish:5:30079:dir,30079:sub'])
  })
})

describe('restoring a file whose folder is gone', () => {
  it('comes back at the root; one whose folder exists stays in it', async () => {
    await restoreFile(file('a', 'gone'), true)
    await restoreFile(file('b', 'dir'))
    expect(calls).toEqual(['file:a:folder=root:trashed=false', 'file:b:folder=x:trashed=false'])
  })
})
