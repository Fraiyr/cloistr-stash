import { readFileBytes } from '@cloistr/stash-core/fileKey'
import { logActivity } from '@cloistr/stash-core/activity'
import type { StashFile } from '../state/types'

/**
 * Fetch, decrypt and save one file through a browser download, then log it.
 * The one download path for the file menu, File Info and the d shortcut.
 * Throws if the file cannot be read, so the caller can tell the user.
 */
export async function downloadFile(file: StashFile): Promise<void> {
  const data = await readFileBytes(file)
  const mimeType = (file.mime_type as string | undefined) ?? 'application/octet-stream'
  // Copy out exactly this view's bytes: `data` may be a window into a larger
  // buffer, and handing the whole buffer to the Blob would save extra bytes.
  const bytes = data.slice()
  const blob = new Blob([bytes.buffer as ArrayBuffer], { type: mimeType })
  const blobUrl = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = blobUrl
  anchor.download = file.name ?? file.sha256
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  setTimeout(() => URL.revokeObjectURL(blobUrl), 10_000)
  logActivity('download', { name: file.name ?? 'file' })
}
