import type { SortPrefs, StashFile } from './types'

/** The files as they stand on screen: with the tag, in the chosen order. */
export function shownFiles(files: StashFile[], tag: string, { field, dir }: SortPrefs): StashFile[] {
  const by = (a: StashFile, b: StashFile) =>
    field === 'name'
      ? (a.name ?? '').localeCompare(b.name ?? '', undefined, { sensitivity: 'base' })
      : field === 'date'
        ? Number(a.created_at ?? 0) - Number(b.created_at ?? 0)
        : Number(a.size ?? 0) - Number(b.size ?? 0)
  return (tag ? files.filter((f) => (f.tags ?? []).includes(tag)) : [...files]).sort((a, b) => (dir === 'asc' ? by(a, b) : -by(a, b)))
}
