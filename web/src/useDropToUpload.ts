// Files and folders dropped anywhere on the page are uploaded (spec R19). Only
// the list used to take them: in the blank space under a short one the browser
// opened the file in place of Stash.

import { useEffect, useRef } from 'react'

export interface DropToUpload {
  /** Why nothing can be dropped here now. */
  refusal: string | null
  uploadFiles: (files: File[]) => Promise<void>
  uploadDirectory: (entries: FileSystemEntry[]) => Promise<void>
  say: (message: string) => void
}

export function useDropToUpload(active: boolean, now: DropToUpload): void {
  const latest = useRef(now)
  latest.current = now

  useEffect(() => {
    if (!active) return
    // Text dragged into a field is none of ours.
    const carriesFiles = (e: DragEvent) => Array.from(e.dataTransfer?.types ?? []).includes('Files')
    const onDragOver = (e: DragEvent) => {
      if (carriesFiles(e)) e.preventDefault()
    }
    const onDrop = (e: DragEvent) => {
      if (!carriesFiles(e) || !e.dataTransfer) return
      e.preventDefault()
      const { refusal, uploadFiles, uploadDirectory, say } = latest.current
      // Closed dialogs stay in the page, hidden.
      if (document.querySelector('[role="dialog"]:not(.hidden, .hidden *), .modal:not(.hidden)')) return
      if (refusal) return say(refusal)
      // Read before the first await: the browser empties the list after the drop.
      const entries = Array.from(e.dataTransfer.items)
        .map((item) => item.webkitGetAsEntry?.())
        .filter((entry): entry is FileSystemEntry => Boolean(entry))
      const files = Array.from(e.dataTransfer.files)
      const failed = (err: unknown) => {
        console.error('drop to upload failed', err)
        say('Could not upload what you dropped. Check that you are signed in and try again.')
      }
      // A dropped folder is in `files` too, as a file that cannot be read.
      if (entries.some((entry) => entry.isDirectory)) uploadDirectory(entries).catch(failed)
      else if (files.length > 0) uploadFiles(files).catch(failed)
    }
    window.addEventListener('dragover', onDragOver)
    window.addEventListener('drop', onDrop)
    return () => {
      window.removeEventListener('dragover', onDragOver)
      window.removeEventListener('drop', onDrop)
    }
  }, [active])
}
