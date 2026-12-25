// Two hours of generated cue metadata. No sound, devices, keys or external
// requests. Use the same PLAYWRIGHT_PATH and CHROME_PATH as the call checks.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined })
const home = 'http://127.0.0.1:4173/meet/'
const root = fileURLToPath(new URL('../', import.meta.url))

async function check(locale, width, height) {
  const context = await browser.newContext({ serviceWorkers: 'block', locale, viewport: { width, height } })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await context.route('**/*', route => {
    const url = route.request().url()
    if (url === home + 'app.js') return route.fulfill({ body: '', contentType: 'text/javascript' })
    const file = resolve(root, url.slice(home.length).split('?')[0] || 'index.html')
    if (!url.startsWith(home) || !file.startsWith(resolve(root) + sep)) {
      errors.push('Unexpected request')
      return route.abort()
    }
    return route.fulfill({ path: file })
  })
  await page.goto(home)
  const result = await page.evaluate(async () => {
    const { setupTranscripts } = await import('./transcript-view.js')
    const { initializeLocalization } = await import('./i18n.js')
    const { stamp } = await import('./transcript.js')
    await initializeLocalization()
    const id = name => document.getElementById(name)
    const audio = id('transcript-audio')
    // Observe playback requests without decoding or playing any audio.
    Object.defineProperties(audio, {
      src: { set() {} },
      currentTime: { writable: true, value: 0 },
      paused: { get() { return !this.active } },
      play: { value() { this.active = true; this.dispatchEvent(new Event('play')) } },
      pause: { value() { this.active = false; this.dispatchEvent(new Event('pause')) } },
    })
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text } } })
    const exports = window.exports = {}
    const ui = setupTranscripts({
      showDialogue: () => id('transcript-dialog').showModal(),
      download: async (name, blob) => { exports[name.split('.').at(-1)] = await blob.text() },
      protect() {}, notify() {}, onProgress() {},
    })
    const cues = Array.from({ length: 2400 }, (_, i) => ({
      speaker: 'Person ' + i % 4, start: 3000 * i + 75, end: 3000 * i + 2900, text: 'Reviewed the next release.',
    }))
    const summary = ['Overview', 'Decisions', 'Action items', 'Open questions'].map((heading, i) => {
      const items = Array.from({ length: 32 }, (_, j) => {
        const cue = cues[Math.floor((32 * i + j) * cues.length / 128)]
        return '- Reviewed the next release. [' + stamp(cue.start) + ']'
      })
      return ['## ' + heading, ...items].join('\n')
    }).join('\n\n') + '\n- <img src=x> [99:99:99] [link](https://example.invalid)'
    const take = { date: new Date(), files: { durationMs: 7200000, mix: { blob: new Blob() } },
      notes: { complete: true, cues, summary } }
    const start = performance.now()
    ui.open(take)
    const dialog = id('transcript-dialog')
    const overflow = dialog.scrollWidth - dialog.clientWidth
    return { overflow, layoutMs: Math.round(performance.now() - start) }
  })
  assert.ok(result.overflow <= 1)
  assert.equal(await page.locator('#transcript-cues p').count(), 2400)
  assert.equal(await page.locator('#summary-text [data-cue]').count(), 128)
  assert.equal(await page.locator('#summary-text :is(a, img, script)').count(), 0)
  await page.focus('#transcript-search')
  await page.keyboard.press('Tab')
  assert.equal(await page.evaluate(() => document.activeElement.id), 'transcript-skip')
  await page.keyboard.press('Enter')
  assert.equal(await page.evaluate(() => document.activeElement.id), 'transcript-srt')
  await page.fill('#transcript-search', 'No match')
  assert.ok(await page.isVisible('#transcript-no-match'))
  await page.fill('#transcript-search', 'pErSoN 3')
  assert.equal(await page.locator('#transcript-cues p:not([hidden])').count(), 600)
  await page.fill('#transcript-search', '01:59:57')
  await page.click('#transcript-cues p:not([hidden]) button')
  assert.equal(await page.evaluate(() => document.getElementById('transcript-audio').currentTime), 7197.075)
  await page.click('#transcript-copy')
  assert.equal(await page.evaluate(() => window.copied.trim().split('\n').length), 2400)
  await page.fill('#transcript-search', '')
  assert.equal(await page.locator('#transcript-cues p:not([hidden])').count(), 2400)
  await page.selectOption('#summary-jump', { index: 3 })
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Action items')
  await page.click('#summary-text [data-cue="3600075"]')
  assert.equal(await page.evaluate(() => document.getElementById('transcript-audio').currentTime), 3600.075)
  await page.click('#summary-pause')
  assert.ok(await page.isDisabled('#summary-pause'))
  await page.click('#summary-copy')
  await page.click('#summary-download')
  await page.click('#summary-markdown')
  await page.waitForFunction(() => window.exports.md && window.exports.txt)
  assert.ok(await page.evaluate(() => window.copied === window.exports.txt &&
    window.exports.md.includes('## Action items') && !window.exports.md.includes('https://')))
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.getElementById('summary-text').textContent)
  assert.equal(await page.locator('#summary-jump option').count(), 0)
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ locale, width, ...result }))
  await context.close()
}

try {
  await check('en', 1280, 900)
  await check('de', 320, 640)
  await check('ar', 375, 720)
} finally { await browser.close() }
