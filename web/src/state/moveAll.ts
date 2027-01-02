// Moving several files, and re-encrypting those that left a shared folder
// (specs/folder-sharing, F5). One that fails ends the moving, but not the
// re-encryption of those already moved: the person chose that the people of the
// folder lose them.

import type { StashFile } from './types'

export interface MoveSteps {
  move(file: StashFile): Promise<void>
  /** Whether the relay has the file at its new place. */
  arrived(file: StashFile): Promise<boolean>
  /** Whether the move takes it out of a shared folder. */
  leaves(file: StashFile): boolean
  /** Null: only move. */
  reencrypt: ((file: StashFile) => Promise<void>) | null
  /** False once another account is signed in. */
  goOn(): boolean
}

export interface Moved {
  moved: number
  /** Why the moving ended early. */
  error?: unknown
  /** Out of the folder, and its people can still open them: not what was chosen. */
  open: StashFile[]
}

export async function moveAll(files: StashFile[], steps: MoveSteps): Promise<Moved> {
  const moved: StashFile[] = []
  let unsure = 0
  const out: Moved = { moved: 0, open: [] }
  for (const file of files) {
    if (!steps.goOn()) break
    try {
      await steps.move(file)
      moved.push(file)
    } catch (err) {
      out.error = err
      // Only the answer may have been lost. Not known: re-encrypted to be safe, not counted.
      const there = steps.goOn() ? await steps.arrived(file).catch(() => null) : false
      if (there !== false) moved.push(file)
      if (there === null) unsure++
      break
    }
  }
  out.moved = moved.length - unsure
  if (!steps.reencrypt) return out
  for (const file of moved.filter((f) => steps.leaves(f))) {
    if (!steps.goOn()) return out
    try {
      await steps.reencrypt(file)
    } catch (err) {
      console.error('re-encrypting a moved file failed', err)
      out.open.push(file)
    }
  }
  return out
}
