// In-app file editor modal (ported from legacy #editor-modal).
//
// Behaviour match: modal is always present in the DOM and carries class
// "hidden" when closed -- required by tests/e2e/modals-features.spec.js:
//
//   const modal = page.locator('#editor-modal');
//   expect(modal).toBeAttached();
//   expect(modal).toHaveClass(/hidden/);
//   expect(modal.locator('.modal-header h2')).toHaveText('Edit File');
//
// NOT using @cloistr/ui Modal because that component removes itself from the
// DOM when closed (returns null) and uses cloistr-modal-* class names, so it
// would break the always-attached / .modal-header / .hidden expectations.
//
// Intentionally left out:
//   - Multi-user WebRTC signaling: setupNostrSignaling is a stub in
//     collaboration.ts; real-time sync requires that stub to be wired.
//   - Collaborator chips: y-protocols is not installed (collaboration.ts:10-13),
//     so sessions always run in soloMode — awareness / cursor / presence are
//     unavailable and the chip strip is rendered empty.
//
// The save path DOES work when Collaboration.configure() has been called in
// App.tsx (which injects downloadFileData / createVersion / shareFile deps).

import { useEffect, useRef, useState } from 'react'
import { Collaboration, type CollabSession } from '@cloistr/stash-core/collaboration'
import { ContentsGoneError } from '@cloistr/stash-core/fileKey'
import { UnsafeEncodingError } from '@cloistr/stash-core/textFormat'
import { Keys, type AccountFence } from '@cloistr/stash-core/keys'
import { clearDraft, holdEditor, listDrafts, notOpenElsewhere, openDraftSlot, type Draft, type DraftSlot } from '@cloistr/stash-core/drafts'
import { useToast } from '@cloistr/ui/components'
import { holdBusy } from '../pwaUpdate'
import { downloadFile } from './downloadFile'
import type { StashFile } from '../state/types'

type EditorStatus = 'Ready' | 'Loading...' | 'Saving...' | 'Saved' | string

/** How long typing pauses before the text is kept on this device. */
const DRAFT_DELAY_MS = 500

/** How long to wait for the device to confirm that it keeps the text. */
const KEEP_TIMEOUT_MS = 3000
const NOT_KEPT = 'NOT kept on this device: copy your text before you close.'

/** One opening of one file: its own kept text, for the account that opened it. */
interface Opening {
  /** Its entry on this device; null when the device or the keys refused one. */
  slot: DraftSlot | null
  fence: AccountFence | undefined
  name: string
  /** The version the text is typed on. */
  base: string
  /** What was last kept: a save that ends late must not clear newer text. */
  lastText: string
}

interface EditorModalProps {
  file: StashFile | null
  onClose: () => void
  /** After each successful save: the file now points at a new blob. */
  onSaved?: () => void
  /** The contents are no longer stored: offer to remove the file. */
  onGone?: (file: StashFile) => void
}

export function EditorModal({ file, onClose, onSaved, onGone }: EditorModalProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const [session, setSession] = useState<CollabSession | null>(null)
  const [status, setStatus] = useState<EditorStatus>('Ready')
  // The file's encoding cannot be saved back safely: offer Download instead.
  const [unsafe, setUnsafe] = useState(false)
  const [gone, setGone] = useState(false)
  // Text from an earlier session that was never stored, offered on opening.
  const [kept, setKept] = useState<Draft | null>(null)
  const toast = useToast()
  // The text the file's record on the relay is known to hold.
  const storedText = useRef('')
  const saving = useRef(0)
  const opening = useRef<Opening | null>(null)
  // The device refused to keep what is typed (storage full or blocked, keys gone).
  const [keepFailed, setKeepFailed] = useState(false)
  const [viewKept, setViewKept] = useState(false)
  const draftTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const sessionRef = useRef(session)
  sessionRef.current = session

  const currentText = (s: CollabSession) => s.yDoc.getText('content').toString()
  /** True while anything in the box is not known to be stored. */
  const unsaved = () => !!session && (saving.current > 0 || currentText(session) !== storedText.current)
  const unsavedRef = useRef(unsaved)
  unsavedRef.current = unsaved

  /** Keep the text on this device; true once it is there. */
  const keep = async (o: Opening, text: string): Promise<boolean> => {
    clearTimeout(draftTimer.current)
    o.lastText = text
    let timer: ReturnType<typeof setTimeout> | undefined
    const ok = await Promise.race([
      (o.slot?.save({ text, base: o.base, name: o.name }) ?? Promise.reject(new Error('no entry for this file'))).then(
        () => true,
        (err: Error) => {
          console.error('Editor: could not keep the text on this device', err)
          return false
        },
      ),
      new Promise<boolean>((r) => (timer = setTimeout(() => r(false), KEEP_TIMEOUT_MS))),
    ])
    clearTimeout(timer)
    if (opening.current === o) setKeepFailed(!ok)
    return ok
  }
  // For the cleanup below, which outlives the render it was made in.
  const keepRef = useRef(keep)
  keepRef.current = keep
  const toastRef = useRef(toast)
  toastRef.current = toast
  const forget = (o: Opening) =>
    void o.slot?.clear().catch((err: Error) => console.warn('Editor: kept text not removed', err.message))

  // Leaving or reloading the page with unstored text asks first.
  useEffect(() => {
    const ask = (e: BeforeUnloadEvent) => {
      if (unsavedRef.current()) e.preventDefault()
    }
    window.addEventListener('beforeunload', ask)
    return () => window.removeEventListener('beforeunload', ask)
  }, [])

  // Start / end collaboration session when the target file changes.
  useEffect(() => {
    if (!file) {
      setSession(null)
      return
    }

    let cancelled = false
    setStatus('Loading...')
    setUnsafe(false)
    setGone(false)
    setKept(null)
    setKeepFailed(false)
    setSession(null)
    const editor = crypto.randomUUID()
    const release = holdEditor(editor)
    // The box is uncontrolled: the last file's text must not show for this one.
    if (textareaRef.current) textareaRef.current.value = ''

    void Collaboration.startSession(file, {
      onSync: () => {
        if (!cancelled) setStatus('Ready')
      },
    })
      .then(async (s) => {
        // Read before typing starts, so new text never overwrites it unseen.
        const drafts = await listDrafts(s.fence, s.fileId)
          .then(notOpenElsewhere)
          .catch((err: Error) => {
            console.error('Editor: could not read the kept text', err)
            return []
          })
        const slot = await openDraftSlot(s.fence, editor, s.fileId).catch((err: Error) => {
          console.error('Editor: no place to keep text on this device', err)
          return null
        })
        if (cancelled) {
          slot?.close()
          void Collaboration.endSession(s.fileId)
          return
        }
        storedText.current = currentText(s)
        setSession(s)
        setStatus('Ready')
        opening.current = {
          slot,
          fence: s.fence,
          name: file.name ?? '',
          base: file.sha256,
          lastText: '',
        }
        const stored = drafts.filter((d) => d.text === storedText.current)
        for (const d of stored) void clearDraft(s.fence, d.editor, d.fileId).catch(() => {})
        setViewKept(false)
        setKept(drafts.find((d) => !stored.includes(d)) ?? null)
        setKeepFailed(!slot)
      })
      .catch((err: Error) => {
        console.error('Editor: could not open the file', err)
        if (cancelled) return
        if (err instanceof UnsafeEncodingError) {
          setUnsafe(true)
          setStatus(err.message)
        } else if (err instanceof ContentsGoneError) {
          setGone(true)
          setStatus(err.message)
        } else setStatus('Could not open this file. Nothing was changed; close it and try again.')
      })

    return () => {
      cancelled = true
      // Closed, or taken away by an account switch or a sign-out: the last
      // words typed are kept too, under the account that typed them.
      const o = opening.current
      const s = sessionRef.current
      if (o && s && unsavedRef.current()) {
        const text = currentText(s)
        void keepRef.current(o, text).then((ok) => {
          if (!ok) toastRef.current.error('Unsaved text from the editor could not be kept on this device.')
        })
      }
      clearTimeout(draftTimer.current)
      o?.slot?.close()
      opening.current = null
      release()
      // Resolve fileId the same way collaboration.ts does it.
      const f = file as Record<string, unknown>
      const fileId =
        (f.file_id as string | undefined) ??
        (f.fileId as string | undefined) ??
        (f.d as string | undefined) ??
        file.id ??
        file.sha256
      if (fileId) void Collaboration.endSession(fileId)
      setSession(null)
    }
  }, [file])

  // Keep the textarea in sync with the Yjs document.
  // The observer fires whenever any peer (including our own transact calls)
  // applies an update to the Y.Text.
  useEffect(() => {
    if (!session) return

    const yText = session.yDoc.getText('content')

    // Set initial textarea value once the session and content are ready.
    if (textareaRef.current) {
      textareaRef.current.value = yText.toString()
    }

    const observer = () => {
      const el = textareaRef.current
      if (!el) return
      const newContent = yText.toString()
      if (el.value === newContent) return
      // Preserve cursor position across remote updates.
      const selStart = el.selectionStart
      const selEnd = el.selectionEnd
      el.value = newContent
      el.selectionStart = Math.min(selStart, newContent.length)
      el.selectionEnd = Math.min(selEnd, newContent.length)
    }

    yText.observe(observer)
    return () => {
      try {
        yText.unobserve(observer)
      } catch {
        // yDoc may already be destroyed if endSession ran first.
      }
    }
  }, [session])

  // Propagate textarea edits into the Yjs document (full-replace, mirrors legacy).
  const handleTextareaInput = () => {
    if (!session || !textareaRef.current) return
    const yText = session.yDoc.getText('content')
    const newValue = textareaRef.current.value
    if (yText.toString() === newValue) return
    session.yDoc.transact(() => {
      yText.delete(0, yText.length)
      yText.insert(0, newValue)
    })
    clearTimeout(draftTimer.current)
    const o = opening.current
    if (o) draftTimer.current = setTimeout(() => void keep(o, newValue), DRAFT_DELAY_MS)
  }

  const removeKept = (d: Draft) =>
    void clearDraft(session?.fence, d.editor, d.fileId).catch((err: Error) => console.warn('Editor: kept text not removed', err.message))

  const useKept = async () => {
    const o = opening.current
    if (!session || !kept || !o || !textareaRef.current) return
    textareaRef.current.value = kept.text
    setKept(null)
    handleTextareaInput()
    // The old entry goes only once this editor has its own.
    if (await keep(o, kept.text)) removeKept(kept)
  }

  const discardKept = () => {
    if (!kept) return
    removeKept(kept)
    setKept(null)
  }

  /** Store the text; true once the file's record names it. Never silent when it is not. */
  const save = async (): Promise<boolean> => {
    const o = opening.current
    if (!session || !o) return false
    // False once the editor was closed or shows another file.
    const here = () => opening.current === o
    const release = holdBusy()
    saving.current++
    setStatus('Saving...')
    clearTimeout(draftTimer.current)
    const keeping = keep(o, currentText(session))
    try {
      const text = await Collaboration.saveDocument(session)
      o.base = session.savedSha256 ?? o.base
      if (here()) {
        storedText.current = text
        setStatus(currentText(session) === text ? 'Saved' : 'Saved, but not what you typed since')
      }
      if (here() && currentText(session) !== text) void keep(o, currentText(session))
      else if (o.lastText === text) forget(o)
      onSaved?.()
      return true
    } catch (err) {
      console.error('Editor: save failed', err)
      const isKept = await keeping
      if (here()) {
        setStatus(`Not saved: ${(err as Error).message}. ${isKept ? 'Your text is kept on this device; try again.' : NOT_KEPT}`)
      }
      // Closed already: the status line is gone, so say it where it is seen.
      else {
        // Somebody else may be signed in by now: no file name for them.
        const name = o.fence && Keys.isAccount(o.fence) ? `"${o.name}"` : 'A file edited with the previous account'
        toast.error(
          isKept
            ? `${name} was not saved. Your text is kept on this device: open the file again to get it back.`
            : `${name} was not saved, and its text could not be kept on this device.`,
        )
      }
      return false
    } finally {
      saving.current--
      release()
    }
  }

  // Closing with unstored text asks first; the text stays on this device.
  const requestClose = async () => {
    const o = opening.current
    if (session && o && unsaved()) {
      const isKept = await keep(o, currentText(session))
      if (
        !window.confirm(
          'Your changes are not saved yet.\n\n' +
            (isKept
              ? 'They are kept on this device, and Stash offers them when you open this file again.'
              : NOT_KEPT) +
            '\n\nClose anyway?',
        )
      )
        return
    }
    onClose()
  }

  const handleSave = () => void save()

  const handleSaveClose = () => {
    if (!session) return onClose()
    void save().then((ok) => {
      if (ok && !unsavedRef.current()) onClose()
    })
  }

  const handleInvite = () => {
    if (!session) return
    const npub = window.prompt('Enter collaborator npub:')
    if (!npub) return
    void Collaboration.inviteCollaborator(session.fileId, npub).catch((err: Error) => {
      console.error('Invite failed:', err)
    })
  }

  const isOpen = !!file
  // Kept text is used or discarded first: typing now would leave two versions.
  const locked = !session || !!kept
  // Default h2 text "Edit File" is required by the Playwright spec which checks
  // .modal-header h2 against the always-attached, hidden-by-default modal.
  const heading = file?.name ? `Edit: ${file.name}` : 'Edit File'

  return (
    <div
      id="editor-modal"
      className={`modal${isOpen ? '' : ' hidden'}`}
      role="dialog"
      aria-modal="true"
      aria-label="Edit File"
    >
      <div className="modal-content modal-large">
        <div className="modal-header">
          <h2>{heading}</h2>
          <div className="editor-toolbar">
            {/* Collaborator chips: always empty in soloMode (y-protocols not installed) */}
            <div
              id="editor-collaborators"
              className="editor-collaborators"
              aria-label="Active collaborators"
            />
            <button
              type="button"
              className="btn btn-small"
              onClick={handleInvite}
              disabled={!isOpen}
              aria-label="Invite collaborator"
            >
              Invite
            </button>
            <button
              type="button"
              className="btn btn-small"
              onClick={handleSave}
              disabled={locked}
            >
              Save
            </button>
          </div>
          <button
            type="button"
            className="modal-close"
            onClick={() => void requestClose()}
            aria-label="Close editor"
          >
            &times;
          </button>
        </div>
        <div className="modal-body editor-body">
          {kept && (
            <div className="editor-kept" role="alert">
              <span>You have changes to this file from {new Date(kept.at).toLocaleString()} that were never saved.</span>
              {!kept.base && <strong>This file may have changed since. Using them replaces its text.</strong>}
              {kept.base && kept.base !== file?.sha256 && (
                <strong>
                  This file was changed since
                  {file?.created_at ? `, on ${new Date(Number(file.created_at) * 1000).toLocaleString()}` : ''}. Using them
                  replaces that text.
                </strong>
              )}
              <button type="button" className="btn btn-small" onClick={() => setViewKept(!viewKept)}>
                {viewKept ? 'Hide them' : 'View them'}
              </button>
              <button type="button" className="btn btn-small" onClick={() => void navigator.clipboard?.writeText(kept.text)}>
                Copy them
              </button>
              <button type="button" className="btn btn-small" onClick={() => void useKept()}>
                Use them
              </button>
              <button type="button" className="btn btn-small" onClick={discardKept}>
                Discard them
              </button>
              {viewKept && <pre className="editor-kept-text">{kept.text}</pre>}
            </div>
          )}
          <textarea
            ref={textareaRef}
            id="editor-textarea"
            className="editor-textarea"
            placeholder="Loading..."
            onInput={handleTextareaInput}
            disabled={locked}
            aria-label="File content"
          />
        </div>
        <div className="modal-footer">
          <span id="editor-status" className="editor-status">
            {isOpen ? (keepFailed && !status.includes(NOT_KEPT) ? `${status}. Your text is ${NOT_KEPT}` : status) : ''}
          </span>
          {gone && file && onGone && (
            <button type="button" className="selection-btn danger" onClick={() => onGone(file)}>
              Remove from list…
            </button>
          )}
          {unsafe && file && (
            <button
              type="button"
              className="btn"
              onClick={() => void downloadFile(file).catch(() => setStatus('Could not download this file. Try again.'))}
            >
              Download
            </button>
          )}
          <button type="button" className="btn" onClick={() => void requestClose()}>
            Close
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={handleSaveClose}
            disabled={locked}
          >
            Save &amp; Close
          </button>
        </div>
      </div>
    </div>
  )
}