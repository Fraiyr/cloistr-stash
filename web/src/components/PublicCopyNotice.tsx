// What became of a "Publish publicly" that did not end cleanly. A copy that may
// be served is named, with Retry and Take down. One that is not there yet is
// looked for again until no upload can land any more, also on the next visit;
// if it turns up after a failure it is taken down.

import { useEffect, useRef, useState } from 'react'
import { authPort } from '@cloistr/stash-core/authBridge'
import { onPublicCopiesChange, settlePublicCopy, unsettledPublicCopies, type PublicCopy } from '@cloistr/stash-core/publicCopies'
import { lookAtPublicCopy, PublishedBySomebodyElseError, takeDownPublicCopy, type PublicCopyState } from '@cloistr/stash-core/publish'
import type { StashFile } from '../state/types'

/** Soon after a failure (the file server may let an upload wait 5 s), then now and then. */
const SOON_MS = 6_000
const LATER_MS = 60_000

interface PublicCopyNoticeProps {
  /** Who the screen is for: only their own copies are named. */
  account: string | null
  files: StashFile[]
  onRetry: (file: StashFile) => void
}

export function PublicCopyNotice({ account, files, onRetry }: PublicCopyNoticeProps) {
  const [copies, setCopies] = useState<Array<{ copy: PublicCopy; state: PublicCopyState }>>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [said, setSaid] = useState<string | null>(null)
  // Still served after our own delete: somebody else's, so this note can be closed.
  const [elsewhere, setElsewhere] = useState<ReadonlySet<string>>(new Set())
  const triedTakeDown = useRef(new Set<string>())

  useEffect(() => {
    let gone = false
    let timer: ReturnType<typeof setTimeout> | undefined
    let looking = false
    let again = false
    const look = async () => {
      if (looking) {
        again = true
        return
      }
      looking = true
      clearTimeout(timer)
      const seen: Array<{ copy: PublicCopy; state: PublicCopyState }> = []
      for (const copy of await unsettledPublicCopies(account)) {
        const mayAct = authPort.isConnected && authPort.pubkey === copy.pubkey && !triedTakeDown.current.has(`${copy.sha256}:${copy.at}`)
        const state = await lookAtPublicCopy(copy, mayAct)
        if (mayAct && copy.failed && state === 'may be public') triedTakeDown.current.add(`${copy.sha256}:${copy.at}`)
        if (state !== 'settled') seen.push({ copy, state })
      }
      looking = false
      if (gone) return
      setCopies(seen)
      if (again) {
        again = false
        void look()
      } else if (seen.length > 0) {
        const young = seen.some(({ copy }) => Date.now() - copy.at < LATER_MS)
        timer = setTimeout(() => void look(), young ? SOON_MS : LATER_MS)
      }
    }
    setCopies([])
    void look()
    const off = onPublicCopiesChange(() => void look())
    return () => {
      gone = true
      clearTimeout(timer)
      off()
    }
  }, [account])

  const takeDown = async (c: PublicCopy) => {
    setBusy(c.sha256)
    setSaid(null)
    try {
      await takeDownPublicCopy(c)
      setSaid('Taken down. We have stopped serving that copy. Copies other apps already downloaded are outside our control.')
    } catch (err) {
      if (err instanceof PublishedBySomebodyElseError) setElsewhere((s) => new Set(s).add(c.sha256))
      setSaid((err as Error).message)
    } finally {
      setBusy(null)
    }
  }

  // Taken down already: still looked at, but no longer news.
  const shown = copies.filter(({ copy, state }) => state === 'may be public' || !copy.down)
  if (shown.length === 0 && !said) return null
  return (
    <div className="fb-key-warning public-copy-notice" role="alert">
      {shown.map(({ copy: c, state }) => {
        const file = files.find((f) => f.id === c.fileId)
        const name = file?.name ? `“${file.name}”` : 'A file you tried to publish'
        const retry = file && (
          <button type="button" className="selection-btn" disabled={busy !== null} onClick={() => onRetry(file)}>
            Retry
          </button>
        )
        if (elsewhere.has(c.sha256)) {
          return (
            <p key={c.sha256}>
              {name}: your copy is taken down.{' '}
              <button type="button" className="selection-btn" onClick={() => settlePublicCopy(c)}>
                Close
              </button>
            </p>
          )
        }
        if (state === 'watched') {
          return (
            <p key={c.sha256}>
              {name}: Not published. We will check again that no public copy appears. {retry}
            </p>
          )
        }
        return (
          <p key={c.sha256}>
            <strong>{name} may still be public.</strong> Publishing it did not finish, and an unencrypted copy may be open to
            anyone who has its link. {retry}{' '}
            <button type="button" className="selection-btn" disabled={busy !== null} onClick={() => void takeDown(c)}>
              {busy === c.sha256 ? 'Taking down…' : 'Take down'}
            </button>{' '}
            Taking it down also ends any link you shared to it.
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
