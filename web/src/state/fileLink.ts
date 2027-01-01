// An address that opens one of the signed-in person's own files in Stash:
// <stash>/#file=<sha256 of the stored data>. In the fragment, which browsers
// never send, so no server log says who opened which file. It gives nobody
// access: Stash looks the hash up in the drive of whoever is signed in.

import type { DriveSnapshot } from '@cloistr/stash-core/drive'
import type { StashFile } from '@cloistr/stash-core/types'

export const fileLink = (stashOrigin: string, sha256: string) => `${stashOrigin}/#file=${sha256}`

/** The hash a page address names, or null. */
export function linkedSha(fragment: string): string | null {
  return /^#file=([0-9a-f]{64})$/.exec(fragment)?.[1] ?? null
}

/** The file that has this data, now or in an earlier version; not from Trash. */
export function findLinked(drive: DriveSnapshot, sha256: string): StashFile | undefined {
  const live = drive.files.filter((f) => !f.deleted_at)
  return (
    live.find((f) => f.sha256 === sha256) ??
    live.find((f) => ((f.versions ?? []) as { sha256?: string }[]).some((v) => v.sha256 === sha256))
  )
}
