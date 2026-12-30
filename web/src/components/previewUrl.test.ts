import { expect, it, vi } from 'vitest'
import { previewUrl } from './previewUrl'

const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>h\u00e9</text></svg>'
const bytes = new TextEncoder().encode(svg)

it.each(['image/svg+xml', 'image/svg+xml;charset=utf-8', 'IMAGE/SVG+XML'])('%s is shown from a data: address, unchanged', (type) => {
  const url = previewUrl(bytes, type)
  expect(url).toMatch(/^data:image\/svg\+xml;base64,/)
  const back = Uint8Array.from(atob(url.split(',')[1]), (c) => c.charCodeAt(0))
  expect(new TextDecoder().decode(back)).toBe(svg)
})

it('other types keep a blob: address', () => {
  const make = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x')
  expect(previewUrl(bytes, 'image/png')).toBe('blob:x')
  expect((make.mock.calls[0][0] as Blob).type).toBe('image/png')
})

it('a large picture does not overflow the stack', () => {
  expect(previewUrl(new Uint8Array(3_000_000), 'image/svg+xml').length).toBeGreaterThan(3_900_000)
})
