'use strict'
// CI smoke check (job smoke-test): the signed-out page must really be on
// screen. The shared template's check passes a blank page here, because it
// falls back to measuring <body>, which always holds a comment and a script.
const { chromium } = require('playwright')

const url = process.env.SMOKE_URL || 'http://appundertest:8080'
const timeout = Number(process.env.SMOKE_TIMEOUT || 30000)

async function main() {
  const browser = await chromium.launch({
    args: ['--no-sandbox', `--unsafely-treat-insecure-origin-as-secure=${url}`],
  })
  try {
    const page = await browser.newPage()
    await page.goto(url, { timeout })
    await page.locator('#root').getByText('Cloistr Stash').first().waitFor({ state: 'visible', timeout })
    console.log('[signed-out-page] visible: Cloistr Stash')
    // The landing page's own Sign In (the shared Cloistr sign-in, card #612).
    await page.locator('#root #sign-in').waitFor({ state: 'visible', timeout })
    console.log('[signed-out-page] visible: Sign In')
    // @cloistr/ui's banner for a page missing part of its /config.js.
    const banner = page.locator('#cloistr-config-error')
    if (await banner.count()) throw new Error(await banner.innerText())
    console.log('[signed-out-page] PASS')
  } finally {
    await browser.close()
  }
}

main().catch((err) => {
  console.error(`[signed-out-page] FAIL: ${err.message}`)
  process.exit(1)
})
