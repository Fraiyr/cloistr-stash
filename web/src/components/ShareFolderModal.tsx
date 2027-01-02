// Share a folder with a person (specs/folder-sharing, F1 to F3, F16, F18).

import { useState } from 'react'
import { Modal, useToast } from '@cloistr/ui/components'
import { authPort } from '@cloistr/stash-core/authBridge'
import { accessUnknown, folderAccess, folderContents, isFullySealed } from '@cloistr/stash-core/folderAccess'
import { recipientHex, shortNpub } from '@cloistr/stash-core/recipient'
import { stopPorts } from '@cloistr/stash-core/stopPorts'
import { CannotOpenAllError, shareFolderWith } from '@cloistr/stash-core/stopSharing'
import { logActivity } from '@cloistr/stash-core/activity'
import { useStash } from '../state/useStash'
import { count } from './peopleText'
import { useIsOpen } from './useIsOpen'

/** A dialog per folder: what one folder's sharing answers never shows under another. */
export function ShareFolderModal({ folderId, onClose }: { folderId: string | null; onClose: () => void }) {
  return folderId ? <ShareFolder key={folderId} folderId={folderId} onClose={onClose} /> : null
}

function ShareFolder({ folderId, onClose }: { folderId: string; onClose: () => void }) {
  const { drive, loadFolderTree, manageFolderAccess } = useStash()
  const [recipient, setRecipient] = useState('')
  const [busy, setBusy] = useState(false)
  const [status, setStatus] = useState<{ text: string; error?: boolean } | null>(null)
  const [locked, setLocked] = useState<CannotOpenAllError | null>(null)
  const toast = useToast()
  const isOpen = useIsOpen()
  const folder = drive?.folders.find((f) => f.id === folderId)
  if (!folder || !drive) return null

  const share = async (agreed: readonly string[] = []) => {
    setBusy(true)
    setStatus(null)
    setLocked(null)
    const account = authPort.pubkey
    try {
      const pubkey = recipientHex(recipient)
      await shareFolderWith(await stopPorts(), folder.id, pubkey, agreed)
      logActivity('share', { name: folder.name })
      setRecipient('')
      setStatus({ text: `Shared with ${shortNpub(pubkey)}.` })
    } catch (err) {
      if (!isOpen()) {
        // Not to another account: it names a folder.
        if (authPort.pubkey === account) toast.error(`“${folder.name}” was not shared: ${(err as Error).message}`)
      } else if (err instanceof CannotOpenAllError) setLocked(err)
      else setStatus({ text: `That did not work: ${(err as Error).message}`, error: true })
    } finally {
      setBusy(false)
      // Also after a failure: the person may be on the list already.
      if (authPort.pubkey === account) void loadFolderTree()
    }
  }

  const { stop, blockedBy } = folderAccess(drive, folder.id)
  const refused = !isFullySealed(drive)
    ? 'To share folders, your whole Stash has to be sealed first, so that the relay no longer sees the names of your files and folders.'
    : accessUnknown(drive)
      ? 'Who your folders are shared with could not be checked. Reload and try again.'
      : stop || blockedBy
        ? `Finish “Stop sharing” for “${stop ? folder.name : blockedBy!.name}” first.`
        : null
  const inside = folderContents(drive, folder.id)
  const one = locked?.ids.length === 1

  return (
    <Modal isOpen onClose={onClose} title={`Share “${folder.name}”`} size="sm">
      {refused ? (
        <>
          <p role="alert">{refused}</p>
          {(stop || blockedBy) && (
            <button
              type="button"
              className="selection-btn"
              onClick={() => {
                onClose()
                manageFolderAccess({ id: stop ? folder.id : blockedBy!.id })
              }}
            >
              Show it
            </button>
          )}
        </>
      ) : (
        <>
          <p>
            They can open every file in this folder and its subfolders, also files you add later, until you stop sharing. What
            they download stays with them.
          </p>
          <p className="stash-muted">
            Now in it: {count(inside.files, 'file')} and {count(inside.subfolders, 'subfolder')}. They can view and download, but not
            change anything.
          </p>
          <div className="share-section">
            <label className="share-label" htmlFor="share-folder-recipient">
              Share with a Nostr pubkey
            </label>
            <div className="share-row">
              <input
                id="share-folder-recipient"
                className="modal-input"
                placeholder="npub… or hex pubkey"
                value={recipient}
                disabled={busy}
                onChange={(e) => {
                  setRecipient(e.target.value)
                  setLocked(null)
                }}
              />
              <button type="button" className="selection-btn primary" disabled={busy || !recipient.trim()} onClick={() => void share()}>
                {busy ? 'Sharing…' : 'Share'}
              </button>
            </div>
          </div>
          {locked && (
            <div className="share-status error" role="alert">
              <p>
                Nothing was shared yet. {locked.message} {one ? 'Its name is' : 'Their names are'} locked too (record{' '}
                {locked.ids.slice(0, 3).map((id) => id.slice(0, 8)).join(', ')}
                {locked.ids.length > 3 ? ', …' : ''}).
              </p>
              <button type="button" className="selection-btn" disabled={busy} onClick={() => void share(locked.ids)}>
                Share without {one ? 'it' : 'them'}
              </button>{' '}
              <button type="button" className="selection-btn" onClick={onClose}>
                Cancel
              </button>
            </div>
          )}
        </>
      )}
      {status && (
        <p className={`share-status${status.error ? ' error' : ''}`} role="status">
          {status.text}
        </p>
      )}
    </Modal>
  )
}
