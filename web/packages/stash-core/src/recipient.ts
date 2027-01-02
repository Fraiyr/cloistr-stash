// The one place a share or invite recipient is read: an npub or a 64-character
// hex public key, returned as lower-case hex. Anything else is refused, so a
// share is never addressed to a key nobody holds.
import { nip19 } from 'nostr-tools'

export class InvalidRecipientError extends Error {
  constructor() {
    super('Enter the recipient as an npub or a 64-character hex public key.')
    this.name = 'InvalidRecipientError'
  }
}

export function recipientHex(input: string): string {
  const value = input.trim()
  if (/^[0-9a-f]{64}$/i.test(value)) return value.toLowerCase()
  if (value.toLowerCase().startsWith('npub1')) {
    try {
      const decoded = nip19.decode(value.toLowerCase())
      if (decoded.type === 'npub') return decoded.data
    } catch {
      // not a valid npub
    }
  }
  throw new InvalidRecipientError()
}

/** A key as people know it, shortened for a list; the whole one belongs in the title. */
export function shortNpub(pubkey: string): string {
  const npub = nip19.npubEncode(pubkey)
  return `${npub.slice(0, 12)}…${npub.slice(-6)}`
}
