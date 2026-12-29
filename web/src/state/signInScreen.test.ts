// Card #612 (1): after a failed connect, Stash showed "Signing was declined...
// You are still signed in" even with no session (the header said Sign In), and
// Try again only reloaded the page.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'
import { signInScreen } from './signInScreen'

const base = { isConnected: false, isConnecting: false, connectFailed: false, signerUnreachable: false, hasSharedSession: false }

describe('signInScreen', () => {
  it('a failed connect with no session goes back to sign-in, not "you are still signed in"', () => {
    expect(signInScreen({ ...base, connectFailed: true })).toBe('signin')
  })
  it('a failed connect with a session offers recovery', () => {
    expect(signInScreen({ ...base, connectFailed: true, hasSharedSession: true })).toBe('recovery')
  })
  it('the shared provider saying the signer is unreachable offers recovery', () => {
    expect(signInScreen({ ...base, signerUnreachable: true })).toBe('recovery')
  })
  it('connected wins, then connecting', () => {
    expect(signInScreen({ ...base, isConnected: true, connectFailed: true })).toBe('app')
    expect(signInScreen({ ...base, isConnecting: true, signerUnreachable: true })).toBe('connecting')
  })
})

describe('App wiring', () => {
  const app = readFileSync(join(__dirname, '..', 'App.tsx'), 'utf8')
  it('chooses the screen with signInScreen', () => {
    expect(app).toContain('signInScreen({')
  })
  it('Try again re-runs the shared signer connect instead of reloading the page', () => {
    const i = app.indexOf('<SignerRecovery')
    const block = app.slice(i, app.indexOf('/>', i))
    expect(block).toContain('retrySignerConnect')
    expect(block).not.toContain('window.location.reload')
  })
})

describe('signed out, the landing page uses the shared Sign In', () => {
  const dialog = readFileSync(join(__dirname, '..', 'components', 'NIP46Dialog.tsx'), 'utf8')
  it('has no Connect with Extension / Connect with Remote Signer buttons', () => {
    expect(dialog).not.toMatch(/>\s*Connect with Extension\s*</)
    expect(dialog).not.toMatch(/>\s*Connect with Remote Signer\s*<\/button>/)
  })
  it('its Sign In opens the shared LoginModal', () => {
    expect(dialog).toMatch(/<LoginModal isOpen=\{signInOpen\}/)
    expect(dialog).toContain('id="sign-in"')
  })
})
