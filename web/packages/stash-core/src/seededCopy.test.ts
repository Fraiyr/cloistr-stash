import { beforeAll, describe, expect, it } from 'vitest'
import { Crypto } from './crypto'
import { newSeed, seededCopy } from './seededCopy'

const SEED = '07'.repeat(32)
const D = 'd'.repeat(32)
const bytes = (s: string) => new TextEncoder().encode(s)
const hex = (b: Uint8Array) => Crypto.bytesToHex(b)
beforeAll(() => Crypto.init())

describe('the copy two devices make', () => {
  it('is the same for the same job, file and contents', async () => {
    const [a, b] = [await seededCopy(SEED, D, bytes('x')), await seededCopy(SEED, D, bytes('x'))]
    expect(a).toEqual(b)
    expect([a.id.length, a.d.length, a.key.length, a.nonce.length]).toEqual([32, 32, 32, 24])
    // Fixed: another version of the app must make the same, or VERSION has to change.
    expect([a.id, a.d, hex(a.key), hex(a.nonce)]).toMatchInlineSnapshot(`
      [
        "8953ebc5c0fca7dee1d842766efd068b",
        "f120ed6614f7198f0f5f57d8f54bf0c6",
        "840af8419ff6c7de1e8542e347abd5b2f2304224bfe621d0e14fbcdff9897d81",
        "9e86733d2a8ac6c09293166e6238354e7bd1367d8547c79a",
      ]
    `)
  })
  it('shares nothing with another job, file or contents, nor one part with another', async () => {
    const all = [
      await seededCopy(SEED, D, bytes('x')),
      await seededCopy(newSeed(), D, bytes('x')),
      await seededCopy(SEED, 'e'.repeat(32), bytes('x')),
      await seededCopy(SEED, D, bytes('y')),
    ].flatMap((c) => [c.id, c.d, hex(c.key).slice(0, 32), hex(c.nonce).slice(0, 32)])
    expect(new Set(all).size).toBe(16)
  })
  it('a seed that is cut short is refused, and not named', async () => {
    const err = await seededCopy('07'.repeat(16), D, bytes('x')).catch((e: Error) => e.message)
    expect(err).toMatch(/record is damaged/)
    expect(err).not.toContain('0707')
  })
  it.each([['small', 10], ['in chunks', 11 * 1024 * 1024]])('a file, %s: the same bytes, and they open', async (_, size) => {
    const data = new Uint8Array(size).fill(3)
    const c = await seededCopy(SEED, D, data)
    const [a, b] = [await Crypto.encryptFile(data, c.key, null, c.nonce), await Crypto.encryptFile(data, c.key, null, c.nonce)]
    expect(await Crypto.hash(a)).toBe(await Crypto.hash(b))
    expect(await Crypto.hash(await Crypto.decryptFile(a, c.key))).toBe(await Crypto.hash(data))
    // Without one it stays random.
    expect(await Crypto.hash(await Crypto.encryptFile(data, c.key))).not.toBe(await Crypto.hash(a))
  })
})
