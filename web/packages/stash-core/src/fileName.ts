const NAME_MAX = 120
const NAME_TAIL = 20

// Characters that are not seen, or that change the order the others are shown
// in: "invoice<U+202E>fdp.exe" reads as "invoiceexe.pdf". The zero-width
// joiners (U+200C, U+200D) stay: Persian and emoji need them.
const UNSEEN =
  /[\p{Cc}\p{Cs}\u00AD\u061C\u180E\u200B\u200E\u200F\u2028-\u202E\u2060-\u206F\uFEFF\u{E0000}-\u{E007F}]/gu

/**
 * A name fit to show and to save under, when somebody else chose it: it may
 * not hide what the file is.
 */
export function cleanFileName(name: unknown): string | undefined {
  if (typeof name !== 'string') return undefined
  const clean = name
    .replace(UNSEEN, '')
    .replace(/[/\\:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[ .]+|[ .]+$/g, '')
  const chars = [...clean]
  if (chars.length <= NAME_MAX) return clean || undefined
  // The ending says what it is: keep it in sight.
  return [...chars.slice(0, NAME_MAX - NAME_TAIL - 1), '…', ...chars.slice(-NAME_TAIL)].join('')
}
