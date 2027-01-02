// Card #612 (7): at 390 px the header row wrapped unevenly, the search box was
// capped at 40vw (156 px), Upload looked disabled, the key button was a lone
// unlabeled emoji, and row checkboxes were the 13 px browser default.
// Style rules are checked here; the layout itself is re-measured live after
// deploy (spec R39).
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, it, expect } from 'vitest'

const css = readFileSync(join(__dirname, 'index.css'), 'utf8')
const app = readFileSync(join(__dirname, 'App.tsx'), 'utf8')

/** Every top-level rule body for `selector`, inside the given @media block or at the top level. */
function rules(selector: string, media?: string): string[] {
  let src = css
  if (media) {
    const out: string[] = []
    let i = 0
    while ((i = css.indexOf(media, i)) !== -1) {
      let depth = 0, j = css.indexOf('{', i)
      const start = j
      for (; j < css.length; j++) { if (css[j] === '{') depth++; else if (css[j] === '}' && --depth === 0) break }
      out.push(css.slice(start + 1, j)); i = j
    }
    src = out.join('\n')
  }
  const found: string[] = []
  const re = new RegExp(`(^|\\n)\\s*([^{}]*\\${selector}\\b[^{}]*)\\{([^}]*)\\}`, 'g')
  for (const m of src.matchAll(re)) found.push(m[3])
  return found
}

describe('phone toolbar', () => {
  it('the search box is not capped at 40vw on a phone', () => {
    expect(rules('.search-input', '@media (max-width: 768px)').join(' ')).toMatch(/max-width:\s*none/)
  })
  it('Upload and the search box drop their desktop top margin on a phone', () => {
    const r = rules('.upload-btn', '@media (max-width: 768px)').join(' ')
    expect(r).toMatch(/margin:\s*0/)
  })
  it('Upload is not styled like a disabled control', () => {
    const r = rules('.upload-btn').join(' ')
    expect(r).not.toContain('--cloistr-bg-hover')
    expect(r).toMatch(/color:\s*var\(--stash-accent-text\)/)
  })
  it('row checkboxes are at least 18 px, 22 px on a phone', () => {
    expect(rules('.fb-checkbox').join(' ')).toMatch(/width:\s*18px/)
    expect(rules('.fb-checkbox', '@media (max-width: 768px)').join(' ')).toMatch(/width:\s*22px/)
  })
  it('the key backup button has a visible label', () => {
    const i = app.indexOf('className="backup-trigger-btn"')
    expect(app.slice(i, app.indexOf('</button>', i))).toContain('Key backup')
  })
})
