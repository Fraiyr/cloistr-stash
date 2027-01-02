import { useCallback, useEffect, useRef } from 'react'

/** Whether this dialog is still on screen, asked when something it began is done. */
export function useIsOpen(): () => boolean {
  const open = useRef(false)
  useEffect(() => {
    open.current = true
    return () => void (open.current = false)
  }, [])
  return useCallback(() => open.current, [])
}
