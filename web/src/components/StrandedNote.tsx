import { useEffect, useState } from 'react'

const keyFor = (account: string) => `cloistr-stash-stranded-told:${account}`

/** Said once per account and browser (spec R52). */
export function StrandedNote({ account, count: { files, folders } }: { account: string | null; count: { files: number; folders: number } }) {
  const [shown, setShown] = useState('')

  useEffect(() => {
    if (!account || files + folders === 0) return
    try {
      if (localStorage.getItem(keyFor(account))) return
      localStorage.setItem(keyFor(account), '1')
    } catch {
      // Storage blocked: said again next time.
    }
    const n = (many: number, one: string) => (many ? [`${many} ${one}${many === 1 ? '' : 's'}`] : [])
    const what = [...n(folders, 'folder'), ...n(files, 'file')].join(' and ')
    setShown(`${what} from deleted folders ${files + folders === 1 ? 'is' : 'are'} back in My Files.`)
  }, [account, files, folders])

  if (!shown) return null
  return (
    <div className="fb-key-warning" role="status">
      {shown}{' '}
      <button type="button" className="selection-btn" onClick={() => setShown('')}>
        OK
      </button>
    </div>
  )
}
