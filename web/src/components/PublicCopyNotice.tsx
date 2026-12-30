// Says which files may still be public after a "Publish publicly" that did not
// end cleanly, with Retry and Take down. It stays, also after a reload, until
// each copy is published or known to be gone.

import { useEffect, useState } from 'react'
import { isServed, onPublicCopiesChange, settlePublicCopy, unsettledPublicCopies, type PublicCopy } from '@cloistr/stash-core/publicCopies'
import { takeDownPublicCopy } from '@cloistr/stash-core/publish'
import type { StashFile } from '../state/types'

interface PublicCopyNoticeProps {
  /** Who the screen is for: only their own copies are named. */
  account: string | null
  files: StashFile[]
  onRetry: (file: StashFile) => void
}

export function PublicCopyNotice({ account, files, onRetry }: PublicCopyNoticeProps) {
  const [copies, setCopies] = useState<PublicCopy[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [said, setSaid] = useState<string | null>(null)

  useEffect(() => {
    const show = () => setCopies(unsettledPublicCopies(account))
    show()
    // From an earlier visit: one that never landed needs no notice.
    for (const c of unsettledPublicCopies(account)) {
      void isServed(c.sha256).then((served) => {
        if (!served) settlePublicCopy(c)
      }, () => {})
    }
    return onPublicCopiesChange(show)
  }, [account])

  const takeDown = async (c: PublicCopy) => {
    setBusy(c.sha256)
    setSaid(null)
    try {
      await takeDownPublicCopy(c)
      setSaid('Taken down. We have stopped serving that copy. Copies other apps already downloaded are outside our control.')
    } catch (err) {
      setSaid((err as Error).message)
    } finally {
      setBusy(null)
    }
  }

  if (copies.length === 0 && !said) return null
  return (
    <div className="fb-key-warning public-copy-notice" role="alert">
      {copies.map((c) => {
        const file = files.find((f) => f.id === c.fileId)
        return (
          <p key={c.sha256}>
            <strong>{file?.name ? `“${file.name}”` : 'A file you tried to publish'} may still be public.</strong>{' '}
            Publishing it did not finish, and an unencrypted copy may be open to anyone who has its link.{' '}
            {file && (
              <button type="button" className="selection-btn" disabled={busy !== null} onClick={() => onRetry(file)}>
                Retry
              </button>
            )}{' '}
            <button type="button" className="selection-btn" disabled={busy !== null} onClick={() => void takeDown(c)}>
              {busy === c.sha256 ? 'Taking down…' : 'Take down'}
            </button>
          </p>
        )
      })}
      {said && (
        <p>
          {said}{' '}
          <button type="button" className="selection-btn" onClick={() => setSaid(null)}>
            OK
          </button>
        </p>
      )}
    </div>
  )
}
