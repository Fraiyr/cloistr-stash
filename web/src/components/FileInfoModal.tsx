// File info modal – ported from legacy showFileInfo() in app.js.
//
// Legacy behaviour reproduced here:
//   • showFileInfo() populated five metadata fields: name, size, MIME type,
//     created_at timestamp, encrypted flag, truncated sha256 hash.
//   • Modal footer had six action buttons: Preview, Download, Share, Public
//     Link, Version History, Delete. Public Link IS now ported (see the
//     "Public link" row below): the operator asked how to retrieve a published
//     file's link without re-running the whole "Share publicly" flow, and the
//     answer was that you could not.
//   • Clicking any filename text in the file list opened the info modal.
//
// DOM structure intentionally matches the Playwright spec
// (tests/e2e/modals-features.spec.js:404):
//   #file-info-modal  →  always attached, class includes "hidden" when closed
//   .modal-header h2  →  text "File Info"
//
// The download action fetches and decrypts (when needed) the blob and triggers
// a browser anchor-click download – the same pipeline as the legacy downloadFile().

import { e2eBadgeTitle } from './metadataNotice'
import { ContentsGoneError } from '@cloistr/stash-core/fileKey'
import { downloadFile } from './downloadFile'
import { useEscapeToClose } from './useEscapeToClose'
import { useEffect, useState } from 'react'
import type { StashFile } from '../state/types'
import { formatFileSize } from './format'
import { publicUrlForFile, checkPublished, type PublicState } from '@cloistr/stash-core/publish'
import { logActivity } from '@cloistr/stash-core/activity'

// ─── download helper ─────────────────────────────────────────────────────────


// ─── component ───────────────────────────────────────────────────────────────

export interface FileInfoModalProps {
  file: StashFile | null
  onClose: () => void
  onPreview: (file: StashFile) => void
  onShare: (file: StashFile) => void
  onVersions: (file: StashFile) => void
  onDelete: (file: StashFile) => void
  /** Opens the key-chain explanation (moved here from the file menu, spec R44). */
  onEncryptionInfo?: (file: StashFile) => void
  /** The contents are no longer stored: offer to remove the file. */
  onGone?: (file: StashFile) => void
}

export function FileInfoModal({ file, onClose, onPreview, onShare, onVersions, onDelete, onEncryptionInfo, onGone }: FileInfoModalProps) {
  useEscapeToClose(!!file, onClose)
  const [downloading, setDownloading] = useState(false)
  const [failure, setFailure] = useState<{ text: string; gone: boolean } | null>(null)
  useEffect(() => setFailure(null), [file])

  const isOpen = !!file

  const hash = file?.sha256 ?? '-'
  const hashShort = hash.length > 24 ? `${hash.slice(0, 16)}...${hash.slice(-8)}` : hash
  const created = file?.created_at
    ? new Date((file.created_at as number) * 1000).toLocaleString()
    : 'Unknown'
  const isEncrypted = file ? file.encrypted !== false : false
  const type = (file?.mime_type ?? (file?.mimeType as string | undefined) ?? 'Unknown') as string

  async function handleDownload() {
    if (!file || downloading) return
    setDownloading(true)
    setFailure(null)
    try {
      await downloadFile(file)
    } catch (err) {
      console.error('Download failed:', err)
      setFailure({ text: (err as Error).message, gone: err instanceof ContentsGoneError })
    } finally {
      setDownloading(false)
    }
  }

  // Public link. The URL is DERIVED from the stored plaintext hash rather than
  // stored separately, and whether it is currently served is asked of the
  // server rather than cached — a stale "published" flag would hand the user a
  // link that 404s, which is worse than showing nothing.
  const publicUrl = file ? publicUrlForFile(file) : null
  const [publicState, setPublicState] = useState<PublicState>('unknown')
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!isOpen || !publicUrl) return
    let cancelled = false
    setPublicState('unknown')
    void checkPublished(publicUrl).then((s) => {
      if (!cancelled) setPublicState(s)
    })
    return () => {
      cancelled = true
    }
  }, [isOpen, publicUrl])

  // The modal is ALWAYS rendered so #file-info-modal is always attached to the
  // DOM. Playwright spec checks toBeAttached() + toHaveClass(/hidden/).
  return (
    <div id="file-info-modal" className={`modal${isOpen ? '' : ' hidden'}`}>
      <div className="modal-content">
        <div className="modal-header">
          <h2>File Info</h2>
          <button
            type="button"
            className="modal-close"
            id="file-info-modal-close"
            onClick={onClose}
            aria-label="Close file info"
          >
            &times;
          </button>
        </div>

        <div className="modal-body">
          <dl className="file-info">
            <dt>Name</dt>
            <dd>{file?.name ?? '—'}</dd>
            <dt>Size</dt>
            <dd>{file?.size !== undefined ? formatFileSize(file.size) : '—'}</dd>
            <dt>Type</dt>
            <dd>{type}</dd>
            <dt>Created</dt>
            <dd>{created}</dd>
            {publicUrl && (
              <>
                <dt>Public link</dt>
                <dd>
                  {publicState === 'published' ? (
                    <span className="file-info-public">
                      <code
                        className="file-info-public-url"
                        id="file-info-public-url"
                        title={publicUrl}
                      >
                        {publicUrl}
                      </code>
                      <button
                        type="button"
                        className="selection-btn"
                        id="file-info-copy-public"
                        onClick={() => {
                          void navigator.clipboard.writeText(publicUrl).then(() => {
                            setCopied(true)
                            setTimeout(() => setCopied(false), 2000)
                          })
                        }}
                      >
                        {copied ? 'Copied' : 'Copy'}
                      </button>
                    </span>
                  ) : publicState === 'not-published' ? (
                    <span className="file-info-muted">Not shared publicly</span>
                  ) : (
                    // NOT "not published": we could not ask. Saying otherwise
                    // would tell the user a public file is private.
                    <span className="file-info-muted">Checking…</span>
                  )}
                </dd>
              </>
            )}
          </dl>
          {failure && (
            <p className="share-status error" role="alert">
              {failure.text}{' '}
              {failure.gone && file && onGone && (
                <button type="button" className="selection-btn danger" onClick={() => onGone(file)}>
                  Remove from list…
                </button>
              )}
            </p>
          )}
          {/* Technical details, out of the way unless wanted (spec R44). */}
          <details className="file-info-details">
            <summary>Details</summary>
            <dl className="file-info">
              <dt>Encrypted</dt>
              <dd>{isEncrypted && file ? e2eBadgeTitle(file) : 'No'}</dd>
              <dt>Hash</dt>
              <dd title={hash}>
                <code>{hashShort}</code>
              </dd>
            </dl>
            {onEncryptionInfo && file && (
              <button type="button" className="selection-btn" onClick={() => onEncryptionInfo(file)}>
                Encryption info…
              </button>
            )}
          </details>
        </div>

        <div className="modal-footer file-info-actions">
          <button
            type="button"
            className="selection-btn"
            id="file-info-preview"
            title="Preview file"
            disabled={!file}
            onClick={() => {
              if (file) { onClose(); onPreview(file) }
            }}
          >
            Preview
          </button>
          <button
            type="button"
            className="selection-btn"
            id="file-info-download"
            title="Download file"
            disabled={!file || downloading}
            onClick={() => void handleDownload()}
          >
            {downloading ? 'Downloading...' : 'Download'}
          </button>
          <button
            type="button"
            className="selection-btn"
            id="file-info-share"
            title="Share with others"
            disabled={!file}
            onClick={() => {
              if (file) { onClose(); onShare(file) }
            }}
          >
            Share
          </button>
          <button
            type="button"
            className="selection-btn"
            id="file-info-history"
            title="Version history"
            disabled={!file}
            onClick={() => {
              if (file) { onClose(); onVersions(file) }
            }}
          >
            History
          </button>
          <button
            type="button"
            className="selection-btn danger"
            id="file-info-delete"
            title="Delete file"
            disabled={!file}
            onClick={() => {
              if (file) { onClose(); onDelete(file) }
            }}
          >
            Delete
          </button>
        </div>
      </div>
    </div>
  )
}
