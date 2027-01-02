// "… is in Trash. Undo": what was just deleted, and the way back. Its own notice,
// because the shared toast holds no button.

import { useEffect, useState } from 'react'
import { useStash } from '../state/useStash'

/** Long enough to read it and reach the button by keyboard. */
export const UNDO_MS = 10_000

export function UndoNotice() {
  const { trashed, dismissTrashed, undoTrash } = useStash()
  // It does not go away under the mouse or with the focus in it.
  const [held, setHeld] = useState(false)
  useEffect(() => setHeld(false), [trashed])
  useEffect(() => {
    if (!trashed || held) return
    const timer = setTimeout(dismissTrashed, UNDO_MS)
    return () => clearTimeout(timer)
  }, [trashed, held, dismissTrashed])

  // The box is always there: a screen reader reads out only what changes in one it knows.
  return (
    <div
      className={`undo-notice${trashed ? '' : ' empty'}`}
      role="status"
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      {trashed && (
        <>
          <span className="undo-notice-text">
            {trashed.length === 1 ? `“${trashed[0].name || 'The file'}” is in Trash.` : `${trashed.length} files are in Trash.`}
          </span>
          <button type="button" className="selection-btn primary" onClick={() => void undoTrash()}>
            Undo
          </button>
          <button type="button" className="upload-progress-close" aria-label="Close" onClick={dismissTrashed}>
            &times;
          </button>
        </>
      )}
    </div>
  )
}
