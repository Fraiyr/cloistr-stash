import { shortNpub } from '@cloistr/stash-core/recipient'
import type { StopRun } from '../state/folderStops'

export const count = (n: number, one: string) => `${n} ${n === 1 ? one : `${one}s`}`

/** "npub1abc…", "npub1abc… and npub1def…", "3 people". */
export const peopleText = (people: readonly string[]) => (people.length > 2 ? `${people.length} people` : people.map(shortNpub).join(' and '))

/** “A”, “A” and “B”, “A”, “B” and “C”: all of them, always. */
export const namesText = (names: readonly string[]) => {
  const said = names.map((n) => `“${n}”`)
  return said.length < 2 ? said.join('') : `${said.slice(0, -1).join(', ')} and ${said.at(-1)}`
}

/** Where an unfinished stop is (F12). Never reads as done. */
export function stopText(removed: readonly string[], run: StopRun | undefined): string {
  const who = peopleText(removed)
  if (run?.open === undefined) return `${who} may still be able to open files in this folder. How many could not be checked yet.`
  // Nothing left to re-encrypt, but the last look is still to come.
  if (run.open === 0) return `The last check is still to do: ${who} may still be able to open a file that was added meanwhile.`
  return `${who} can still open ${count(run.open, 'file')} in this folder.`
}

export function stepText(run: StopRun): string {
  if (run.step === undefined) return 'Starting…'
  if (run.step < 6) return 'Giving the folder new keys…'
  if (run.step < 8) return 'Checking that no other device added a file meanwhile. This takes a minute…'
  if (run.step === 8) return `Re-encrypting the files: ${run.open ?? 0} to go…`
  return 'Last check…'
}
