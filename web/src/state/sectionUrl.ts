import type { StashView } from './types'

/**
 * Page addresses for sections and folders (spec R45): /files, /files/<folder
 * id>, /shared, /starred, /recent, /trash. "/" is My Files. The Go server and
 * the service worker already answer any such path with the app.
 */
const SECTION_PATHS: Record<Exclude<StashView, 'my-files'>, string> = {
  shared: '/shared',
  starred: '/starred',
  recent: '/recent',
  trash: '/trash',
}

export function pathFor(view: StashView, folderId: string | null | undefined): string {
  if (view !== 'my-files') return SECTION_PATHS[view as Exclude<StashView, 'my-files'>] ?? '/files'
  return folderId ? `/files/${encodeURIComponent(folderId)}` : '/files'
}

export function parsePath(pathname: string): { view: StashView; folderId: string | null } {
  const p = pathname.replace(/\/+$/, '') || '/'
  for (const [view, path] of Object.entries(SECTION_PATHS)) {
    if (p === path) return { view: view as StashView, folderId: null }
  }
  const m = /^\/files\/(.+)$/.exec(p)
  if (m) {
    try {
      return { view: 'my-files', folderId: decodeURIComponent(m[1]) }
    } catch {
      return { view: 'my-files', folderId: null }
    }
  }
  return { view: 'my-files', folderId: null }
}
