// An upload that is tried again after its signature ran out signs again, and
// never as somebody else: the account may have been switched while it waited.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ account: 'A', signed: [] as string[], during: () => {} }))
vi.mock('./authBridge', () => ({
  authPort: {
    createUploadAuth: async (hash: string, size: number) => {
      h.signed.push(`${h.account}:${hash}:${size}`)
      h.during()
      return 'Nostr x'
    },
  },
}))
vi.mock('./keys', () => ({
  Keys: {
    assertAccount: (f?: { pubkey: string }) => {
      if (f && f.pubkey !== h.account) throw new Error('account changed')
    },
  },
}))
import { uploadSigner } from './uploadAuth'

beforeEach(() => Object.assign(h, { account: 'A', signed: [], during: () => {} }))

describe('uploadSigner', () => {
  const sign = () => uploadSigner('hash', 3, { pubkey: 'A', epoch: 1 })()
  it('signs for these bytes', async () => {
    expect(await sign()).toBe('Nostr x')
    expect(h.signed).toEqual(['A:hash:3'])
  })
  it('does not ask the next account to sign', async () => {
    h.account = 'B'
    await expect(sign()).rejects.toThrow('account changed')
    expect(h.signed).toEqual([])
  })
  it('does not use a signature made during a switch', async () => {
    h.during = () => { h.account = 'B' }
    await expect(sign()).rejects.toThrow('account changed')
  })
  it('every upload can be signed again', () => {
    for (const f of ['upload', 'sharing', 'versioning', 'publish']) {
      const src = readFileSync(join(__dirname, `${f}.ts`), 'utf8')
      expect(src).not.toContain('createUploadAuth(')
      const sends = src.match(/API\.uploadFile\(/g)!.length
      expect(src.match(/renewAuth/g)).toHaveLength(sends)
    }
  })
})
