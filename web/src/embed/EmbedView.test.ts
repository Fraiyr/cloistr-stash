import { workboxOptions } from '../../vite.config'
import { describe, expect, it } from 'vitest'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { EmbedView, type EmbedState, type EmbedViewProps } from './EmbedView'
import { folderPath } from './EmbedApp'
import type { DriveSnapshot } from '@cloistr/stash-core/drive'

const noop = () => {}
const render = (state: EmbedState, extra: Partial<EmbedViewProps> = {}) =>
  renderToStaticMarkup(
    createElement(EmbedView, {
      state,
      mode: 'browse',
      appUrl: 'https://stash.cloistr.xyz',
      selected: new Set<string>(),
      onOpenFolder: noop,
      onToggleFile: noop,
      onChoose: noop,
      onCancel: noop,
      onRetry: noop,
      onExtension: noop,
      ...extra,
    }),
  )

const list: EmbedState = {
  kind: 'list',
  path: [{ id: 'f1', name: 'Taxes' }],
  folders: [{ id: 'f2', name: '2026' }],
  files: [{ sha256: 'a'.repeat(64), name: 'return.pdf', size: 2048 }],
  unreadable: 0,
}

describe('EmbedView', () => {
  it('a refused embed shows no files and points to Stash', () => {
    const html = render({ kind: 'refused', reason: 'parent-not-allowed' })
    expect(html).toContain('only works inside Cloistr apps it trusts')
    expect(html).toContain('href="https://stash.cloistr.xyz"')
    expect(html).not.toContain('stash-embed__list')
  })

  it('signed out offers sign-in in a new tab, not inside the frame', () => {
    const html = render({ kind: 'signed-out', extension: false })
    expect(html).not.toContain('extension')
    expect(html).toContain('Sign in to Stash')
    expect(html).toContain('target="_blank"')
    expect(html).toContain('rel="noopener noreferrer"')
  })

  it('offers the extension by a click to a person who signs in with one, and says why it failed', () => {
    expect(render({ kind: 'signed-out', extension: true })).toContain('Use my browser extension')
    expect(render({ kind: 'signed-out', extension: true, failed: 'user rejected' })).toContain('did not sign you in: user rejected')
  })

  it('lists folders and files with the path', () => {
    const html = render(list)
    expect(html).toContain('Taxes')
    expect(html).toContain('2026')
    expect(html).toContain('return.pdf')
    expect(html).not.toContain('type="checkbox"')
  })

  it('pick mode offers a checkbox per file and a Choose button, disabled until something is picked', () => {
    const none = render(list, { mode: 'pick' })
    expect(none).toContain('type="checkbox"')
    expect(none).toMatch(/<button[^>]*disabled=""[^>]*>Choose<\/button>/)
    const one = render(list, { mode: 'pick', selected: new Set(['a'.repeat(64)]) })
    expect(one).toContain('Choose 1')
    expect(one).toContain('checked=""')
  })

  it('a file opens in Stash, in a new tab, with its hash where no server sees it', () => {
    const html = render(list)
    expect(html).toContain(`href="https://stash.cloistr.xyz/#file=${'a'.repeat(64)}" target="_blank" rel="noopener noreferrer"`)
  })

  it('the recent view has files only: no path, no folders, no Open Stash', () => {
    const html = render({ kind: 'recent', files: (list as unknown as { files: never[] }).files, unreadable: 1 })
    expect(html).toContain('return.pdf')
    expect(html).toContain('1 item could not be opened here')
    for (const gone of ['My Files', 'Folder path', '📁', 'href="https://stash.cloistr.xyz"']) expect(html).not.toContain(gone)
    expect(render({ kind: 'recent', files: [], unreadable: 0 })).toContain('No files yet.')
  })

  it('every colour is one the shared theme defines, so light and dark both work', () => {
    const css = readFileSync(join(__dirname, 'embed.css'), 'utf8')
    const theme = readFileSync(join(__dirname, '../../node_modules/@cloistr/ui/dist/styles/variables.css'), 'utf8')
    const used = [...css.matchAll(/var\((--[a-z-]+)/g)].map((m) => m[1])
    expect(used.length).toBeGreaterThan(5)
    for (const name of used) expect(theme, name).toContain(`${name}:`)
    expect(css).not.toMatch(/#[0-9a-f]{3,6}\b/i)
  })

  it('says how many items it could not open, never hides them', () => {
    expect(render({ ...list, unreadable: 3 } as EmbedState)).toContain('3 items could not be opened here')
  })

  it('an error says so and offers a retry', () => {
    const html = render({ kind: 'error', message: 'relay down' })
    expect(html).toContain('relay down')
    expect(html).toContain('Try again')
  })
})

describe('folderPath', () => {
  const drive = {
    folders: [
      { id: 'a', name: 'A' },
      { id: 'b', name: 'B', parent_id: 'a' },
      { id: 'x', name: 'X', parent_id: 'y' },
      { id: 'y', name: 'Y', parent_id: 'x' },
    ],
  } as unknown as DriveSnapshot

  it('walks from the root down', () => {
    expect(folderPath(drive, 'b')).toEqual([
      { id: 'a', name: 'A' },
      { id: 'b', name: 'B' },
    ])
    expect(folderPath(drive, '')).toEqual([])
  })

  it('stops on a cycle instead of looping', () => {
    expect(folderPath(drive, 'x').length).toBe(2)
  })
})

describe('embed source guards', () => {
  const dir = __dirname
  const sources = readdirSync(dir)
    .filter((f) => /\.tsx?$/.test(f) && !f.endsWith('.test.ts'))
    .map((f) => [f, readFileSync(join(dir, f), 'utf8')] as const)

  it('never posts to any origin ("*")', () => {
    for (const [f, src] of sources) {
      expect(src, f).not.toMatch(/postMessage\([^)]*['"`]\*['"`]/)
    }
  })

  it('posts only through postToParent', () => {
    for (const [f, src] of sources) {
      const calls = src.match(/\.postMessage\(/g) ?? []
      expect(calls.length, f).toBe(f === 'protocol.ts' ? 1 : 0)
    }
  })

  it('has no inbound message handler', () => {
    for (const [f, src] of sources) {
      expect(src, f).not.toMatch(/addEventListener\(\s*['"]message['"]|onmessage/)
    }
  })

  it('checks the parent before starting sign-in', () => {
    const root = readFileSync(join(dir, 'EmbedRoot.tsx'), 'utf8')
    const body = root.slice(root.indexOf('export default function'))
    expect(body.indexOf('checkParent(')).toBeGreaterThan(-1)
    expect(body.indexOf('if (!check.ok)')).toBeLessThan(body.indexOf('<SharedAuthProvider'))
  })

  const answeredByWorker = (path: string) =>
    workboxOptions.runtimeCaching.some((rule) =>
      (rule.urlPattern as (o: object) => boolean)({ url: new URL(path, 'https://stash.cloistr.xyz'), sameOrigin: true, request: { mode: 'navigate' } }),
    )
  it.each(['/embed', '/embed/', '/embed/files', '/embed/files?parent=x'])(
    'the service worker never answers the navigation %s',
    (path) => {
      expect(answeredByWorker(path)).toBe(false)
    },
  )

  it('the main app is still answered offline', () => {
    expect(answeredByWorker('/embedded-folder')).toBe(true)
  })
})
