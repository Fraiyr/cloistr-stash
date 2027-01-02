// The new copy of a file when sharing of its folder is stopped (specs/folder-sharing,
// step 8). Two of the owner's devices may make it at the same moment; with what
// is random taken from the job's seed, both make the same one: same record,
// same key, same bytes.
//
// The one exception to "wrap keys, never derive them": only inside one stop job,
// from a 32-byte random seed made for that job alone, never from a root, folder
// or file key; the result is wrapped like any other key.
//
// The contents are part of it, so a key and nonce never meet other bytes. If
// how a file is encrypted changes (crypto.ts: the form, the chunk size), VERSION
// must change with it.

import { Crypto } from './crypto'

const VERSION = 'cloistr-stash-stop-copy-v1'

export interface SeededCopy {
  id: string
  /** Its record's address. */
  d: string
  key: Uint8Array
  nonce: Uint8Array
}

/** Made with the job, never added to one that has none. */
export const newSeed = (): string => Crypto.bytesToHex(crypto.getRandomValues(new Uint8Array(32)))

const enc = new TextEncoder()

/** Each part with its length in front, so that no two lists of parts read the same. */
function joined(parts: string[]): Uint8Array {
  const bytes = parts.map((p) => enc.encode(p))
  const out = new Uint8Array(bytes.reduce((n, b) => n + 4 + b.length, 0))
  let at = 0
  for (const b of bytes) {
    new DataView(out.buffer).setUint32(at, b.length)
    out.set(b, at + 4)
    at += 4 + b.length
  }
  return out
}

/** `contents`: the whole plaintext that is going to be encrypted. */
export async function seededCopy(seed: string, oldD: string, contents: Uint8Array): Promise<SeededCopy> {
  const raw = Crypto.hexToBytes(seed)
  if (raw.length !== 32) throw new Error('This stop cannot be gone on with: its record is damaged.')
  const input = await crypto.subtle.importKey('raw', raw as BufferSource, 'HKDF', false, ['deriveBits'])
  Crypto.wipeKey(raw)
  const hash = await Crypto.hash(contents)
  const take = async (label: string, bytes: number) =>
    new Uint8Array(
      await crypto.subtle.deriveBits(
        {
          name: 'HKDF',
          hash: 'SHA-256',
          salt: new Uint8Array(32) as BufferSource,
          info: joined([label, VERSION, oldD, hash]) as BufferSource,
        },
        input,
        bytes * 8,
      ),
    )
  return {
    id: Crypto.bytesToHex(await take('id', 16)),
    d: Crypto.bytesToHex(await take('address', 16)),
    key: await take('key', 32),
    nonce: await take('nonce', 24),
  }
}
