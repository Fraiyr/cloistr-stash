// Deletion events (kind 5) in small portions. The relay works through the
// names in one event, and on production (2026-12-30) 10 names took 3 s and 50
// took 34 s: past the publish timeout, with some records gone, some not, and
// the event itself not kept. Sending the same one again is safe and finishes
// it.

/** The most names one deletion event carries. */
export const NAMES_PER_DELETION = 5
const TRIES = 3

export function inPortions<T>(items: T[]): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += NAMES_PER_DELETION) out.push(items.slice(i, i + NAMES_PER_DELETION))
  return out
}

/** Publish, repeating one that timed out. Any other failure is thrown at once. */
export async function repeatOnTimeout<T>(publish: () => Promise<T>): Promise<T> {
  for (let n = 1; ; n++) {
    try {
      return await publish()
    } catch (err) {
      if ((err as Error)?.name !== 'PublishTimeoutError' || n >= TRIES) throw err
    }
  }
}
