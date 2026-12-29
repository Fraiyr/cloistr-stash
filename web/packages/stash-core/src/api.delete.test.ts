import { afterEach, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { API } from './api'

afterEach(() => vi.unstubAllGlobals())

// The server refuses to delete bytes a live record names (spec R51). A revoke
// removes the old bytes before the old record on purpose, so stash-core says
// it handles the record.
it('deleteFile tells the server that stash-core handles the record', async () => {
  const fetchMock = vi.fn(async (..._a: unknown[]) => new Response('{}'))
  vi.stubGlobal('fetch', fetchMock)
  await API.deleteFile('a'.repeat(64), 'Nostr x')
  expect((fetchMock.mock.calls[0][1] as RequestInit).headers).toMatchObject({ 'X-Stash-Record-Handled': '1', 'X-Blossom-Auth': 'Nostr x' })
})

// It deleted the old bytes and left the old record listing them.
it('encrypting an old file withdraws its old record, not only its bytes', () => {
  const src = readFileSync(join(__dirname, '../../../src/components/MigrationModal.tsx'), 'utf8')
  expect(src).toContain('await permanentDeleteFile(file)')
  expect(src).not.toContain('API.deleteFile')
})
