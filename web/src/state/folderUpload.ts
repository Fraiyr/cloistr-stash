// Uploading dropped folders (spec R19). Every file is in the uploads panel from
// the start, under its path, and one that does not make it stays there with the
// reason. Dropping the same folder again completes it: folders that are there
// are used, and files that are there are skipped.

import type { UploadItem } from '@cloistr/stash-core/upload'

export interface DroppedFolder {
  name: string
  files: { path: string; file: File }[]
  folders: DroppedFolder[]
}

export interface Dropped {
  top: DroppedFolder
  /** Paths the browser would not read. */
  unreadable: string[]
}

const fileOf = (entry: FileSystemFileEntry) => new Promise<File>((res, rej) => entry.file(res, rej))

async function childrenOf(dir: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = dir.createReader()
  const all: FileSystemEntry[] = []
  for (;;) {
    // A browser hands them over in portions.
    const some = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej))
    if (some.length === 0) return all
    all.push(...some)
  }
}

export async function readDropped(entries: FileSystemEntry[]): Promise<Dropped> {
  const unreadable: string[] = []
  const read = async (name: string, at: string, list: FileSystemEntry[]): Promise<DroppedFolder> => {
    const folder: DroppedFolder = { name, files: [], folders: [] }
    for (const entry of list) {
      const path = at + entry.name
      try {
        if (entry.isFile) folder.files.push({ path, file: await fileOf(entry as FileSystemFileEntry) })
        else folder.folders.push(await read(entry.name, `${path}/`, await childrenOf(entry as FileSystemDirectoryEntry)))
      } catch (err) {
        console.warn('readDropped: could not read', path, err)
        unreadable.push(path)
      }
    }
    return folder
  }
  return { top: await read('', '', entries), unreadable }
}

export interface FolderUploadSteps {
  /** The id of the folder `name` in `parentId`, made if it is not there. */
  folder: (name: string, parentId: string | null) => Promise<string>
  /** stash-core's uploadFiles, into one folder. */
  upload: (
    files: File[],
    folderId: string | null,
    on: { onItem: (item: UploadItem) => void; isCancelled: (id: string) => boolean },
  ) => Promise<UploadItem[]>
  onItem: (item: UploadItem) => void
  isCancelled: (id: string) => boolean
  /** Throws once the account is no longer the one that dropped the files. */
  assertAccount: () => void
}

export async function uploadDropped({ top, unreadable }: Dropped, into: string | null, steps: FolderUploadSteps): Promise<UploadItem[]> {
  const { onItem, isCancelled, assertAccount } = steps
  const shown = new Map<string, UploadItem>()
  const show = (item: UploadItem) => {
    shown.set(item.id, item)
    onItem(item)
  }
  const line = (path: string, size: number, error: string | null = null): UploadItem => {
    const item: UploadItem = { id: crypto.randomUUID(), fileId: '', name: path, size, status: error ? 'error' : 'pending', progress: 0, error }
    show(item)
    return item
  }

  const lines = new Map<File, UploadItem>()
  const each = (folder: DroppedFolder, act: (f: DroppedFolder['files'][number]) => void) => {
    folder.files.forEach(act)
    folder.folders.forEach((f) => each(f, act))
  }
  each(top, ({ path, file }) => lines.set(file, line(path, file.size)))
  for (const path of unreadable) line(path, 0, 'Your browser could not read this from your device.')

  const failAll = (folder: DroppedFolder, reason: string) =>
    each(folder, ({ file }) => {
      const mine = lines.get(file)!
      show(isCancelled(mine.id) ? { ...mine, status: 'cancelled' } : { ...mine, status: 'error', error: reason })
    })

  const send = async (folder: DroppedFolder, folderId: string | null): Promise<void> => {
    if (folder.files.length > 0) {
      assertAccount()
      // The upload names its items itself, first of all in the order given.
      const lineOf = new Map<string, UploadItem>()
      await steps.upload(folder.files.map((f) => f.file), folderId, {
        onItem: (item) => {
          if (!lineOf.has(item.id)) lineOf.set(item.id, lines.get(folder.files[lineOf.size].file)!)
          const { id, name } = lineOf.get(item.id)!
          // Waiting there, but cancelled here already: that stays on screen.
          if (item.status === 'pending' && isCancelled(id)) return
          show({ ...item, id, name })
        },
        isCancelled: (id) => isCancelled(lineOf.get(id)?.id ?? id),
      })
    }
    for (const sub of folder.folders) {
      assertAccount()
      let id: string
      try {
        id = await steps.folder(sub.name, folderId)
      } catch (err) {
        console.error('uploadDropped: folder', sub.name, err)
        // An empty folder has no line of its own to say it on.
        if (sub.files.length + sub.folders.length === 0) line(sub.name, 0, 'This folder could not be made.')
        failAll(sub, `The folder “${sub.name}” could not be made.`)
        continue
      }
      await send(sub, id)
    }
  }
  await send(top, into)
  return [...shown.values()]
}
