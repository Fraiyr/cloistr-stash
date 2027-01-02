// "Manage access…" on a folder: who can open it, and taking it back
// (specs/folder-sharing, F5, F7 to F9, F12 to F14).

import { useEffect, useState } from 'react'
import { Modal, useToast } from '@cloistr/ui/components'
import { authPort } from '@cloistr/stash-core/authBridge'
import { accessUnknown, folderAccess, foldersFrom, stopPlan, type StopPlan } from '@cloistr/stash-core/folderAccess'
import { shortNpub } from '@cloistr/stash-core/recipient'
import { SEALED_FILE_KIND } from '@cloistr/stash-core/sealed'
import { stopPorts, UnreadableSharesError } from '@cloistr/stash-core/stopPorts'
import { deleteLocked } from '@cloistr/stash-core/stopSharing'
import { checkStop, reencryptFile, resumeStop, runFolderAct, startStop, useFolderAct, useStopRun } from '../state/folderStops'
import { useStash } from '../state/useStash'
import { formatDate, formatFileSize } from './format'
import { count, peopleText, stepText, stopText } from './peopleText'
import { UnreadableShares } from './UnreadableShares'
import { useIsOpen } from './useIsOpen'

/** Which folder's access is on screen. */
export interface ManagedFolder {
  id: string
  /** Why it was opened, when the person did not ask for it. */
  notice?: string
  /** Begin with taking it back from these people. */
  stop?: string[]
}

export function FolderAccessModal({ onShare }: { onShare: (folderId: string) => void }) {
  const { managedFolder: folder, manageFolderAccess } = useStash()
  if (!folder) return null
  const close = () => manageFolderAccess(null)
  const share = () => {
    close()
    onShare(folder.id)
  }
  return <Manage key={`${folder.id}:${folder.stop?.join() ?? ''}`} folder={folder} onClose={close} onShare={share} />
}

function Manage({ folder: { id, notice, stop: stopNow }, onClose, onShare }: { folder: ManagedFolder; onClose: () => void; onShare: () => void }) {
  const { drive, manageFolderAccess, loadFolderTree, reloadCurrentView } = useStash()
  const run = useStopRun(id)
  /** Who is to be removed, while that is being asked. */
  const [removing, setRemoving] = useState<string[] | null>(stopNow ?? null)
  const { busy, error } = useFolderAct(id) ?? {}
  const toast = useToast()
  const isOpen = useIsOpen()

  const hasStop = !!drive?.stopJobs.has(id)
  useEffect(() => {
    if (hasStop) void checkStop(id)
  }, [hasStop, id])

  const folder = drive?.folders.find((f) => f.id === id)
  if (!drive || !folder) return null
  const reload = () => Promise.all([loadFolderTree(), reloadCurrentView()])
  const then = async (job: Promise<void>) => {
    const account = authPort.pubkey
    await job
    if (authPort.pubkey === account) await reload()
  }

  if (removing) {
    return (
      <ConfirmStop
        id={id}
        name={folder.name}
        removing={removing}
        onCancel={() => setRemoving(null)}
        onClose={onClose}
        onStart={(keep) => {
          setRemoving(null)
          void then(startStop(id, removing, keep, () => void loadFolderTree()))
        }}
      />
    )
  }

  const { people, through, left, stop, blockedBy } = folderAccess(drive, id)
  const running = run?.running === true
  const unknown = accessUnknown(drive)
  const inside = foldersFrom(drive, id)
  const locked = stop ? drive.unreadable.filter((u) => u.kind === SEALED_FILE_KIND && u.in !== undefined && inside.has(u.in)) : []
  const mayChange = !stop && !running && !blockedBy && !busy && !unknown
  const nameOf = (fileId: string) => drive.files.find((f) => f.id === fileId)?.name ?? 'A file that cannot be read'

  const act = async (what: string, fn: () => Promise<void>) => {
    const account = authPort.pubkey
    const failed = await runFolderAct(id, what, fn)
    if (authPort.pubkey !== account) return
    if (failed && !isOpen()) toast.error(`Access to “${folder.name}”: ${failed}`)
    await reload()
  }

  const deleteIt = (d: string) => {
    const sure = confirm(
      'Delete this file for good? Nobody can open it now, you included, and this cannot be undone.\n\n' +
        'Stash cannot tell where its data is stored, so the data itself stays there, encrypted.',
    )
    if (sure) void act('delete', async () => deleteLocked(await stopPorts(), d))
  }

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={`Access to “${folder.name}”`}
      size="md"
      footer={
        <button type="button" className="selection-btn" onClick={onClose}>
          Close
        </button>
      }
    >
      {notice && <p role="alert">{notice}</p>}
      {unknown && (
        <p className="share-status error" role="alert">
          Who your folders are shared with could not be read completely, so this list may be wrong. Reload and try again.
        </p>
      )}
      {blockedBy && (
        <div role="alert">
          <p>Finish “Stop sharing” for “{blockedBy.name}” first. Until then nothing can be changed here.</p>
          <button type="button" className="selection-btn" onClick={() => manageFolderAccess({ id: blockedBy.id })}>
            Show it
          </button>
        </div>
      )}

      {stop || running ? (
        <div className="share-status error" role="alert">
          <p>
            <strong>“Stop sharing” is not finished.</strong> {stop && stopText(stop.removed, run)}
          </p>
          {running && <p role="status">{stepText(run!)}</p>}
          {run?.elsewhere && <p role="status">Another of your devices is finishing this. There is nothing to do here.</p>}
          {run?.error && <p>It stopped: {run.error}</p>}
          {run?.unread && <UnreadableShares shares={run.unread} onWithdrawn={() => void then(resumeStop(id))} />}
          {!!run?.failed?.size && (
            <ul>
              {[...run.failed].slice(0, 5).map(([fileId, why]) => (
                <li key={fileId}>
                  {nameOf(fileId)}: {why}
                </li>
              ))}
              {run.failed.size > 5 && <li>and {run.failed.size - 5} more</li>}
            </ul>
          )}
          {!running && !run?.elsewhere && (
            <button type="button" className="selection-btn danger" disabled={!!busy} onClick={() => void then(resumeStop(id))}>
              Retry
            </button>
          )}
          {!running &&
            !run?.elsewhere &&
            locked.map((u) => (
              <p key={u.d}>
                Stash cannot read one file, so it cannot re-encrypt it (record {u.d.slice(0, 8)}; its name is locked too).{' '}
                <button type="button" className="selection-btn danger" disabled={!!busy} onClick={() => deleteIt(u.d)}>
                  Delete it
                </button>
              </p>
            ))}
        </div>
      ) : (
        // Never started, or it failed before there was anything to finish.
        run?.error && (
          <p className="share-status error" role="alert">
            {run.error}
          </p>
        )
      )}

      {people.length === 0 ? (
        <p className="stash-muted">{through.length ? 'Not shared by itself.' : 'Not shared with anyone.'}</p>
      ) : (
        <ul className="manage-shares-list">
          {people.map((p) => (
            <li key={p.pubkey} className="manage-share-item">
              <span className="manage-share-info">
                <span className="manage-share-recipient" title={p.pubkey}>
                  {shortNpub(p.pubkey)}
                </span>
                <span className="manage-share-expiry">{stop?.removed.includes(p.pubkey) ? 'access is being ended' : `since ${formatDate(p.since)}`}</span>
              </span>
              {!stop?.removed.includes(p.pubkey) && (
                <button type="button" className="selection-btn danger" disabled={!mayChange} onClick={() => setRemoving([p.pubkey])}>
                  Stop sharing…
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {through.map((f) => (
        <p key={f.id}>
          Also open to {peopleText(f.people)} through “{f.name}”.{' '}
          <button type="button" className="selection-btn" onClick={() => manageFolderAccess({ id: f.id })}>
            Manage access to “{f.name}”…
          </button>
        </p>
      ))}

      {left.length > 0 && (
        <div className="manage-shares-rekey">
          <h4>Moved out, but still open</h4>
          <p className="stash-muted">These files were in this folder. The people named can open them until they are re-encrypted.</p>
          <ul className="manage-shares-list">
            {left.map((f) => (
              <li key={f.d} className="manage-share-item">
                <span className="manage-share-info">
                  <span>{f.name}</span>
                  <span className="manage-share-expiry">{peopleText(f.people)}</span>
                </span>
                <button
                  type="button"
                  className="selection-btn"
                  disabled={!mayChange}
                  onClick={() => void act(f.d, () => reencryptFile(f.d))}
                >
                  {busy === f.d ? 'Re-encrypting…' : 'Re-encrypt'}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      {error && (
        <p className="share-status error" role="alert">
          {error}
        </p>
      )}
      <div className="manage-shares-rekey">
        <button type="button" className="selection-btn" disabled={!mayChange} onClick={onShare}>
          Share with a person…
        </button>{' '}
        {(people.length > 1 || left.length > 0) && (
          <button
            type="button"
            className="selection-btn danger"
            disabled={!mayChange}
            onClick={() => setRemoving([...new Set([...people.map((p) => p.pubkey), ...left.flatMap((f) => f.people)])])}
          >
            Stop sharing with everybody…
          </button>
        )}
      </div>
    </Modal>
  )
}

/** What it does, before it does anything (F9). */
function ConfirmStop({
  id,
  name,
  removing,
  onCancel,
  onClose,
  onStart,
}: {
  id: string
  name: string
  removing: string[]
  onCancel: () => void
  onClose: () => void
  onStart: (keep: Record<string, string[]>) => void
}) {
  const { manageFolderAccess } = useStash()
  const [plan, setPlan] = useState<StopPlan | null>(null)
  const [error, setError] = useState<Error | null>(null)
  /** Counts up when it is to be checked again. */
  const [check, setCheck] = useState(0)
  /** Shares of subfolders that stay, as "folder:person". */
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set())
  const [aboveStop, setAboveStop] = useState<Record<string, string[]>>({})

  // Read afresh: what is said here is what is going to happen.
  useEffect(() => {
    let gone = false
    setError(null)
    const look = async () => {
      const ports = await stopPorts()
      const snap = await ports.drive()
      const next = stopPlan(snap, await ports.ownShares(), id, removing)
      if (gone) return
      setAboveStop(Object.fromEntries(next.above.map((f) => [f.id, removing.filter((p) => snap.shareLists.get(f.id)?.people.some((x) => x.pubkey === p))])))
      setPlan(next)
    }
    look().catch((err: Error) => !gone && setError(err))
    return () => {
      gone = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, removing.join(), check])

  const ready = plan && plan.above.length === 0
  const start = () => {
    const keep: Record<string, string[]> = {}
    for (const o of plan!.own) if (kept.has(`${o.id}:${o.pubkey}`)) (keep[o.id] ??= []).push(o.pubkey)
    onStart(keep)
  }
  const toggle = (key: string) =>
    setKept((was) => {
      const now = new Set(was)
      if (!now.delete(key)) now.add(key)
      return now
    })

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={`Stop sharing “${name}” with ${peopleText(removing)}?`}
      size="md"
      footer={
        <div className="dialog-actions">
          <button type="button" className="selection-btn" onClick={onCancel}>
            Cancel
          </button>
          {ready && (
            <button type="button" className="selection-btn danger" onClick={start}>
              Stop sharing
            </button>
          )}
        </div>
      }
    >
      {error && (
        <div className="share-status error" role="alert">
          <p>Could not check what this would do: {error.message}</p>
          {error instanceof UnreadableSharesError && <UnreadableShares shares={error.shares} onWithdrawn={() => setCheck((n) => n + 1)} />}
        </div>
      )}
      {!plan && !error && <p role="status">Checking what has to be re-encrypted…</p>}
      {plan?.above.map((f) => (
        <div key={f.id} role="alert">
          <p>
            “{f.name}” contains this folder and is shared with {removing.length === 1 ? 'the same person' : peopleText(aboveStop[f.id] ?? [])}, so
            everything here would stay open.
          </p>
          <button type="button" className="selection-btn" onClick={() => manageFolderAccess({ id: f.id, stop: aboveStop[f.id] })}>
            Stop sharing “{f.name}” instead…
          </button>
        </div>
      ))}
      {ready && (
        <>
          <ul>
            {plan.files === 0 ? (
              <li>There are no files to re-encrypt.</li>
            ) : (
              <li>
                To re-encrypt: {count(plan.files, 'file')}, {formatFileSize(plan.size)}, files in Trash included. Each gets a new key and is uploaded
                again, which needs {formatFileSize(plan.room)} of free storage while it works. Keep a Stash tab open until it is done; you can go on working.
              </li>
            )}
            {plan.versions > 0 && <li>Removed for good: {count(plan.versions, 'earlier version')} of these files.</li>}
            <li>Copies they already downloaded stay readable.</li>
            {plan.files > 0 && <li>Public links to these files stop working. The old data stays in the store for 14 days, not for download.</li>}
            {plan.fileShares > 0 && <li>Ends too: {count(plan.fileShares, 'share')} of single files in this folder.</li>}
            {plan.stay.length > 0 && <li>Access stays for {peopleText(plan.stay)}, without doing anything.</li>}
          </ul>
          {plan.own.length > 0 && (
            <fieldset>
              <legend>These subfolders are also shared by themselves. Tick what is to end as well:</legend>
              {plan.own.map((o) => {
                const key = `${o.id}:${o.pubkey}`
                return (
                  <label key={key} className="share-own-choice">
                    <input type="checkbox" checked={!kept.has(key)} onChange={() => toggle(key)} /> “{o.name}” with {shortNpub(o.pubkey)}
                  </label>
                )
              })}
            </fieldset>
          )}
        </>
      )}
    </Modal>
  )
}
