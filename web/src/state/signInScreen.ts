/**
 * Which top-level screen the signed-in gate shows.
 *
 * 'recovery' (the shared "could not reach your signer" screen, which says
 * "You are still signed in") only when there IS a session to recover: the
 * shared provider says the signer is unreachable, or a connect failed while a
 * shared session cookie exists. A failed connect with no session goes back to
 * the sign-in screen; telling a signed-out visitor "you are still signed in"
 * next to the header's Sign In was the contradiction found on the 2026-12-29
 * walk (card #612).
 */
export type SignInScreen = 'app' | 'connecting' | 'recovery' | 'signin'

export function signInScreen(s: {
  isConnected: boolean
  isConnecting: boolean
  connectFailed: boolean
  signerUnreachable: boolean
  hasSharedSession: boolean
  /** Try again pressed; the shared connect has not reported back yet. */
  retrying?: boolean
  /** Go back pressed on the recovery screen; cleared by the next connect. */
  recoveryDismissed?: boolean
}): SignInScreen {
  if (s.isConnected) return 'app'
  // A retry shows "connecting" from the click, not the signed-out page in the
  // gap before the shared provider sets isConnecting (review on !270).
  if (s.isConnecting || s.retrying) return 'connecting'
  if (s.recoveryDismissed) return 'signin'
  if (s.signerUnreachable) return 'recovery'
  if (s.connectFailed && s.hasSharedSession) return 'recovery'
  return 'signin'
}
