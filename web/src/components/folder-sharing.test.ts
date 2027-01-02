// @vitest-environment jsdom
// specs/folder-sharing: what the dialogs say and do. The sharing itself is a
// stand-in here; it is tested in stash-core (stopSharing, stopPorts).
import { act, createElement, type FunctionComponent } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const [ALICE, BOB] = ['a', 'b'].map((c) => c.repeat(64))
const h = vi.hoisted(() => ({
  ctx: {} as Record<string, unknown>,
  core: {} as Record<string, import('vitest').Mock<(...args: unknown[]) => unknown>>,
  sharesError: null as Error | null,
  toast: (() => {}) as unknown as import('vitest').Mock<(text: string) => void>,
  auth: { pubkey: '1'.repeat(64) },
}))
vi.mock('@cloistr/ui/components', async () => {
  const { createElement: el } = await import('react')
  return { useToast: () => ({ error: h.toast }), Modal: (p: { title: string; children: unknown; footer: unknown }) => el('div', null, el('h2', null, p.title), p.children as never, p.footer as never) }
})
vi.mock('../state/useStash', () => ({ useStash: () => h.ctx }))
vi.mock('@cloistr/stash-core/authBridge', () => ({ authPort: h.auth }))
vi.mock('@cloistr/stash-core/activity', () => ({ logActivity: () => {} }))
vi.mock('@cloistr/stash-core/stopPorts', () => ({
  UnreadableSharesError: class extends Error {
    constructor(readonly shares: object[]) {
      super('1 of your shares could not be read, so who has access is not known.')
    }
  },
  stopPorts: async () => ({ withdrawShares: async (ids: string[]) => h.core.withdrawShares(ids), drive: async () => h.ctx.drive, ownShares: async () => (h.sharesError ? Promise.reject(h.sharesError) : []) }),
}))
vi.mock('@cloistr/stash-core/stopSharing', () => {
  class CannotOpenAllError extends Error {
    constructor(readonly ids: string[]) {
      super('1 item in this folder cannot be opened, so the person will not see it.')
    }
  }
  class OtherDeviceError extends Error {}
  const isWorkedOnElsewhere = (job?: { worker?: string }) => job?.worker === 'other'
  const call = (name: string) => (...args: unknown[]) => h.core[name](...args.slice(1))
  return { CannotOpenAllError, OtherDeviceError, isWorkedOnElsewhere, ...Object.fromEntries(['shareFolderWith', 'stopSharing', 'continueStop', 'stopStatus', 'deleteLocked', 'reencryptMovedOut'].map((n) => [n, call(n)])) }
})

import { CannotOpenAllError, OtherDeviceError } from '@cloistr/stash-core/stopSharing'
import { UnreadableSharesError } from '@cloistr/stash-core/stopPorts'
import { shortNpub } from '@cloistr/stash-core/recipient'
import { FolderAccessModal } from './FolderAccessModal'
import { MoveOutDialog } from './MoveOutDialog'
import { ShareFolderModal } from './ShareFolderModal'
import { StopSharingNotice } from './StopSharingNotice'
import { forgetRuns } from '../state/folderStops'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let root: Root
let box: HTMLElement
const text = () => box.textContent!
const button = (re: RegExp) => [...box.querySelectorAll('button')].find((b) => re.test(b.textContent!))
const click = (re: RegExp) => act(async () => button(re)!.click())
const show = (c: FunctionComponent<any>, props: object = {}) => act(async () => root.render(createElement(c, { ...props, key: Math.random() })))

const people = (...who: string[]) => who.map((pubkey) => ({ pubkey, since: 1_767_000_000, share: 's' }))
function drive(over: object = {}) {
  return {
    files: [{ id: 'f1', d: 'd1', name: 'a.jpg', folder_id: 'p', sealed: true, sha256: 'e'.repeat(64), encrypted_size: 2048 }],
    folders: [{ id: 't', name: 'Trips', sealed: true }, { id: 'p', name: 'Photos', parent_id: 't', sealed: true }, { id: 'r', name: 'Raw', parent_id: 'p', sealed: true }],
    shareLists: new Map([['p', { people: people(ALICE, BOB), left: [] }]]),
    stopJobs: new Map(),
    unreadable: [],
    shape: 'sealed',
    ...over,
  }
}
const manage = (drv: object, folder: object = { id: 'p' }) => {
  Object.assign(h.ctx, { drive: drv, managedFolder: folder })
  return show(FolderAccessModal, { onShare: () => {} })
}

beforeEach(() => {
  forgetRuns()
  h.sharesError = null
  h.toast = vi.fn()
  h.auth.pubkey = '1'.repeat(64)
  h.core = Object.fromEntries(['shareFolderWith', 'deleteLocked', 'reencryptMovedOut', 'withdrawShares'].map((n) => [n, vi.fn(async () => {})]))
  h.core.stopSharing = vi.fn(async () => ({ done: true, open: 0, failed: new Map() }))
  h.core.continueStop = vi.fn(async () => ({ done: true, open: 0, failed: new Map() }))
  h.core.stopStatus = vi.fn(async () => ({ open: 12 }))
  h.ctx = { drive: drive(), managedFolder: null, moveOutOffer: null, manageFolderAccess: vi.fn(), setMoveOutOffer: vi.fn(), loadFolderTree: vi.fn(async () => {}), reloadCurrentView: vi.fn(async () => {}) }
  vi.stubGlobal('confirm', () => true)
  box = document.body.appendChild(document.createElement('div'))
  root = createRoot(box)
})
afterEach(async () => {
  await act(async () => root.unmount())
  box.remove()
})

describe('Share a folder', () => {
  const open = async (who = ALICE) => {
    await show(ShareFolderModal, { folderId: 'p', onClose: () => {} })
    const input = box.querySelector('input')
    if (!input) return
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, who)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  it('says what they get, and how much is in it, before it shares; no Expires', async () => {
    await open()
    expect(text()).toContain('They can open every file in this folder and its subfolders, also files you add later, until you stop sharing. What they download stays with them.')
    expect(text()).toContain('1 file and 1 subfolder')
    expect(text()).not.toMatch(/expire/i)
    expect(h.core.shareFolderWith).not.toHaveBeenCalled()
    await click(/^Share$/)
    expect(h.core.shareFolderWith).toHaveBeenCalledWith('p', ALICE, [])
    expect(text()).toContain(`Shared with ${shortNpub(ALICE)}.`)
  })
  it('refuses something that is no key', async () => {
    await open('alice')
    await click(/^Share$/)
    expect(h.core.shareFolderWith).not.toHaveBeenCalled()
    expect(text()).toContain('Enter the recipient as an npub')
  })
  it('an item that cannot be opened: named first, and shared without it only when told to', async () => {
    h.core.shareFolderWith.mockRejectedValueOnce(new CannotOpenAllError(['deadbeef99']))
    await open()
    await click(/^Share$/)
    expect(text()).toMatch(/Nothing was shared yet\. 1 item.*record deadbeef\)/)
    await click(/^Share without it$/)
    expect(h.core.shareFolderWith).toHaveBeenLastCalledWith('p', ALICE, ['deadbeef99'])
  })
  // cloistr-pr, 2027-01-02: its answer appeared under the next folder's name.
  it('closed while it shares: the next folder shows nothing of it, and a failure is said all the same', async () => {
    const keep = (folderId: string | null) => act(async () => root.render(createElement(ShareFolderModal, { folderId, onClose: () => {} })))
    for (const [err, back] of [[new CannotOpenAllError(['deadbeef99']), true], [new Error('relay away'), true], [new Error('relay away'), false]] as const) {
      let fail = (_: Error) => {}
      h.core.shareFolderWith.mockImplementationOnce(() => new Promise((_, no) => void (fail = no)))
      h.auth.pubkey = '1'.repeat(64)
      h.toast.mockClear()
      await open()
      await keep('p')
      const input = box.querySelector('input')!
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, ALICE)
        input.dispatchEvent(new Event('input', { bubbles: true }))
      })
      await click(/^Share$/)
      await keep(null)
      await keep('t')
      if (!back) h.auth.pubkey = '2'.repeat(64) // somebody else has signed in
      await act(async () => fail(err))
      expect(text()).toContain('Share “Trips”')
      expect(text()).not.toMatch(/That did not work|Nothing was shared yet|without it/)
      expect(box.querySelector('input')!.value).toBe('')
      if (back) expect(h.toast).toHaveBeenCalledWith(`“Photos” was not shared: ${err.message}`)
      else expect(h.toast).not.toHaveBeenCalled()
    }
  })
  it('half sealed, a stop open, or a list that cannot be read: nothing to fill in', async () => {
    for (const [over, words] of [
      [{ files: [{ id: 'o', sealed: false }] }, 'sealed first'],
      [{ stopJobs: new Map([['t', { removed: [BOB] }]]) }, 'Finish “Stop sharing” for “Trips” first'],
      [{ unreadable: [{ kind: 30079, d: 'x', reason: 'shares: odd' }] }, 'could not be checked'],
    ] as const) {
      h.ctx.drive = drive(over)
      await open()
      expect(text()).toContain(words)
      expect(button(/^Share$/)).toBeUndefined()
    }
  })
})

describe('Manage access', () => {
  it('lists each person and since when; Cancel changes nothing', async () => {
    await manage(drive())
    expect(text()).toContain(shortNpub(ALICE))
    expect(text()).toContain(`since ${new Date(1_767_000_000_000).toLocaleDateString()}`)
    await click(/^Stop sharing…$/)
    expect(text()).toContain('To re-encrypt: 1 file, 2')
    expect(text()).toMatch(/needs 2\S* KB of free storage while it works/)
    expect(text()).toContain('Copies they already downloaded stay readable.')
    expect(text()).toContain(`Access stays for ${shortNpub(BOB)}`)
    await click(/^Cancel$/)
    expect(h.core.stopSharing).not.toHaveBeenCalled()
  })
  it('stops for one person, or for everybody', async () => {
    await manage(drive())
    await click(/^Stop sharing…$/)
    await click(/^Stop sharing$/)
    expect(h.core.stopSharing.mock.calls[0].slice(0, 3)).toEqual(['p', [ALICE], {}])
    await manage(drive())
    await click(/everybody/)
    await click(/^Stop sharing$/)
    expect(h.core.stopSharing.mock.calls[1].slice(0, 3)).toEqual(['p', [ALICE, BOB], {}])
  })
  it('asks whether a share of a subfolder ends as well; unticked, it stays', async () => {
    const shareLists = new Map([['p', { people: people(ALICE), left: [] }], ['r', { people: people(ALICE), left: [] }]])
    await manage(drive({ shareLists }))
    await click(/^Stop sharing…$/)
    expect(text()).toContain('“Raw” with')
    const box1 = box.querySelector<HTMLInputElement>('input[type=checkbox]')!
    expect(box1.checked).toBe(true)
    await act(async () => box1.click())
    await click(/^Stop sharing$/)
    expect(h.core.stopSharing.mock.calls[0][2]).toEqual({ r: [ALICE] })
  })
  it('open to them through a folder above: says so, and offers that one', async () => {
    await manage(drive({ shareLists: new Map([['p', { people: people(ALICE), left: [] }], ['t', { people: people(ALICE), left: [] }]]) }))
    await click(/^Stop sharing…$/)
    expect(text()).toContain('“Trips” contains this folder and is shared with the same person')
    expect(button(/^Stop sharing$/)).toBeUndefined()
    await click(/^Stop sharing “Trips” instead/)
    expect(h.ctx.manageFolderAccess).toHaveBeenCalledWith({ id: 't', stop: [ALICE] })
  })
  it('shares that cannot be read: it does not go on with half the answer', async () => {
    h.sharesError = new Error('2 of your shares could not be read')
    await manage(drive())
    await click(/^Stop sharing…$/)
    expect(text()).toContain('Could not check what this would do: 2 of your shares could not be read')
    expect(button(/^Stop sharing$/)).toBeUndefined()
  })
  it('a share that can never be read is named; withdrawn, it is checked again', async () => {
    h.sharesError = new UnreadableSharesError([{ id: 'deadbeef99', pubkey: BOB, createdAt: 1_767_000_000 }])
    await manage(drive())
    await click(/^Stop sharing…$/)
    expect(text()).toContain(`with ${shortNpub(BOB)}`)
    expect(text()).toContain('record deadbeef')
    h.sharesError = null
    await click(/^Withdraw it$/)
    expect(h.core.withdrawShares).toHaveBeenCalledWith(['deadbeef99'])
    expect(button(/^Stop sharing$/)).toBeTruthy()
  })
  it('files moved out are named, and can be re-encrypted', async () => {
    await manage(drive({ shareLists: new Map([['p', { people: [], left: [{ d: 'd1', id: 'f1', people: [ALICE] }] }]]) }))
    expect(text()).toContain('Moved out, but still open')
    await click(/^Re-encrypt$/)
    expect(h.core.reencryptMovedOut).toHaveBeenCalledWith('d1')
  })
  // cloistr-pr, 2027-01-02: a second run beside the first would make a second copy.
  it('closed while it re-encrypts: opened again it is still busy, and a failure is said, then and there', async () => {
    const out = drive({ shareLists: new Map([['p', { people: [], left: [{ d: 'd1', id: 'f1', people: [ALICE] }] }]]) })
    let fail = (_: Error) => {}
    h.core.reencryptMovedOut.mockImplementationOnce(() => new Promise((_, no) => void (fail = no)))
    await manage(out)
    await click(/^Re-encrypt$/)
    await manage(out) // another instance: the first is gone
    expect(button(/^Re-encrypting…$/)!.disabled).toBe(true)
    expect(h.core.reencryptMovedOut).toHaveBeenCalledTimes(1)
    await act(async () => fail(new Error('file server away')))
    expect(h.toast).toHaveBeenCalledWith('Access to “Photos”: file server away')
    expect(text()).toContain('file server away')
    await click(/^Re-encrypt$/)
    expect(h.core.reencryptMovedOut).toHaveBeenCalledTimes(2)
    expect(text()).not.toContain('file server away')
  })
})

describe('a stop that is not finished', () => {
  const stopped = (over: object = {}) => drive({ stopJobs: new Map([['p', { folderId: 'p', removed: [ALICE], step: 8 }]]), ...over })
  it('is said on load, with how many files are still open, and Retry goes on with it', async () => {
    h.ctx.drive = stopped()
    await show(StopSharingNotice)
    expect(text()).toContain(`“Stop sharing” for “Photos” is not finished. ${shortNpub(ALICE)} can still open 12 files in this folder.`)
    await click(/^Retry$/)
    expect(h.core.continueStop.mock.calls[0][0]).toBe('p')
    expect(h.ctx.loadFolderTree).toHaveBeenCalled()
  })
  it('never reads as done while it is there: not with the count unknown, nor with none left', async () => {
    h.ctx.drive = stopped()
    h.core.stopStatus.mockRejectedValueOnce(new Error('relay away'))
    await show(StopSharingNotice)
    expect(text()).toContain('could not be checked yet')
    forgetRuns()
    h.core.stopStatus.mockResolvedValueOnce({ open: 0 })
    await show(StopSharingNotice)
    expect(text()).toContain('The last check is still to do')
  })
  it('a job that cannot be read is said too', async () => {
    h.ctx.drive = drive({ unreadable: [{ kind: 30079, d: 'x', reason: 'stop: odd' }] })
    await show(StopSharingNotice)
    expect(text()).toContain('could not check')
  })
  it('a run that leaves files open names them and why; nothing else can be started', async () => {
    h.core.continueStop.mockResolvedValueOnce({ done: false, open: 1, failed: new Map([['f1', 'file server away']]) })
    await manage(stopped())
    await click(/^Retry$/)
    expect(text()).toContain('can still open 1 file')
    expect(text()).toContain('a.jpg: file server away')
    for (const re of [/^Stop sharing…$/, /everybody/, /^Share with/]) expect(button(re)!.disabled).toBe(true)
  })
  it('once it has begun the list is read again, and says whose access is being ended', async () => {
    h.core.stopSharing.mockImplementationOnce(async (...args) => {
      ;(args[3] as (p: object) => void)({ step: 1, open: 1 })
      await new Promise(() => {})
    })
    await manage(drive())
    await click(/^Stop sharing…$/)
    await click(/^Stop sharing$/)
    expect(h.ctx.loadFolderTree).toHaveBeenCalledTimes(1)
    await manage(stopped())
    expect(text()).toContain(`${shortNpub(ALICE)}access is being ended`)
    expect(text()).toContain('Giving the folder new keys…')
    expect([...box.querySelectorAll('button')].filter((b) => b.textContent === 'Stop sharing…')).toHaveLength(1)
  })
  it('held up by a share that can never be read: withdrawing it goes on', async () => {
    h.core.continueStop.mockRejectedValueOnce(new UnreadableSharesError([{ id: 'deadbeef99', pubkey: BOB, createdAt: 1 }]))
    await manage(stopped())
    await click(/^Retry$/)
    expect(text()).toContain('It stopped: 1 of your shares could not be read')
    await click(/^Withdraw it$/)
    expect(h.core.withdrawShares).toHaveBeenCalledWith(['deadbeef99'])
    expect(h.core.continueStop).toHaveBeenCalledTimes(2)
  })
  describe('another device is at it', () => {
    beforeEach(() => void vi.useFakeTimers())
    afterEach(() => void vi.useRealTimers())
    const minute = () => act(async () => void (await vi.advanceTimersByTimeAsync(60_000)))

    it('says so, offers no Retry, follows it, and reads the drive again once it is done', async () => {
      h.ctx.drive = stopped()
      h.core.continueStop.mockRejectedValueOnce(new OtherDeviceError())
      await show(StopSharingNotice)
      await click(/^Retry$/)
      expect(text()).toContain('Another of your devices is finishing this.')
      expect(button(/^Retry$/)).toBeUndefined()
      h.core.stopStatus.mockResolvedValueOnce({ open: 4, job: { worker: 'other' } })
      await minute()
      expect(text()).toContain('can still open 4 files')
      const read = (h.ctx.loadFolderTree = vi.fn(async () => {}))
      h.core.stopStatus.mockResolvedValueOnce(null)
      await minute()
      expect(read).toHaveBeenCalledTimes(1)
    })
    // cloistr-pr, 2027-01-02: it stayed "another device" for good, with no Retry.
    it('another account was signed in meanwhile: back again, it is looked up afresh', async () => {
      h.ctx.drive = stopped()
      h.core.stopStatus.mockResolvedValueOnce({ open: 4, job: { worker: 'other' } })
      await show(StopSharingNotice)
      expect(button(/^Retry$/)).toBeUndefined()
      const mine = h.auth.pubkey
      h.auth.pubkey = '2'.repeat(64)
      await minute()
      h.auth.pubkey = mine
      await show(StopSharingNotice)
      expect(text()).toContain('can still open 12 files')
      expect(button(/^Retry$/)).toBeTruthy()
    })
    it('it went away: Retry is offered here', async () => {
      h.ctx.drive = stopped()
      h.core.stopStatus.mockResolvedValueOnce({ open: 4, job: { worker: 'other' } })
      await show(StopSharingNotice)
      expect(button(/^Retry$/)).toBeUndefined()
      await minute()
      expect(button(/^Retry$/)).toBeTruthy()
    })
  })
  it('a file nobody can read: Delete it is the way out', async () => {
    await manage(stopped({ unreadable: [{ kind: 30078, d: 'deadbeef99', reason: 'x', in: 'r' }] }))
    await click(/^Delete it$/)
    expect(h.core.deleteLocked).toHaveBeenCalledWith('deadbeef99')
  })
})

describe('moving out of a shared folder', () => {
  it('names who can still open it; each answer does its own thing', async () => {
    const run = vi.fn(async () => {})
    h.ctx.moveOutOffer = { names: ['a.jpg'], leaving: [{ id: 'p', name: 'Photos', people: [ALICE] }], run }
    await show(MoveOutDialog)
    expect(text()).toContain(`“Photos” is shared with ${shortNpub(ALICE)}, who can still open the file after the move.`)
    await click(/^Cancel$/)
    expect(run).not.toHaveBeenCalled()
    await click(/^Only move$/)
    await click(/^Move and re-encrypt$/)
    expect(run.mock.calls).toEqual([[false], [true]])
  })
})
