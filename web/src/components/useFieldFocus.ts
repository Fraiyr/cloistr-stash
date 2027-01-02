import { useEffect, type RefObject } from 'react'

/** Start in this field when the window opens: after the shared Modal, which takes the focus itself. */
export function useFieldFocus(field: RefObject<HTMLInputElement>, open: boolean, selectTo?: number): void {
  useEffect(() => {
    if (!open) return
    const timer = setTimeout(() => {
      field.current?.focus()
      if (selectTo !== undefined) field.current?.setSelectionRange(0, selectTo)
    })
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])
}
