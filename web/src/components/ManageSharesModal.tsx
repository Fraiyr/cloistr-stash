import { useEffect, useState } from 'react'
import { Modal } from '@cloistr/ui/components'
import { Sharing, RevokeIncompleteError, type PendingRevoke } from '@cloistr/stash-core/sharing'
import { authPort } from '@cloistr/stash-core/authBridge'
import type { StashFile } from '../state/types'
import { useStash } from '../state/useStash'
import { revokeStatus } from './revokeStatus'
import { fileAccess } from '@cloistr/stash-core/folderAccess'
import { namesText, peopleText } from './peopleText'

interface OutgoingShareInfo {
  id: string
  recipientPubkey: string
  permission: string
  expiresAt: number | null
}

/** The id Sharing keeps an unfinished revoke under (its own lookup order). */
function revokeIdOf(file: StashFile): string {
  return (file.file_id ?? file.fileId ?? file.id ?? file.d) as string
}

function fileIdOf(file: StashFile): string {
  return (file.id ||
    (file.file_id as string | undefined) ||
    (file.fileId as string | undefined) ||
    (file.d as string | undefined) ||
    file.sha256) as string
}

export function ManageSharesModal({
  file,
  onClose,
  onRekeyed,
}: {
  file: StashFile | null
  onClose: () => void
  onRekeyed?: () => void
}) {
  const { offerRemoveAnyway, drive, manageFolderAccess } = useStash()
  const [shares, setShares] = useState<OutgoingShareInfo[]>([])
  const [loading, setLoading] = useState(false)
  const [status, setStatus] = useState<{ text: string; kind: 'info' | 'success' | 'error' } | null>(null)
  const [rekeying, setRekeying] = useState(false)
  // A revoke that stopped partway, kept by Sharing across reloads and account switches.
  const [pending, setPending] = useState<PendingRevoke | null>(null)

  useEffect(() => {
    let cancelled = false
    if (!file) {
      setShares([])
      setStatus(null)
      setPending(null)
      return
    }
    setPending(Sharing.pendingRevoke(revokeIdOf(file)))

    const fileId = fileIdOf(file)
    setLoading(true)
    setStatus(null)

    void Sharing.listOutgoingSharesForFile(fileId)
      .then((results) => {
        if (cancelled) return
        setShares(results)
      })
      .catch((err: unknown) => {
        if (cancelled) return
        const msg = err instanceof Error ? err.message : String(err)
        setStatus({ text: `Failed to load shares: ${msg}`, kind: 'error' })
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [file])

  if (!file) return null

  const { through, movedOutOf } = drive ? fileAccess(drive, file) : { through: [], movedOutOf: [] }

  const close = () => {
    setStatus(null)
    onClose()
  }

  const rekeyFile = async () => {
    const versions = (await Sharing.earlierVersions(file)).length
    const versionsGo =
      versions === 0
        ? ''
        : `This file has ${versions} earlier version${versions === 1 ? '' : 's'}. ${versions === 1 ? 'It' : 'They'} will be removed too.\n\n`
    if (
      !confirm(
        `Re-encrypt "${file.name}"?\n\n` +
          'This generates a new encryption key and re-uploads the file. ' +
          'ALL existing shares stop working — everyone loses access, ' +
          'including people who should keep it. ' +
          (through.length ? `Only the people of the shared folder${through.length > 1 ? 's' : ''} ${namesText(through.map((f) => f.name))} can still open it. ` : '') +
          'You will need to re-share with anyone who should still have access.\n\n' +
          versionsGo +
          'This cannot be undone.',
      )
    ) {
      return
    }
    setRekeying(true)
    setStatus({ text: 'Re-encrypting file…', kind: 'info' })
    try {
      await Sharing.revokeAndReencryptFile(file)
      setStatus({ text: 'File re-encrypted with new key. All prior shares are invalid.', kind: 'success' })
      setShares([])
      onRekeyed?.()
      setTimeout(close, 2000)
    } catch (err) {
      if (err instanceof RevokeIncompleteError) {
        setStatus(null)
        setPending(err.pending)
        // A new copy may already be published; show it.
        if (err.pending.stage !== 'not-started') onRekeyed?.()
        return
      }
      const msg = err instanceof Error ? err.message : String(err)
      setStatus({ text: `Re-encryption failed: ${msg}`, kind: 'error' })
    } finally {
      setRekeying(false)
    }
  }

  const retryRevoke = async (agreed?: readonly string[]): Promise<void> => {
    setRekeying(true)
    setStatus({ text: 'Finishing re-encryption…', kind: 'info' })
    try {
      await Sharing.retryRevoke(file, { agreed })
      setPending(null)
      setStatus({ text: 'File re-encrypted with new key. All prior shares are invalid.', kind: 'success' })
      setShares([])
      onRekeyed?.()
      setTimeout(close, 2000)
    } catch (err) {
      if (err instanceof RevokeIncompleteError) {
        setStatus(null)
        setPending(err.pending)
        await offerRemoveAnyway(err.reason, retryRevoke)
        return
      }
      const msg = err instanceof Error ? err.message : String(err)
      setStatus({ text: `Retry failed: ${msg}`, kind: 'error' })
    } finally {
      setRekeying(false)
    }
  }

  const unfinished = pending ? revokeStatus(pending, authPort.pubkey) : null

  const footer = (
    <button type="button" className="selection-btn" onClick={close}>
      Close
    </button>
  )

  return (
    <Modal isOpen={!!file} onClose={close} title="Manage Shares" size="md" footer={footer}>
      <p className="share-file-name">{file.name}</p>

      {loading ? (
        <div className="manage-shares-list">
          <div className="stash-muted">Loading shares…</div>
        </div>
      ) : shares.length === 0 ? (
        <div className="manage-shares-list">
          <div className="stash-muted">Not shared with anyone by name.</div>
        </div>
      ) : (
        <ul className="manage-shares-list">
          {shares.map((share) => {
            const isExpired = share.expiresAt !== null && share.expiresAt < Math.floor(Date.now() / 1000)
            return (
              <li
                key={share.id}
                className={`manage-share-item${isExpired ? ' expired' : ''}`}
              >
                <span className="manage-share-info">
                  <span className="manage-share-recipient" title={share.recipientPubkey}>
                    {share.recipientPubkey.slice(0, 8)}…{share.recipientPubkey.slice(-8)}
                  </span>
                  <span className="manage-share-permission">{share.permission}</span>
                  <span className="manage-share-expiry">
                    {Sharing.formatExpiration(share.expiresAt)}
                  </span>
                </span>
              </li>
            )
          })}
        </ul>
      )}

      {[...through.map((f) => ({ ...f, where: 'It is in the shared folder' })), ...movedOutOf.map((f) => ({ ...f, where: 'It was moved out of the shared folder' }))].map((f) => (
        <p key={`${f.where}:${f.id}`}>
          {f.where} “{f.name}”: {peopleText(f.people)} can open it.{' '}
          <button
            type="button"
            className="selection-btn"
            onClick={() => {
              close()
              manageFolderAccess({ id: f.id })
            }}
          >
            Manage access to “{f.name}”…
          </button>
        </p>
      ))}

      {/* A link holds the key itself: Stash never learns who has one. */}
      <p className="stash-muted">
        Public links are not listed: Stash keeps no record of them. Any link you made for this file works until you re-encrypt it.
      </p>

      <div className="manage-shares-rekey">
        <h4>Revoke All Access</h4>
        <p className="stash-muted">
          Re-encrypt this file with a new key. Everyone loses access — including people who
          should keep it. You must re-share with each person afterward.
          {through.length > 0 && ` Only the people of ${namesText(through.map((f) => f.name))} can still open it, because it stays there.`}
        </p>
        <button
          type="button"
          className="selection-btn danger"
          disabled={rekeying || !!pending}
          onClick={() => void rekeyFile()}
        >
          Re-encrypt File
        </button>
      </div>

      {unfinished && (
        <div className="share-status error" role="alert">
          <p>{unfinished.text}</p>
          {unfinished.canRetry && (
            <button type="button" className="selection-btn danger" disabled={rekeying} onClick={() => void retryRevoke()}>
              Retry
            </button>
          )}
        </div>
      )}

      {status && (
        <p className={`share-status${status.kind === 'error' ? ' error' : status.kind === 'success' ? ' success' : ''}`}>
          {status.text}
        </p>
      )}
    </Modal>
  )
}
