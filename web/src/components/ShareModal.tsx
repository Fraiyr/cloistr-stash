// Share dialog: NIP-44 share to a recipient pubkey, or generate a public link
// (key-in-URL) with optional expiry. Calls the ported sharing.ts directly.

import { useState } from 'react'
import { Modal } from '@cloistr/ui/components'
import { Sharing } from '@cloistr/stash-core/sharing'
import { logActivity } from '@cloistr/stash-core/activity'
import type { StashFile, StashFolder } from '../state/types'

const EXPIRY_OPTIONS = [
  { label: 'Never', value: 0 },
  { label: '1 day', value: 86400 },
  { label: '7 days', value: 7 * 86400 },
  { label: '30 days', value: 30 * 86400 },
  { label: '90 days', value: 90 * 86400 },
] as const

/** Share a file (to a person, or by public link) or one of your folders (to a person). */
export function ShareModal({
  file = null,
  folder = null,
  onClose,
}: {
  file?: StashFile | null
  folder?: StashFolder | null
  onClose: () => void
}) {
  const [recipient, setRecipient] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const [link, setLink] = useState<string | null>(null)
  const [expirySeconds, setExpirySeconds] = useState<number>(0)

  if (!file && !folder) return null
  const name = file ? file.name : folder!.name

  const reset = () => {
    setRecipient('')
    setStatus(null)
    setLink(null)
    setBusy(false)
    setExpirySeconds(0)
  }

  const close = () => {
    reset()
    onClose()
  }

  const expiresAt = expirySeconds > 0 ? Math.floor(Date.now() / 1000) + expirySeconds : null

  const doShareToUser = async () => {
    const pubkey = recipient.trim()
    if (!pubkey) return
    setBusy(true)
    setStatus(null)
    try {
      if (folder) await Sharing.shareFolder(folder, pubkey, { expiresAt })
      else if (file) await Sharing.shareFile(file, pubkey, { expiresAt })
      logActivity('share', { name: name ?? (folder ? 'folder' : 'file') })
      setStatus(`Shared with ${pubkey.slice(0, 12)}…${expiresAt ? ` (expires ${new Date(expiresAt * 1000).toLocaleDateString()})` : ''}`)
    } catch (err) {
      setStatus(`Failed: ${(err as Error).message}`)
    } finally {
      setBusy(false)
    }
  }

  const doPublicLink = async () => {
    if (!file) return
    setBusy(true)
    setStatus(null)
    try {
      const result = await Sharing.generatePublicLink(file, window.location.origin, { expiresAt })
      setLink(result.url)
    } catch (err) {
      setStatus(`Failed: ${(err as Error).message}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal isOpen onClose={close} title={`Share ${folder ? 'folder ' : ''}"${name}"`} size="sm">
      {/* Expiry selector — shared across both share methods */}
      <div className="share-section">
        <label className="share-label" htmlFor="share-expiry">
          Expires
        </label>
        <select
          id="share-expiry"
          className="modal-input"
          value={expirySeconds}
          onChange={(e) => setExpirySeconds(Number(e.target.value))}
        >
          {EXPIRY_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>{opt.label}</option>
          ))}
        </select>
      </div>

      <div className="share-section">
        <label className="share-label" htmlFor="share-recipient">
          Share with a Nostr pubkey
        </label>
        <div className="share-row">
          <input
            id="share-recipient"
            className="modal-input"
            placeholder="npub… or hex pubkey"
            value={recipient}
            onChange={(e) => setRecipient(e.target.value)}
          />
          <button type="button" className="selection-btn primary" disabled={busy} onClick={doShareToUser}>
            Share
          </button>
        </div>
      </div>

      {file && (
      <div className="share-section">
          <label className="share-label">Public link (anyone with the link can decrypt)</label>
          <button type="button" className="selection-btn" disabled={busy} onClick={doPublicLink}>
            Generate public link
          </button>
          {link && (
            <input className="modal-input share-link" readOnly value={link} onFocus={(e) => e.target.select()} />
          )}
        </div>
      )}

      {status && <p className="share-status">{status}</p>}
    </Modal>
  )
}
