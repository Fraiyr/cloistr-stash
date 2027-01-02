// The signed-out page: what Stash is, and one Sign In. Signing in itself is the
// shared LoginModal, which App mounts; Stash runs no connect flow of its own
// (card #612), so a refusal, a sign-out elsewhere and the shared session are
// all handled in one place, @cloistr/ui.

import { SIGNER_URL } from '@cloistr/stash-core/serviceConfig'

// Display label only. A malformed configured value must not throw at module
// load (that would blank the login screen); show it as given instead.
const SIGNER_HOST = (() => {
  try {
    return new URL(SIGNER_URL).host
  } catch {
    return SIGNER_URL
  }
})()

export function LandingPage({ onSignIn }: { onSignIn: () => void }) {
  return (
    <div className="landing">
      <div className="landing-hero landing-container">
        {/* Brand */}
        <div className="landing-brand">
          <img src="/favicon.svg" alt="" className="landing-logo" />
          <h1 className="landing-title">Cloistr Stash</h1>
        </div>

        <p className="landing-tagline">Your files, encrypted before they leave your device.</p>

        {/* Feature cards */}
        <div className="landing-features">
          <div className="feature">
            <div className="feature-icon" aria-hidden="true">🔐</div>
            <h2>Private</h2>
            <p>Only you, and the people you share with, can open your files. Their names, sizes and kinds are not hidden yet.</p>
          </div>
          <div className="feature">
            <div className="feature-icon" aria-hidden="true">📁</div>
            <h2>Organized</h2>
            <p>Folders, drag-and-drop, and familiar file management.</p>
          </div>
          <div className="feature">
            <div className="feature-icon" aria-hidden="true">🔗</div>
            <h2>Yours</h2>
            <p>Built on Nostr and Blossom, two open standards: your identity works in other apps too.</p>
          </div>
        </div>

        {/* Auth buttons */}
        <div className="landing-auth">
          {/* The shared Cloistr sign-in (extension, remote signer, or account),
              the same one the header's Sign In opens: Stash no longer runs its
              own second connect flow (card #612). */}
          <button
            id="sign-in"
            type="button"
            className="btn btn-primary btn-large"
            onClick={onSignIn}
          >
            Sign In
          </button>
          <p className="auth-help">
            Need a Nostr identity?{' '}
            <a href={SIGNER_URL} target="_blank" rel="noopener noreferrer">
              Get one at {SIGNER_HOST}
            </a>
          </p>
        </div>
      </div>
    </div>
  )
}
