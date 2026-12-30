// @vitest-environment jsdom
// "Encrypt old files" deleted each original's bytes itself, so of two files with
// the same contents the second lost its bytes before it was encrypted, and the
// old records stayed behind. It must go through the permanent delete, which
// keeps bytes another record names.
import { createElement } from 'react'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const { calls, del, BlobDeleteError } = vi.hoisted(() => ({
  calls: [] as string[],
  del: { left: false },
  BlobDeleteError: class extends Error {},
}))
vi.mock('@cloistr/ui/components', () => ({ Modal: (p: { children: unknown }) => p.children }))
vi.mock('@cloistr/stash-core/authBridge', () => ({ authPort: { isConnected: true, createDeleteAuth: async () => 'x' } }))
vi.mock('@cloistr/stash-core/api', () => ({
  API: { getDownloadURL: (s: string) => `/dl/${s}`, deleteFile: async (s: string) => void calls.push(`raw-delete:${s}`) },
}))
vi.mock('@cloistr/stash-core/upload', () => ({ uploadEncryptedBytes: async (_d: unknown, n: string) => void calls.push(`encrypt:${n}`) }))
vi.mock('@cloistr/stash-core/operations', () => ({
  BlobDeleteError,
  blobsOf: (f: { sha256: string; versions?: Array<{ sha256: string }> }) => [f.sha256, ...(f.versions ?? []).map((v) => v.sha256)],
  permanentDeleteFile: async (f: { name: string }) => {
    calls.push(`delete:${f.name}`)
    if (del.left) throw new BlobDeleteError()
  },
}))

import { MigrationModal } from './MigrationModal'

const files = [
  { id: 'a', name: 'a.txt', sha256: '1' },
  { id: 'b', name: 'b.txt', sha256: '1', versions: [{ sha256: '2' }] },
]
let host: HTMLElement
let root: ReturnType<typeof createRoot>

beforeEach(async () => {
  ;(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true
  calls.length = 0
  del.left = false
  vi.stubGlobal('fetch', async () => new Response('hi'))
  host = document.createElement('div')
  root = createRoot(host)
  await act(async () => root.render(createElement(MigrationModal, { unencryptedFiles: files as never, folderId: '', onClose() {}, onComplete() {} })))
})
afterEach(async () => {
  await act(async () => root.unmount())
  vi.unstubAllGlobals()
})

async function migrateAll() {
  const button = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Migrate All')!
  await act(async () => {
    button.click()
    await new Promise((r) => setTimeout(r, 50))
  })
}

describe('MigrationModal', () => {
  it('encrypts each file, then deletes the original through the permanent delete only', async () => {
    await migrateAll()
    expect(calls).toEqual(['encrypt:a.txt', 'delete:a.txt', 'encrypt:b.txt', 'delete:b.txt'])
    expect(host.textContent).toContain('Done: 2 files encrypted')
  })

  it('says when unencrypted data was left in storage', async () => {
    del.left = true
    await migrateAll()
    expect(host.textContent).toContain('The unencrypted data of 2 could not be removed from storage')
  })

  it('says beforehand that earlier versions go', () => {
    expect(host.textContent).toContain('1 of them has earlier versions')
  })
})
