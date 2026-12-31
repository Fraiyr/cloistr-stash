// @vitest-environment jsdom
// Spec R46: the header's bell is Stash's own (new shares), not Space's, and it
// says and opens the same as the sidebar's Notifications entry. Rendered with
// the shared Header itself: only the sign-in state and the store are faked.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ connected: true, unread: 0 }))
vi.mock('@cloistr/ui/components', async (original) => {
  const real = await original<typeof import('@cloistr/ui/components')>()
  const auth = () => ({ authenticated: h.connected, pubkey: 'a'.repeat(64) })
  return { ...real, Header: (p: object) => createElement(real.Header, { ...p, auth: auth() }) }
})
vi.mock('../state/useStash', () => ({ useStash: () => ({ unreadNotificationCount: h.unread }) }))

import { AuthProvider } from '@cloistr/auth'
import { StashHeader } from './StashHeader'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let box: HTMLElement
const open = vi.fn()
const show = () => act(async () => root.render(createElement(AuthProvider, null, createElement(StashHeader, { onOpenNotifications: open }))))
const bells = () => [...box.querySelectorAll<HTMLElement>('.cloistr-notification-bell')]

beforeEach(() => {
  vi.stubGlobal('__CLOISTR_CONFIG__', { baseDomain: 'test.invalid', signerUrl: 'https://signer.test.invalid' })
  h.connected = true
  h.unread = 0
  open.mockReset()
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
})
afterEach(async () => {
  await act(async () => root.unmount())
  box.remove()
  vi.unstubAllGlobals()
})

describe('StashHeader', () => {
  it('has one bell, with the number of new shares', async () => {
    h.unread = 3
    await show()
    expect(bells()).toHaveLength(1)
    expect(bells()[0].getAttribute('aria-label')).toBe('3 unread notifications')
    expect(bells()[0].textContent).toBe('3')
  })
  it('opens Stash’s notifications and leads nowhere else', async () => {
    await show()
    expect(bells()[0].tagName).toBe('BUTTON')
    await act(async () => bells()[0].click())
    expect(open).toHaveBeenCalledTimes(1)
  })
  it('signed out there is no bell', async () => {
    h.connected = false
    await show()
    expect(bells()).toHaveLength(0)
  })
  it('the app uses it, and bell and sidebar open the same window', () => {
    const app = readFileSync(join(__dirname, '..', 'App.tsx'), 'utf8')
    expect(app).not.toMatch(/<Header\b/)
    expect(app).toMatch(/<StashHeader onOpenNotifications=\{\(\) => setNotificationsOpen\(true\)\}/)
    expect(app).toMatch(/<Sidebar[^/]*onOpenNotifications=\{\(\) => setNotificationsOpen\(true\)\}/)
  })
})
