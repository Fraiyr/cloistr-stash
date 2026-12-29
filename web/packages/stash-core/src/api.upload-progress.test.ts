// @vitest-environment jsdom
// Spec R17, second half: the percentage stopped at encryption because fetch
// reports no upload progress. With onProgress, a browser upload goes through
// XMLHttpRequest and reports the bytes sent.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { API } from './api'

afterEach(() => vi.unstubAllGlobals())

class FakeXHR {
  static last: FakeXHR
  upload: { onprogress: ((e: { lengthComputable: boolean; loaded: number; total: number }) => void) | null } = { onprogress: null }
  onload: (() => void) | null = null
  onerror: (() => void) | null = null
  status = 0
  responseText = ''
  headers: Record<string, string> = {}
  url = ''
  body: FormData | null = null
  constructor() { FakeXHR.last = this }
  open(_m: string, url: string) { this.url = url }
  setRequestHeader(k: string, v: string) { this.headers[k] = v }
  send(body: FormData) { this.body = body }
}

describe('API.uploadFile with progress', () => {
  it('reports the fraction sent and resolves with the server answer', async () => {
    vi.stubGlobal('XMLHttpRequest', FakeXHR)
    const seen: number[] = []
    const done = API.uploadFile(new Blob(['abc']), 'Nostr x', 'e2e', { onProgress: (f) => seen.push(f) })
    const xhr = FakeXHR.last
    xhr.upload.onprogress!({ lengthComputable: true, loaded: 25, total: 100 })
    xhr.upload.onprogress!({ lengthComputable: true, loaded: 100, total: 100 })
    xhr.status = 200; xhr.responseText = '{"sha256":"h"}'; xhr.onload!()
    expect(await done).toEqual({ sha256: 'h' })
    expect(seen).toEqual([0.25, 1])
    expect(xhr.headers['X-Blossom-Auth']).toBe('Nostr x')
    expect((xhr.body!.get('file') as File).name).toBe('blob')
  })

  it('rejects with the server text on a failure', async () => {
    vi.stubGlobal('XMLHttpRequest', FakeXHR)
    const done = API.uploadFile(new Blob(['abc']), null, 'e2e', { onProgress: () => {} })
    const xhr = FakeXHR.last
    xhr.status = 413; xhr.responseText = 'quota exceeded'; xhr.onload!()
    await expect(done).rejects.toThrow('quota exceeded')
  })

  it('without onProgress it still uses fetch', async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ sha256: 'f' }) }))
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('XMLHttpRequest', FakeXHR)
    expect(await API.uploadFile(new Blob(['abc']), null)).toEqual({ sha256: 'f' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})
