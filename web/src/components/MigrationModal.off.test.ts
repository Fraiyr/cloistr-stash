// "Encrypt old files" is off (cloistr-audit 2026-12-30: it trusts whatever the
// download answers, an empty body included, and then deletes the original). It
// comes back only once it checks the bytes and the new record first.
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

it('nothing in the app can open the Encrypt old files window', () => {
  const src = join(__dirname, '..')
  const users = (readdirSync(src, { recursive: true }) as string[])
    .filter((f) => /\.tsx?$/.test(f) && !/\.test\./.test(f) && !f.endsWith('MigrationModal.tsx'))
    .filter((f) => /MigrationModal['"]|<MigrationModal/.test(readFileSync(join(src, f), 'utf8')))
  expect(users).toEqual([])
})
