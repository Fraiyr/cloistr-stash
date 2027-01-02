// Upload button (file picker) + floating progress panel. Encryption + upload
// run in the store via the ported upload pipeline. Only shown in my-files.

import { useEffect, useRef, useState } from 'react'
import { useStash } from '../state/useStash'
import { uploadsSettled } from './uploadPanel'

/** How long a panel of finished, all-successful uploads stays up. */
const AUTO_HIDE_MS = 4000

/** Statuses an upload can still be cancelled in: nothing has been sent yet. */
export const CANCELLABLE = new Set(['pending', 'encrypting', 'hashing'])

/** "Encrypting 34%" for files over 1 MB while progress is known (spec R17). */
export function uploadStatusText(item: { status: string; size: number; progress: number }, label: string): string {
  if (item.size > 1024 * 1024 && item.progress > 0 && item.progress < 100) return `${label} ${item.progress}%`
  return label
}

export function UploadButton() {
  const { uploadFiles, view } = useStash()
  const inputRef = useRef<HTMLInputElement>(null)
  if (view !== 'my-files') return null

  return (
    <>
      <button type="button" className="upload-btn" onClick={() => inputRef.current?.click()}>
        ⬆ Upload
      </button>
      <input
        ref={inputRef}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            void uploadFiles(Array.from(e.target.files))
          }
          e.target.value = ''
        }}
      />
    </>
  )
}

const LABELS: Record<string, string> = {
  pending: 'Queued',
  encrypting: 'Encrypting',
  hashing: 'Hashing',
  uploading: 'Uploading',
  publishing: 'Publishing',
  success: 'Done',
  duplicate: 'Duplicate',
  error: 'Failed',
  cancelled: 'Cancelled',
}

export function UploadProgress() {
  const { uploadItems, dismissUploads, cancelUpload } = useStash()
  // Files the user cancelled while they were encrypting or hashing: shown as
  // "Cancelling…" at once, until the upload loop reports them cancelled.
  const [cancelling, setCancelling] = useState<ReadonlySet<string>>(new Set())
  const settled = uploadsSettled(uploadItems)

  // All done and nothing failed: hide after a moment. A failure stays up
  // until closed, so it cannot be missed.
  useEffect(() => {
    if (uploadItems.length === 0 || settled !== 'done') return
    const timer = setTimeout(dismissUploads, AUTO_HIDE_MS)
    return () => clearTimeout(timer)
  }, [uploadItems, settled, dismissUploads])

  if (uploadItems.length === 0) return null

  const failed = uploadItems.filter((i) => i.status === 'error' || i.status === 'duplicate').length
  const finished = failed + uploadItems.filter((i) => i.status === 'success' || i.status === 'cancelled').length

  return (
    <div className="upload-progress" role="region" aria-label="Uploads">
      <div className="upload-progress-title">
        {/* Read out by itself: with the list in it, every file's every step was. */}
        <span role="status">
          Uploads{uploadItems.length > 1 && `: ${finished} of ${uploadItems.length}`}
          {failed > 0 && `, ${failed} not uploaded`}
        </span>
        <button type="button" className="upload-progress-close" aria-label="Close uploads" onClick={dismissUploads}>
          &times;
        </button>
      </div>
      <ul className="upload-progress-list">
        {uploadItems.map((item) => (
          <li key={item.id} className={`upload-progress-item status-${item.status}`}>
            <span className="upload-progress-name">{item.name}</span>
            <span className="upload-progress-status">
              {item.status === 'error' || item.status === 'duplicate'
                ? item.error || LABELS[item.status]
                : cancelling.has(item.id) && CANCELLABLE.has(item.status)
                  ? 'Cancelling…'
                  : uploadStatusText(item, LABELS[item.status] || item.status)}
            </span>
            {CANCELLABLE.has(item.status) && !cancelling.has(item.id) && (
              <button
                type="button"
                className="upload-progress-cancel"
                aria-label={`Cancel upload of ${item.name}`}
                onClick={() => {
                  setCancelling((prev) => new Set(prev).add(item.id))
                  cancelUpload(item.id)
                }}
              >
                Cancel
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
