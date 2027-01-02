// What a failure is called on screen. Errors from the network, the relay and the
// signer carry words for a log ("publish timed out after 15000ms (possible auth
// hang)"); a person needs to know what happened and what to do. Everything else
// Stash throws is written for people already and passes unchanged.

const NO_RELAY = 'The relay could not be reached. Check your connection, then try again.'

const BY_NAME: Record<string, string> = {
  // It may have been stored: a second try without looking could save it twice.
  PublishTimeoutError: 'The relay did not confirm this, so it may or may not be saved. Reload to see before you try again.',
  AuthSignerError: 'Your signer did not answer, or refused. Check that it is connected, then try again.',
  AccountChangedError: 'Another account signed in, so this was stopped.',
}

const BY_TEXT: Array<[RegExp, string]> = [
  [/^(Connection timeout|Failed to connect to relay|Not connected to relay|Subscription timeout|Relay disconnected)$/, NO_RELAY],
  [/^(Relay notice: |Relay closed the read: )/, 'The relay could not answer. Try again in a moment.'],
  [/^(Failed to fetch|Load failed|NetworkError when attempting to fetch resource\.?)$/, 'The server could not be reached. Check your connection, then try again.'],
  [/^Not connected$/, 'You are not signed in.'],
]

/** "Failed to list files: 503", "Download failed: 404": what api.ts says of an answer. */
const WITH_STATUS = /^(?:Failed to [a-z ]+|Download failed|Upload failed): (\d{3})$/

export function plainError(err: unknown): string {
  const { name = '', message = '' } = (err ?? {}) as Partial<Error>
  const status = Number(WITH_STATUS.exec(message)?.[1])
  if (status === 401 || status === 403) return 'The server did not accept your sign-in. Sign out and in again, then try again.'
  if (status === 404) return 'The server does not have it (404).'
  if (status === 429 || status >= 500) return `The server could not answer (${status}). Try again in a moment.`
  return BY_NAME[name] ?? BY_TEXT.find(([text]) => text.test(message))?.[1] ?? (message || (typeof err === 'string' && err) || 'Something went wrong.')
}
