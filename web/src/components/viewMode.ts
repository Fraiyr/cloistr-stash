/** List or grid, remembered in this browser next to the sort preferences (spec R11). */
export type ViewMode = 'list' | 'grid'

export const VIEW_MODE_KEY = 'stash:viewMode'

export function readViewMode(): ViewMode {
  try {
    return localStorage.getItem(VIEW_MODE_KEY) === 'grid' ? 'grid' : 'list'
  } catch {
    return 'list'
  }
}

export function saveViewMode(mode: ViewMode): void {
  try {
    localStorage.setItem(VIEW_MODE_KEY, mode)
  } catch {
    // Storage full or blocked: the choice simply is not remembered.
  }
}
