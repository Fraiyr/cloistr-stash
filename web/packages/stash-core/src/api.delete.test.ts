import { afterEach, expect, it, vi } from 'vitest'
import { API } from './api'

afterEach(() => vi.unstubAllGlobals())

// The server refuses to delete bytes a live record names (spec R51). Only a
// caller that checked the records itself may skip that, and must ask to.
it('deleteFile lets the server check, unless the caller says the record is handled', async () => {
  const fetchMock = vi.fn(async (..._a: unknown[]) => new Response('{}'))
  vi.stubGlobal('fetch', fetchMock)
  const headers = (i: number) => (fetchMock.mock.calls[i][1] as RequestInit).headers as Record<string, string>
  await API.deleteFile('a'.repeat(64), 'Nostr x')
  expect(headers(0)).toEqual({ 'X-Blossom-Auth': 'Nostr x' })
  await API.deleteFile('a'.repeat(64), 'Nostr x', { recordHandled: true })
  expect(headers(1)).toEqual({ 'X-Blossom-Auth': 'Nostr x', 'X-Stash-Record-Handled': '1' })
})
