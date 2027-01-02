// A "Stop sharing" that is not finished, said on every load until it is, on
// every device of the owner (specs/folder-sharing, F12).

import { useEffect } from 'react'
import { authPort } from '@cloistr/stash-core/authBridge'
import { accessUnknown } from '@cloistr/stash-core/folderAccess'
import { checkStop, resumeStop, useStopRun } from '../state/folderStops'
import { useStash } from '../state/useStash'
import { stepText, stopText } from './peopleText'

export function StopSharingNotice() {
  const { drive } = useStash()
  if (!drive) return null
  return (
    <>
      {[...drive.stopJobs].map(([id, job]) => (
        <Unfinished key={id} id={id} removed={job.removed} />
      ))}
      {accessUnknown(drive) && (
        <div className="fb-key-warning" role="alert">
          Stash could not check who your folders are shared with, or whether “Stop sharing” is finished. Reload to try again.
        </div>
      )}
    </>
  )
}

function Unfinished({ id, removed }: { id: string; removed: string[] }) {
  const { drive, manageFolderAccess, loadFolderTree, reloadCurrentView } = useStash()
  const run = useStopRun(id)
  useEffect(() => void checkStop(id), [id])
  useEffect(() => {
    if (run?.finished) void Promise.all([loadFolderTree(), reloadCurrentView()])
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run?.finished])
  const name = drive?.folders.find((f) => f.id === id)?.name ?? 'a folder'
  const retry = async () => {
    const account = authPort.pubkey
    await resumeStop(id)
    if (authPort.pubkey === account) await Promise.all([loadFolderTree(), reloadCurrentView()])
  }
  return (
    <div className="fb-key-warning" role="alert">
      <p>
        <strong>“Stop sharing” for “{name}” is not finished.</strong> {stopText(removed, run)}
      </p>
      {run?.running && <p role="status">{stepText(run)}</p>}
      {run?.error && <p>It stopped: {run.error}</p>}
      {run?.elsewhere && <p role="status">Another of your devices is finishing this. There is nothing to do here.</p>}
      {!run?.running && !run?.elsewhere && (
        <button type="button" className="selection-btn danger" onClick={() => void retry()}>
          Retry
        </button>
      )}{' '}
      <button type="button" className="selection-btn" onClick={() => manageFolderAccess({ id })}>
        Details
      </button>
    </div>
  )
}
