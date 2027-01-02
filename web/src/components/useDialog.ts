import { useEffect, useRef, type RefObject } from 'react'

interface DialogProps {
  ref: RefObject<HTMLDivElement>
  role: 'dialog'
  'aria-modal': true
  'aria-label': string
  tabIndex: -1
}

const REACHABLE = 'button, [href], input, select, textarea, summary, [tabindex]:not([tabindex="-1"])'

/**
 * What makes one of Stash's own windows a dialog for a keyboard and a screen
 * reader: it has a name, takes the focus when it opens, keeps Tab inside, and
 * gives the focus back to what opened it. Spread on the element that covers the
 * page. (The shared Modal does this itself.)
 */
export function useDialog(open: boolean, name: string): DialogProps {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const box = ref.current
    if (!open || !box) return
    const opener = document.activeElement as HTMLElement | null
    // A field inside may have taken it already.
    if (!box.contains(opener)) box.focus()
    const keepInside = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return
      const all = [...box.querySelectorAll<HTMLElement>(REACHABLE)].filter((el) => !el.matches(':disabled') && el.closest('.hidden') === null)
      const [first, last] = [all[0], all[all.length - 1]]
      if (!first) return e.preventDefault()
      const at = document.activeElement
      if (e.shiftKey ? at === first || at === box : at === last) {
        e.preventDefault()
        ;(e.shiftKey ? last : first).focus()
      }
    }
    box.addEventListener('keydown', keepInside)
    return () => {
      box.removeEventListener('keydown', keepInside)
      if (opener?.isConnected && !box.contains(opener)) opener.focus()
    }
  }, [open])
  return { ref, role: 'dialog', 'aria-modal': true, 'aria-label': name, tabIndex: -1 }
}
