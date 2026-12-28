// Isolate serial module discovery on a fresh self-hosted page. Inject a
// fixed delay per resource, without queueing requests behind one another.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { createInvite } from '../invite.js'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const source = resolve(fileURLToPath(new URL('../', import.meta.url)))
const previous = resolve(process.env.MEETING_ROOT || source)
const site = 'https://127.0.0.1:4173/nested/meet/'
const { guestUrl } = await createInvite({}, site)
const trials = Number(process.env.RUNS || 3)
const delays = (process.env.PAGE_MS || '0,75').split(',').map(Number)
const variants = (process.env.PAGE_CASES || 'previous,current').split(',')
const hints = ['recording-library.js', 'transcript-view.js', 'transcript.js']
assert.ok(variants.every(v => ['previous', 'current', 'without'].includes(v)))
assert.ok(trials > 0 && trials <= 20 && delays.every(d => d >= 0 && d <= 1000))
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined })
try {
  for (const lag of delays) for (let i = 0; i < trials; i++) {
    for (const variant of i % 2 ? variants.slice().reverse() : variants) {
      const root = variant === 'previous' ? previous : source
      const page = await browser.newPage({ serviceWorkers: 'block', locale: i % 2 ? 'de' : 'en' })
      const requests = [], errors = []
      await page.routeWebSocket(/.*/, ws => { errors.push('Early relay'); ws.close() })
      await page.addInitScript(() => {
        window.opened = 0
        for (const method of ['getUserMedia', 'getDisplayMedia']) {
          navigator.mediaDevices[method] = () => { window.opened++; throw Error('Unexpected input') }
        }
        window.RTCPeerConnection = class { constructor() { window.opened++; throw Error('Unexpected peer') } }
      })
      await page.route('**/*', async route => {
        const url = route.request().url()
        const name = url.slice(site.length).split(/[?#]/)[0] || 'index.html'
        const path = resolve(root, name)
        if (!url.startsWith(site) || !path.startsWith(root + sep)) {
          errors.push('Outside origin or tool')
          return route.abort()
        }
        requests.push(name)
        if (lag) await delay(lag)
        if (name === 'index.html') {
          let page = await readFile(path, 'utf8')
          if (variant === 'without') {
            for (const file of hints) page = page.replace('<link rel="modulepreload" href="' + file + '">', '')
          }
          return route.fulfill({ contentType: 'text/html', body: page })
        }
        if (name === 'app.js') {
          const code = await readFile(path, 'utf8')
          return route.fulfill({ contentType: 'text/javascript', body: code + '\nwindow.usableAt = performance.now()\n' })
        }
        return route.fulfill({ path })
      })
      page.on('pageerror', error => errors.push(error.name))
      const navigation = page.goto(i % 2 ? guestUrl : site)
      if (lag && variant === 'current') {
        await page.waitForSelector('#entry-loading', { state: 'attached' })
        assert.equal(await page.evaluate(() => !window.usableAt && [...document.querySelectorAll(
          '#open-create, #open-join, #entry-help, #entry-settings')].some(button => button.getClientRects().length)), false)
      }
      await navigation
      await page.waitForFunction(() => window.usableAt > 0)
      const { ready, opened } = await page.evaluate(() => ({ ready: Math.round(window.usableAt), opened: window.opened }))
      assert.equal(opened, 0)
      assert.deepEqual(errors, [])
      assert.equal(await page.isVisible('#entry-loading'), false)
      assert.ok(await page.isVisible(i % 2 ? '#join-button' : '#open-create'))
      const modules = requests.filter(x => x.endsWith('.js'))
      assert.equal(modules.length, new Set(modules).size)
      console.log(JSON.stringify({ variant, lag, i, ready, modules: modules.length }))
      await page.context().close()
    }
  }
  // A transient missing module must not leave buttons that appear usable
  // but ignore clicks. A normal reload of the invite must still recover.
  const page = await browser.newPage({ serviceWorkers: 'block' })
  let missing = true
  await page.route('**/*', route => {
    const url = route.request().url()
    const name = url.slice(site.length).split(/[?#]/)[0] || 'index.html'
    const path = resolve(source, name)
    if (!url.startsWith(site) || !path.startsWith(source + sep)) return route.abort()
    if (missing && name === 'media.js') return route.abort()
    return route.fulfill({ path })
  })
  await page.goto(guestUrl)
  await page.waitForSelector('#entry-loading .hint', { timeout: 15000 })
  assert.equal(await page.isVisible('#open-create'), false)
  assert.equal(await page.isVisible('#entry-settings'), false)
  missing = false
  await page.reload()
  await page.waitForSelector('#join-button')
  assert.equal(await page.isVisible('#entry-loading'), false)
  console.log('Missing module and reload passed')
} finally { await browser.close() }
