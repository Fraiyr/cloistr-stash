import { expect, it } from 'vitest'
import { looksLikeText } from './PreviewModal'

const b = (s: string) => new TextEncoder().encode(s)
it('code without a type is text; binary files are not', () => {
  expect(looksLikeText(b('def f():\n\treturn "é"\r\n'))).toBe(true)
  expect(looksLikeText(b('\x1b[31mred\x1b[0m log'))).toBe(true)
  expect(looksLikeText(new Uint8Array([0x47, 0x40, 0, 0x10]))).toBe(false)
  expect(looksLikeText(new Uint8Array([0xff, 0xfe, 0x41, 0]))).toBe(false)
  expect(looksLikeText(new Uint8Array(3 << 20).fill(65))).toBe(false)
})
