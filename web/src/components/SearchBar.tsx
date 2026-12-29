// Encrypted search box. Queries the local encrypted index (search.ts) as you
// type; results render in FileBrowser when searchResults != null.

import { useStash } from '../state/useStash'

export function SearchBar() {
  // The text is the app's search, not a copy kept here, so moving to another
  // section (which drops the search) also empties the box.
  const { runSearch, clearSearch, searchResults, searchQuery } = useStash()

  return (
    <div className="search-bar">
      <input
        type="search"
        className="search-input"
        placeholder="Search files…"
        value={searchQuery}
        aria-label="Search files"
        onChange={(e) => {
          void runSearch(e.target.value)
        }}
      />
      {searchResults !== null && (
        <button
          type="button"
          className="search-clear"
          aria-label="Clear search"
          onClick={() => {
            clearSearch()
          }}
        >
          ✕
        </button>
      )}
    </div>
  )
}
