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

import { useDialog } from './useDialog'
import { plainError } from '@cloistr/stash-core/plainError'
import { e2eBadgeTitle } from './metadataNotice'
import { downloadFile } from './downloadFile'
import { useEscapeToClose } from './useEscapeToClose'
import { useEffect, useRef, useState } from 'react'
import type { StashFile } from '../state/types'
import { formatFileSize } from './format'
import { PUBLIC_BLOB_HOST, publicUrlForFile, findPublicUrl, checkPublished, type PublicState } from '@cloistr/stash-core/publish'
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
}

export function FileInfoModal({ file, onClose, onPreview, onShare, onVersions, onDelete, onEncryptionInfo }: FileInfoModalProps) {
  useEscapeToClose(!!file, onClose)
  const dialog = useDialog(!!file, `File info: ${file?.name ?? ''}`)
  const [downloading, setDownloading] = useState(false)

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
    try {
      await downloadFile(file)
    } catch (err) {
      console.error('Download failed:', err)
    } finally {
      setDownloading(false)
    }
  }

  // Public link. The URL is DERIVED from the plaintext's hash rather than stored
  // separately. Most records do not hold that hash, which would tell anybody
  // what the file is; then it is worked out from the file when asked for. And whether it is currently served is asked of the
  // server rather than cached — a stale "published" flag would hand the user a
  // link that 404s, which is worse than showing nothing.
  const [found, setFound] = useState<{ file: StashFile; url: string | null } | null>(null)
  const [finding, setFinding] = useState(false)
  const [findError, setFindError] = useState<string | null>(null)
  const publicUrl = file ? (publicUrlForFile(file) ?? (found?.file === file ? found.url : null)) : null
  const shown = useRef(file)
  shown.current = file
  useEffect(() => {
    setFinding(false)
    setFindError(null)
  }, [file])
  const findLink = async (of: StashFile) => {
    setFinding(true)
    setFindError(null)
    try {
      const url = await findPublicUrl(of)
      if (shown.current === of) setFound({ file: of, url })
    } catch (err) {
      if (shown.current === of) setFindError(`Could not check: ${plainError(err)}`)
    } finally {
      if (shown.current === of) setFinding(false)
    }
  }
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
    <div {...dialog} id="file-info-modal" className={`modal${isOpen ? '' : ' hidden'}`}>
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
            {file && !publicUrl && PUBLIC_BLOB_HOST && (
              <>
                <dt>Public link</dt>
                <dd>
                  <button type="button" className="selection-btn" id="file-info-find-public" disabled={finding} onClick={() => void findLink(file)}>
                    {finding ? 'Checking…' : 'Check whether it is public'}
                  </button>
                  {findError && <span className="file-info-muted" role="alert"> {findError}</span>}
                </dd>
              </>
            )}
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
