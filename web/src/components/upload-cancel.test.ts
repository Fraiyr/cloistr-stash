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
