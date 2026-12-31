import { useEffect, useState } from 'react'
import { ConfirmModal } from '@cloistr/ui/components'
import { Sharing } from '@cloistr/stash-core/sharing'
import { useStash } from '../state/useStash'

/**
 * "Remove from list" for a file whose contents are no longer stored (spec R49).
 * To Trash, never for good: a storage fault can look the same for hours and
 * end, and the record holds the file's only key.
 */
export function ContentsGoneDialog() {
  const { goneFile: file, setGoneFile, deleteFile } = useStash()
  const [versions, setVersions] = useState<number | null>(null)

  useEffect(() => {
    let stale = false
    setVersions(null)
    if (file) void Sharing.earlierVersions(file).then((v) => !stale && setVersions(v.length), () => {})
    return () => {
      stale = true
    }
  }, [file])

  return (
    <ConfirmModal
      isOpen={!!file}
      onClose={() => setGoneFile(null)}
      onConfirm={() => {
        setGoneFile(null)
        if (file) void deleteFile(file)
      }}
      title="Contents no longer stored"
      message={
        `The contents of "${file?.name}" are no longer stored, so it cannot be opened. ` +
        (versions ? 'It has earlier versions: look under Versions first, one of them may still open. ' : '') +
        'You can remove it from your list. It moves to Trash, and you can restore it from there if its contents come back.'
      }
      confirmText="Remove from list"
    />
  )
}
