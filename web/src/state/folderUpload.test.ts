// Spec R19: a dropped folder, seen file by file, with its failures.
import { expect, it, vi } from 'vitest'
import type { UploadItem } from '@cloistr/stash-core/upload'
import { readDropped, uploadDropped, type FolderUploadSteps } from './folderUpload'

const file = (name: string, readable = true) =>
  ({ name, isFile: true, isDirectory: false, file: (ok: (f: File) => void, no: (e: Error) => void) => (readable ? ok(new File([name], name)) : no(new Error('gone'))) }) as unknown as FileSystemEntry
const dir = (name: string, ...children: FileSystemEntry[]) => {
  const portions = [children.slice(0, 1), children.slice(1), []]
  return { name, isFile: false, isDirectory: true, createReader: () => ({ readEntries: (ok: (e: FileSystemEntry[]) => void) => ok(portions.shift() ?? []) }) } as unknown as FileSystemEntry
}

function run(entries: FileSystemEntry[], over: Partial<FolderUploadSteps> = {}) {
  const seen: UploadItem[] = []
  const sent: Array<[string | null, string[]]> = []
  let n = 0
  const steps: FolderUploadSteps = {
    folder: async (name, parent) => `${parent ?? ''}/${name}`,
    // As stash-core does: the whole queue first, then one after the other.
    upload: async (files, folderId, { onItem, isCancelled }) => {
      const items = files.map((f): UploadItem => ({ id: `core${n++}`, fileId: 'x', name: f.name, size: f.size, status: 'pending', progress: 0, error: null }))
      items.forEach((i) => onItem({ ...i }))
      for (const i of items) {
        i.status = isCancelled(i.id) ? 'cancelled' : i.name === 'bad' ? 'error' : 'success'
        onItem({ ...i })
      }
      sent.push([folderId, items.filter((i) => i.status === 'success').map((i) => i.name)])
      return items
    },
    onItem: (i) => void seen.push(i),
    isCancelled: () => false,
    assertAccount: () => {},
    ...over,
  }
  const done = readDropped(entries).then((d) => uploadDropped(d, null, steps))
  return { done, seen, sent }
}
const said = (items: UploadItem[]) => items.map((i) => `${i.name} ${i.status}`)

it('every file is listed before the first one is sent, under its path, and lands in its folder', async () => {
  const { done, seen, sent } = run([dir('tree', file('a'), file('b'), dir('sub', file('a'))), file('loose')])
  expect(said(await done)).toEqual(['loose success', 'tree/a success', 'tree/b success', 'tree/sub/a success'])
  expect(said(seen.slice(0, 4)).every((s) => s.endsWith('pending'))).toBe(true)
  expect(new Set(seen.map((i) => i.id)).size).toBe(4)
  expect(sent).toEqual([[null, ['loose']], ['/tree', ['a', 'b']], ['/tree/sub', ['a']]])
})

it('says which files failed, could not be read, or had no folder; the others go on', async () => {
  const { done } = run([dir('one', file('bad'), file('lost', false)), dir('two', file('c')), dir('three', file('d'))], {
    folder: async (name) => {
      if (name === 'two') throw new Error('relay')
      return name
    },
  })
  const items = await done
  expect(said(items).sort()).toEqual(['one/bad error', 'one/lost error', 'three/d success', 'two/c error'])
  expect(items.find((i) => i.name === 'two/c')?.error).toContain('“two” could not be made')
})

it('a waiting file in a later folder can be cancelled', async () => {
  let cancel = ''
  const { done, seen, sent } = run([dir('one', file('a')), dir('two', file('b'))], {
    folder: async (name) => {
      cancel = seen.find((i) => i.name === 'two/b')!.id
      return name
    },
    isCancelled: (id) => id === cancel,
  })
  expect(said(await done)).toEqual(['one/a success', 'two/b cancelled'])
  expect(sent).toEqual([['one', ['a']], ['two', []]])
})

it('stops when the account changes, before a folder is made for the next one', async () => {
  const folder = vi.fn(async (name: string) => name)
  const { done } = run([dir('one', file('a'))], { folder, assertAccount: () => { throw new Error('changed') } })
  await expect(done).rejects.toThrow('changed')
  expect(folder).not.toHaveBeenCalled()
})
