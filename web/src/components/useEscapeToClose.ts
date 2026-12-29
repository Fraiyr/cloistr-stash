import { useEffect, useRef } from 'react'

/**
 * Close a dialog or menu when Escape is pressed while it is open.
 *
 * The shared @cloistr/ui Modal does this itself; Stash's hand-built dialogs
 * and the row ⋮ menu did not, so a keyboard user could not dismiss them.
 * The latest `onClose` is always used, so callers may pass an inline arrow.
 */
export function useEscapeToClose(open: boolean, onClose: () => void): void {
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  useEffect(() => {
    if (!open) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      closeRef.current()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open])
}
