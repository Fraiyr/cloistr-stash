// "Unsaved text on this device": what the editor kept and no open editor is
// working on. The editor offers a text when its file is opened again; this list
// is how to reach one whose file was deleted or re-encrypted since.

import { useEffect, useState } from 'react'
import { clearDraft, listDrafts, notOpenElsewhere, onDraftsChange, type Draft } from '@cloistr/stash-core/drafts'
import { Keys } from '@cloistr/stash-core/keys'

/** `account` is who the screen is for: nobody else's texts are ever shown. */
export function KeptTextList({ account }: { account: string | null }) {
  const [drafts, setDrafts] = useState<Draft[]>([])

  useEffect(() => {
    let gone = false
    let retry: ReturnType<typeof setTimeout> | undefined
    let tries = 0
    setDrafts([])
    const load = () => {
      clearTimeout(retry)
      const fence = Keys.accountFence()
      // During a switch the keys still belong to the previous account.
      if (!account || fence?.pubkey !== account) {
        setDrafts([])
        if (account) retry = setTimeout(load, 500)
        return
      }
      const mine = () => !gone && Keys.isAccount(fence)
      void listDrafts(fence)
        .then(notOpenElsewhere)
        .then(
          (d) => mine() && setDrafts(d),
          () => {
            // The signer may still be waking up after a reload.
            if (mine() && tries++ < 10) retry = setTimeout(load, 2000)
          },
        )
    }
    load()
    const off = onDraftsChange(load)
    window.addEventListener('focus', load)
    return () => {
      gone = true
      clearTimeout(retry)
      off()
      window.removeEventListener('focus', load)
    }
  }, [account])

  const remove = (d: Draft) => {
    if (!window.confirm(`Delete the unsaved text of "${d.name || 'this file'}" from this device? This cannot be undone.`)) return
    void clearDraft(Keys.accountFence(), d.editor, d.fileId).catch((err: Error) => console.error('KeptTextList: not deleted', err))
  }

  if (drafts.length === 0) return null
  return (
    <details className="kept-text-list">
      <summary>Unsaved text on this device ({drafts.length})</summary>
      <ul>
        {drafts.map((d) => (
          <li key={`${d.fileId}:${d.editor}`}>
            {d.name || 'Unnamed file'}, {new Date(d.at).toLocaleString()}{' '}
            <button type="button" className="selection-btn" onClick={() => void navigator.clipboard?.writeText(d.text)}>
              Copy
            </button>{' '}
            <button type="button" className="selection-btn" onClick={() => remove(d)}>
              Delete
            </button>
          </li>
        ))}
      </ul>
    </details>
  )
}
