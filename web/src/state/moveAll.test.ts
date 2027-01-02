// cloistr-pr, 2027-01-02: with "Move and re-encrypt", one file that failed to
// move left those already moved open to the people of the shared folder, unsaid.
import { beforeEach, expect, it, vi } from 'vitest'
import { moveAll, type MoveSteps } from './moveAll'
import { namesText } from '../components/peopleText'
import type { StashFile } from './types'

const files = ['a', 'b', 'c'].map((id) => ({ id, d: id, name: id }) as unknown as StashFile)
const ids = (l: StashFile[]) => l.map((f) => f.id)
const away = new Error('relay away')
let sent: string[]
const steps = (over: Partial<MoveSteps> = {}): MoveSteps => ({
  move: async (f) => {
    if (f.id === 'c') throw away
  },
  arrived: async () => false,
  leaves: () => true,
  reencrypt: async (f) => void sent.push(f.id as string),
  goOn: () => true,
  ...over,
})
beforeEach(() => {
  sent = []
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

it('one that fails to move: those already moved are re-encrypted all the same', async () => {
  expect(await moveAll(files, steps())).toEqual({ moved: 2, error: away, open: [] })
  expect(sent).toEqual(['a', 'b'])
})

it('the move went through and only the answer was lost, or nobody knows: re-encrypted too', async () => {
  expect(await moveAll(files, steps({ arrived: async () => true }))).toMatchObject({ moved: 3, error: away })
  expect(await moveAll(files, steps({ arrived: () => Promise.reject(away) }))).toMatchObject({ moved: 2, error: away })
  expect(sent).toEqual(['a', 'b', 'c', 'a', 'b', 'c'])
})

it('what could not be re-encrypted is named, and the others go on', async () => {
  const out = await moveAll(files, steps({ move: async () => {}, reencrypt: async (f) => (f.id === 'a' ? Promise.reject(away) : void sent.push(f.id as string)) }))
  expect(ids(out.open)).toEqual(['a'])
  expect(out.error).toBeUndefined()
  expect(sent).toEqual(['b', 'c'])
})

it('"Only move", files of no shared folder, and another account signed in: nothing is re-encrypted', async () => {
  expect(await moveAll(files, steps({ reencrypt: null }))).toMatchObject({ moved: 2, open: [] })
  await moveAll(files, steps({ leaves: () => false }))
  await moveAll(files, steps({ goOn: () => false }))
  expect(sent).toEqual([])
})

it('another account signs in halfway: the moving ends there, and not as an error', async () => {
  const tried: string[] = []
  const out = await moveAll(files, steps({ move: async (f) => void tried.push(f.id as string), goOn: () => tried.length < 1 }))
  expect(tried).toEqual(['a'])
  expect(out).toEqual({ moved: 1, open: [] })
})

it('every folder is named', () => {
  expect([[], ['A'], ['A', 'B'], ['A', 'B', 'C']].map((n) => namesText(n))).toEqual(['', '“A”', '“A” and “B”', '“A”, “B” and “C”'])
})
