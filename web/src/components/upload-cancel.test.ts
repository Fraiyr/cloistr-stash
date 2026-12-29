// Spec R17: the uploads panel shows a percentage for files over 1 MB and offers
// Cancel until the encrypted bytes start to be sent.
import { describe, it, expect, vi } from 'vitest'
vi.mock('../state/useStash', () => ({ useStash: () => ({}) }))
import { uploadStatusText, CANCELLABLE } from './UploadBar'
import { uploadsSettled } from './uploadPanel'

describe('uploads panel', () => {
  it('shows a percentage for files over 1 MB while it is known', () => {
    expect(uploadStatusText({ status: 'encrypting', size: 5_000_000, progress: 34 }, 'Encrypting')).toBe('Encrypting 34%')
    expect(uploadStatusText({ status: 'encrypting', size: 500, progress: 34 }, 'Encrypting')).toBe('Encrypting')
    expect(uploadStatusText({ status: 'success', size: 5_000_000, progress: 100 }, 'Done')).toBe('Done')
  })
  it('offers Cancel only before sending starts', () => {
    expect([...CANCELLABLE].sort()).toEqual(['encrypting', 'hashing', 'pending'])
    expect(CANCELLABLE.has('uploading')).toBe(false)
  })
  it('counts a cancelled upload as finished, needing no attention', () => {
    expect(uploadsSettled([{ status: 'cancelled' }, { status: 'success' }])).toBe('done')
    expect(uploadsSettled([{ status: 'cancelled' }, { status: 'uploading' }])).toBe('busy')
  })
})

describe('Cancel shows at once (review on !279)', () => {
  const read = (f: string) => require('node:fs').readFileSync(require('node:path').join(__dirname, f), 'utf8') as string
  it('a waiting file is marked cancelled the moment Cancel is pressed', () => {
    const p = read('../state/StashProvider.tsx')
    const i = p.indexOf('const cancelUpload = useCallback(')
    const body = p.slice(i, p.indexOf('\n  const ', i + 1))
    expect(body).toMatch(/it\.status === 'pending' \? \{ \.\.\.it, status: 'cancelled' \}/)
  })
  it('a file already encrypting shows Cancelling… and loses its Cancel button at once', () => {
    const bar = read('UploadBar.tsx')
    expect(bar).toContain("'Cancelling…'")
    expect(bar).toContain('setCancelling((prev) => new Set(prev).add(item.id))')
    expect(bar).toContain('!cancelling.has(item.id)')
  })
})
