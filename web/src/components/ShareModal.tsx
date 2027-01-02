// Share dialog: NIP-44 share to a recipient pubkey, with optional expiry, or
// generate a public link (key-in-URL). Calls the ported sharing.ts directly.

import { plainError } from '@cloistr/stash-core/plainError'
import { useRef, useState } from 'react'
import { Modal } from '@cloistr/ui/components'
import { useFieldFocus } from './useFieldFocus'
import { Sharing } from '@cloistr/stash-core/sharing'
import { logActivity } from '@cloistr/stash-core/activity'
import type { StashFile } from '../state/types'

const EXPIRY_OPTIONS = [
  { label: 'Never', value: 0 },
  { label: '1 day', value: 86400 },
  { label: '7 days', value: 7 * 86400 },
  { label: '30 days', value: 30 * 86400 },
  { label: '90 days', value: 90 * 86400 },
] as const

export function ShareModal({ file, onClose }: { file: StashFile | null; onClose: () => void }) {
  const [recipient, setRecipient] = useState('')
  const field = useRef<HTMLInputElement>(null)
  useFieldFocus(field, !!file)
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const [link, setLink] = useState<string | null>(null)
  const [expirySeconds, setExpirySeconds] = useState<number>(0)

  if (!file) return null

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
      await Sharing.shareFile(file, pubkey, { expiresAt })
      logActivity('share', { name: file.name ?? 'file' })
      setStatus(`Shared with ${pubkey.slice(0, 12)}…${expiresAt ? ` (expires ${new Date(expiresAt * 1000).toLocaleDateString()})` : ''}`)
    } catch (err) {
      setStatus(`Failed: ${plainError(err)}`)
    } finally {
      setBusy(false)
    }
  }

  const doPublicLink = async () => {
    setBusy(true)
    setStatus(null)
    try {
      const result = await Sharing.generatePublicLink(file, window.location.origin)
      setLink(result.url)
    } catch (err) {
      setStatus(`Failed: ${plainError(err)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal isOpen={!!file} onClose={close} title={`Share "${file.name}"`} size="sm">
      <div className="share-section">
        <label className="share-label" htmlFor="share-recipient">
          Share with a Nostr pubkey
        </label>
        <div className="share-row">
          <input
            ref={field}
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

      {/* For a share with a person only: nothing could stop a link at a date. */}
      <div className="share-section">
        <label className="share-label" htmlFor="share-expiry">
          Share expires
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
        {expirySeconds > 0 && (
          <p className="stash-muted">
            After this date the share is gone from their list. If they accepted it before, they can still open the file until you re-encrypt it.
          </p>
        )}
      </div>

      <div className="share-section">
        <label className="share-label">Public link (anyone with the link can decrypt)</label>
        <button type="button" className="selection-btn" disabled={busy} onClick={doPublicLink}>
          Generate public link
        </button>
        <p className="stash-muted">
          Whoever has the link can see the file’s name and open the file. The link works until you re-encrypt the file (Manage access…) or delete it for good.
        </p>
        {link && (
          <input className="modal-input share-link" readOnly value={link} onFocus={(e) => e.target.select()} />
        )}
      </div>

      {status && <p className="share-status">{status}</p>}
    </Modal>
  )
}
