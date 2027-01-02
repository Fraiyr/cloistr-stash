// "Encrypt old files" (spec R56): files an earlier version of Stash stored
// unencrypted are replaced with encrypted copies. Opened from the Actions menu
// only. What is checked before an original goes: Sharing.encryptOldFile.

import { plainError } from '@cloistr/stash-core/plainError'
import { useEffect, useState } from 'react'
import { Modal } from '@cloistr/ui/components'
import { isEncryptedFile, MayBeUsedError } from '@cloistr/stash-core/blobUse'
import { publicUse } from '@cloistr/stash-core/publicUse'
import { RevokeIncompleteError, Sharing } from '@cloistr/stash-core/sharing'
import type { StashFile } from '../state/types'
import { fetchDrive } from '../state/driveSource'
import { useStash } from '../state/useStash'

interface OldFile {
  file: StashFile
  versions: number
  /** People it is shared with now. */
  shares: number
  /** Its address is in use: in the person's profile or posts, or published from this browser. */
  isPublic: boolean
}

type Outcome = { text: string; ok: boolean; retry?: boolean }

const refusedFor = (err: unknown) => (err instanceof RevokeIncompleteError ? err.reason : err)

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

/** The account's own files stored unencrypted, outside Trash. */
export function oldFilesOf(files: StashFile[], account: string): StashFile[] {
  return files.filter(
    (f) =>
      f.id &&
      f.id !== 'root-key' &&
      f.pubkey === account &&
      /^[0-9a-f]{64}$/.test(f.sha256 ?? '') &&
      !isEncryptedFile(f) &&
      !f.deleted_at &&
      !f.deletedAt,
  )
}

export function EncryptOldFilesModal({
  isOpen,
  account,
  onClose,
  onChanged,
}: {
  isOpen: boolean
  account: string | null
  onClose: () => void
  /** Files were replaced: the listing is out of date. */
  onChanged: () => void
}) {
  const { offerRemoveAnyway } = useStash()
  const [found, setFound] = useState<{ files: OldFile[]; unreadShares: number; postsRead: boolean } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set())
  const [outcomes, setOutcomes] = useState<ReadonlyMap<string, Outcome>>(new Map())
  const [running, setRunning] = useState<string | null>(null)

  useEffect(() => {
    if (!isOpen || !account) return
    let gone = false
    setFound(null)
    setError(null)
    setOutcomes(new Map())
    void (async () => {
      try {
        const old = oldFilesOf((await fetchDrive(account)).files, account)
        const shares = old.length > 0 ? await Sharing.outgoingShareCounts() : { counts: new Map<string, number>(), unread: 0 }
        const open = await publicUse(old.map((f) => f.sha256))
        const files: OldFile[] = []
        for (const file of old) {
          files.push({
            file,
            versions: (await Sharing.earlierVersions(file)).length,
            shares: shares.counts.get(file.id!) ?? 0,
            isPublic: open.used.has(file.sha256),
          })
        }
        if (gone) return
        setFound({ files, unreadShares: shares.unread, postsRead: open.complete })
        // One with earlier versions loses them, a public one its address: only if the person says so.
        // With the posts unread, any of them may be public.
        setChosen(new Set(files.filter((f) => open.complete && f.versions === 0 && !f.isPublic).map((f) => f.file.id!)))
        setOutcomes(
          new Map(
            files
              .filter((f) => Sharing.pendingRevoke(f.file.id!))
              .map((f) => [f.file.id!, { ok: false, retry: true, text: 'Started before and not finished.' }]),
          ),
        )
      } catch (err) {
        if (!gone) setError(`Could not look for old files: ${plainError(err)}`)
      }
    })()
    return () => {
      gone = true
    }
  }, [isOpen, account])

  const encrypt = async (file: StashFile, agreed?: readonly string[]): Promise<Outcome & { refused?: unknown }> => {
    try {
      const { originalKept } = Sharing.pendingRevoke(file.id!) ? await Sharing.retryRevoke(file, { agreed }) : await Sharing.encryptOldFile(file, { agreed })
      return {
        ok: true,
        text: originalKept
          ? 'Encrypted. The unencrypted data goes once your other files with the same contents are encrypted too.'
          : 'Encrypted. The original is removed from your Stash. Copies others made stay readable.',
      }
    } catch (err) {
      const why = plainError(err)
      const refused = refusedFor(err)
      if (err instanceof RevokeIncompleteError) return { ok: false, retry: true, refused, text: `${why} Nothing is lost; try again to finish it.` }
      return { ok: false, retry: true, refused, text: `Not encrypted, nothing was changed: ${why}` }
    }
  }

  const run = async (files: StashFile[], agreed?: readonly string[]): Promise<void> => {
    let refused: unknown
    let rest: StashFile[] = []
    for (const [i, file] of files.entries()) {
      setRunning(file.id!)
      const outcome = await encrypt(file, agreed)
      setOutcomes((all) => new Map(all).set(file.id!, outcome))
      // The same would stop each of the others: ask once, for all that are left.
      if (outcome.refused instanceof MayBeUsedError) {
        refused = outcome.refused
        rest = files.slice(i)
        break
      }
    }
    setRunning(null)
    onChanged()
    if (refused) await offerRemoveAnyway(refused, (ok) => run(rest, ok))
  }

  const files = found?.files ?? []
  const todo = files.filter((f) => chosen.has(f.file.id!) && !outcomes.get(f.file.id!)?.ok)
  const losing = todo.filter((f) => f.shares > 0)
  const started = [...outcomes.values()].some((o) => o.ok)

  return (
    <Modal
      isOpen={isOpen}
      onClose={() => {
        if (!running) onClose()
      }}
      title="Encrypt old files"
      size="md"
      footer={
        <>
          <button type="button" className="selection-btn" disabled={!!running} onClick={onClose}>
            {started ? 'Close' : 'Cancel'}
          </button>
          {todo.length > 0 && (
            <button type="button" className="selection-btn danger" disabled={!!running} onClick={() => void run(todo.map((f) => f.file))}>
              {running ? 'Encrypting…' : `Encrypt ${plural(todo.length, 'file')} and remove ${todo.length === 1 ? 'the original' : 'the originals'}`}
            </button>
          )}
        </>
      }
    >
      {error && (
        <p className="share-status error" role="alert">
          {error}
        </p>
      )}
      {!error && !found && <p role="status">Looking for files stored unencrypted…</p>}
      {found && files.length === 0 && <p>All your files outside Trash are encrypted. There is nothing to do.</p>}
      {files.length > 0 && (
        <div className="encrypt-old">
          <p>
            {plural(files.length, 'file')} in your Stash {files.length === 1 ? 'is' : 'are'} stored unencrypted: anyone who has{' '}
            {files.length === 1 ? 'its' : 'a file’s'} address can open it. Stash makes an encrypted copy of each file you choose, checks that it is
            saved and opens,
            and then <strong>removes the original</strong> from your Stash. Copies others made stay readable. Addresses of the originals, also ones you
            published, stop working.
          </p>
          <ul className="encrypt-old-list">
            {files.map(({ file, versions, isPublic }) => {
              const id = file.id!
              const outcome = outcomes.get(id)
              return (
                <li key={id}>
                  <label>
                    <input
                      type="checkbox"
                      checked={chosen.has(id)}
                      disabled={!!running || outcome?.ok}
                      onChange={(e) => {
                        const next = new Set(chosen)
                        if (e.target.checked) next.add(id)
                        else next.delete(id)
                        setChosen(next)
                      }}
                    />{' '}
                    {file.name}
                  </label>
                  {versions > 0 && !outcome?.ok && (
                    <p className="stash-muted">Has {plural(versions, 'earlier version')}. If you choose it, {versions === 1 ? 'it is' : 'they are'} removed too.</p>
                  )}
                  {isPublic && !outcome?.ok && (
                    <p className="stash-muted">Its public address is in use, for example in your profile or a post. If you choose it, that address stops working.</p>
                  )}
                  {running === id && <p role="status">Encrypting…</p>}
                  {outcome && running !== id && (
                    <p className={`share-status ${outcome.ok ? 'success' : 'error'}`} role={outcome.ok ? 'status' : 'alert'}>
                      {outcome.text}{' '}
                      {outcome.retry && (
                        <button type="button" className="selection-btn" disabled={!!running} onClick={() => void run([file])}>
                          Try again
                        </button>
                      )}
                    </p>
                  )}
                </li>
              )
            })}
          </ul>
          {losing.length > 0 && (
            <p>
              <strong>These shares stop working:</strong>{' '}
              {losing.map((f) => `${f.file.name} (${plural(f.shares, 'person', 'people')})`).join(', ')}. Share the files again afterwards.
            </p>
          )}
          {todo.some((f) => f.isPublic) && (
            <p>
              <strong>These public addresses stop working:</strong> {todo.filter((f) => f.isPublic).map((f) => f.file.name).join(', ')}.
            </p>
          )}
          {!found!.postsRead && <p>Your profile and posts could not be read, so none is chosen for you: any of these files may be used there.</p>}
          {found!.unreadShares > 0 && (
            <p>
              {plural(found!.unreadShares, 'share record')} could not be opened, so {found!.unreadShares === 1 ? 'a share' : 'some shares'} of these files
              may stop working too.
            </p>
          )}
        </div>
      )}
    </Modal>
  )
}
