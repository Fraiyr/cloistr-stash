/**
 * The delete confirmation names what it will delete (review on card #612):
 * a bare count let Delete remove files the user could no longer see.
 * Up to `max` names, quoted, then "and N more".
 */
export function describeSelection(names: ReadonlyArray<string>, max = 5): string {
  if (names.length === 0) return 'nothing'
  const shown = names.slice(0, max).map((n) => `"${n}"`)
  const rest = names.length - shown.length
  if (rest > 0) return `${shown.join(', ')} and ${rest} more`
  if (shown.length === 1) return shown[0]
  return `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`
}
