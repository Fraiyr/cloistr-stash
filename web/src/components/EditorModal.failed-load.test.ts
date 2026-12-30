// The app's half of collaboration.failed-load.test.ts (source checks, like the
// other component tests here).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const APP = readFileSync(join(__dirname, '../App.tsx'), 'utf8')
const EDITOR = readFileSync(join(__dirname, 'EditorModal.tsx'), 'utf8')

describe('a file whose contents cannot be loaded is never opened as empty', () => {
  it('App does not turn a failed download into "no content"', () => {
    const body = APP.slice(APP.indexOf('downloadFileData:'), APP.indexOf('createVersion:'))
    expect(body).toContain('readFileBytes(f, { encrypted: true })')
    expect(body).not.toContain('Download failed')
    expect(body).not.toContain('catch')
  })
  it('typing and saving need a loaded session', () => {
    expect(EDITOR).toContain('const locked = !session ||')
    expect(EDITOR.match(/disabled=\{locked\}/g)?.length).toBeGreaterThanOrEqual(3)
  })
  it('a file in an unsafe encoding says so and offers Download', () => {
    expect(EDITOR).toContain('err instanceof UnsafeEncodingError')
    expect(EDITOR).toMatch(/unsafe && file && \(/)
    expect(EDITOR).toContain('downloadFile(file)')
  })
})
