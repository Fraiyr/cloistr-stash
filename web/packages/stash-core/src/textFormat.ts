// What a text file looked like before the editor opened it, so that a save
// changes only what the person changed. A text box holds LF line endings and
// decoding drops a byte-order mark: both are put back on save. Bytes that are
// not valid UTF-8 text cannot be put back, so such a file is refused.

/** The editor cannot open this file without risking its contents. */
export class UnsafeEncodingError extends Error {
  constructor() {
    super('This file uses a text encoding the editor cannot save safely.')
    this.name = 'UnsafeEncodingError'
  }
}

export interface TextFormat {
  original: Uint8Array
  /** The text as first handed to the editor (LF only, no BOM). */
  loaded: string
  bom: boolean
  /** The file's line ending; the most common one when it mixes them. */
  eol: '\n' | '\r\n' | '\r'
}

const count = (text: string, re: RegExp) => text.match(re)?.length ?? 0

export function openText(original: Uint8Array): TextFormat {
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(original)
  } catch {
    throw new UnsafeEncodingError()
  }
  // UTF-16 without a BOM is valid UTF-8 with a NUL beside every letter.
  if (text.includes('\0')) throw new UnsafeEncodingError()
  const bom = text.startsWith('\uFEFF')
  const crlf = count(text, /\r\n/g)
  const lf = count(text, /\n/g) - crlf
  const cr = count(text, /\r/g) - crlf
  return {
    original,
    loaded: text.slice(bom ? 1 : 0).replace(/\r\n?/g, '\n'),
    bom,
    eol: crlf > 0 && crlf >= lf && crlf >= cr ? '\r\n' : cr > lf ? '\r' : '\n',
  }
}

/** The bytes to save for `text`; the original bytes when nothing was changed. */
export function saveText(text: string, format: TextFormat | undefined): Uint8Array {
  if (!format) return new TextEncoder().encode(text)
  if (text === format.loaded) return format.original
  const body = format.eol === '\n' ? text : text.replace(/\n/g, format.eol)
  return new TextEncoder().encode((format.bom ? '\uFEFF' : '') + body)
}
