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
  it('Try again shows connecting from the click, before the provider reports isConnecting', () => {
    expect(signInScreen({ ...base, connectFailed: true, hasSharedSession: true, retrying: true })).toBe('connecting')
  })
  it('Go back leaves recovery even while the signer stays unreachable', () => {
    expect(signInScreen({ ...base, signerUnreachable: true, recoveryDismissed: true })).toBe('signin')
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
  it('Try again re-runs the shared signer connect, marks retrying first, and never reloads', () => {
    const i = app.indexOf('<SignerRecovery')
    const block = app.slice(i, app.indexOf('/>', i))
    expect(block).toContain('retrySignerConnect')
    expect(block).not.toContain('window.location.reload')
    expect(block.indexOf('setRetrying(true)')).toBeGreaterThan(-1)
    expect(block.indexOf('setRetrying(true)')).toBeLessThan(block.indexOf('retrySignerConnect'))
  })
  it('Go back dismisses recovery', () => {
    const i = app.indexOf('<SignerRecovery')
    expect(app.slice(i, app.indexOf('/>', i))).toContain('setRecoveryDismissed(true)')
  })
  it('the shared LoginModal is mounted outside the screen switch, so connecting cannot unmount it', () => {
    const modal = app.indexOf('<LoginModal isOpen={signInOpen')
    expect(modal).toBeGreaterThan(app.indexOf('<LandingPage'))
    expect(app.slice(app.indexOf('<LandingPage'), modal)).toMatch(/\)\}\s*<\/main>/)
  })
})

describe('signed out, the landing page uses the shared Sign In', () => {
  const dialog = readFileSync(join(__dirname, '..', 'components', 'LandingPage.tsx'), 'utf8')
  it('has no Connect with Extension / Connect with Remote Signer buttons', () => {
    expect(dialog).not.toMatch(/>\s*Connect with Extension\s*</)
    expect(dialog).not.toMatch(/>\s*Connect with Remote Signer\s*<\/button>/)
  })
  it('its Sign In asks the app to open the shared LoginModal', () => {
    expect(dialog).toContain('id="sign-in"')
    expect(dialog).toContain('onClick={onSignIn}')
    expect(dialog).not.toContain('<LoginModal')
  })
  it('Stash starts no connection of its own: it would not count for the shared session', () => {
    const appSrc = readFileSync(join(__dirname, '..', 'App.tsx'), 'utf8')
    expect(dialog + appSrc).not.toMatch(/\bconnect(ViaNostrConnect|Nip07|Nip46)\b/)
  })
})
