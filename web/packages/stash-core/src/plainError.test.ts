import { AuthSignerError, PublishTimeoutError } from '@cloistr/collab-common/core'
import { expect, it } from 'vitest'
import { AccountChangedError } from './keys'
import { plainError } from './plainError'

it('says what to do, never what the code calls it', () => {
  const raw = [
    new PublishTimeoutError(15_000),
    new AuthSignerError('timed out waiting for the signer'),
    new AccountChangedError(),
    new TypeError('Failed to fetch'),
    ...['Connection timeout', 'Not connected to relay', 'Subscription timeout', 'Relay closed the read: auth-required: x', 'Relay notice: db down', 'Not connected', 'Failed to list files: 503', 'Download failed: 401', 'Failed to get file: 404'].map((m) => new Error(m)),
  ]
  for (const err of raw) {
    const said = plainError(err)
    expect(said, err.message).not.toContain(err.message)
    expect(said, err.message).not.toMatch(/\d+ ?ms|NIP-|auth-required|fetch|timeout|undefined/i)
  }
  expect(plainError(raw[0])).toContain('may or may not be saved')
  expect(plainError(new Error('Failed to list files: 503'))).toContain('(503)')
})

it('leaves alone what was written for people, and never says nothing', () => {
  for (const m of ['Your storage is full. Delete files you no longer need for good, then try again.', 'The downloaded bytes are not the ones this file was saved with', 'Download failed: the file is gone']) expect(plainError(new Error(m))).toBe(m)
  expect(plainError('just words')).toBe('just words')
  for (const nothing of [undefined, null, {}, new Error('')]) expect(plainError(nothing)).toBe('Something went wrong.')
})
