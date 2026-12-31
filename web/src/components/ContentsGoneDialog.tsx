import { useEffect, useState } from 'react'
import { ConfirmModal } from '@cloistr/ui/components'
import { Sharing } from '@cloistr/stash-core/sharing'
import { useStash } from '../state/useStash'

/** "Remove from list" for a file whose contents are no longer stored (spec R49). */
export function ContentsGoneDialog() {
  const { goneFile: file, setGoneFile, permanentDeleteFile } = useStash()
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
        if (file) void permanentDeleteFile(file)
      }}
      title="Contents no longer stored"
      message={
        `The contents of "${file?.name}" are no longer stored, so it cannot be opened. ` +
        (versions ? 'It has earlier versions: look under Versions first, one of them may still open. They would be removed too. ' : '') +
        'You can remove it from your list. This cannot be undone.'
      }
      confirmText="Remove from list"
    />
  )
}
