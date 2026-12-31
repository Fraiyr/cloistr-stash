import { useEffect, useState } from 'react'

const keyFor = (account: string) => `cloistr-stash-stranded-told:${account}`

/** Said once per account and browser (spec R52). */
export function StrandedNote({ account, count }: { account: string | null; count: number }) {
  const [shown, setShown] = useState(0)

  useEffect(() => {
    if (!account || count === 0) return
    try {
      if (localStorage.getItem(keyFor(account))) return
      localStorage.setItem(keyFor(account), '1')
    } catch {
      // Storage blocked: said again next time.
    }
    setShown(count)
  }, [account, count])

  if (shown === 0) return null
  return (
    <div className="fb-key-warning" role="status">
      {shown === 1 ? '1 file from a deleted folder is back in My Files.' : `${shown} files from deleted folders are back in My Files.`}{' '}
      <button type="button" className="selection-btn" onClick={() => setShown(0)}>
        OK
      </button>
    </div>
  )
}
