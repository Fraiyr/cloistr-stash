import type { UploadItem } from '@cloistr/stash-core/upload'

const FINAL = new Set(['success', 'duplicate', 'error', 'cancelled'])

/** busy: still running; done: every upload succeeded; attention: finished with a failure or duplicate. */
export function uploadsSettled(items: Pick<UploadItem, 'status'>[]): 'busy' | 'done' | 'attention' {
  if (items.some((i) => !FINAL.has(i.status))) return 'busy'
  // A cancel was the user's own choice: it needs no further attention.
  return items.every((i) => i.status === 'success' || i.status === 'cancelled') ? 'done' : 'attention'
}
