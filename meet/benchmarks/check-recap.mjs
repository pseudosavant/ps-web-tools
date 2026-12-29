// Long transcripts of generated cue metadata. No sound, devices, keys or external
// requests. Use the same PLAYWRIGHT_PATH and CHROME_PATH as the call checks.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const playwright = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const engine = process.env.RECORDING_BROWSER || 'chromium'
assert.ok(['chromium', 'firefox', 'webkit'].includes(engine))
const browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.CHROME_PATH || undefined, args: ['--disable-gpu'] } : {})
const home = 'http://127.0.0.1:4173/meet/'
const root = fileURLToPath(new URL('../', import.meta.url))

async function check(locale, width, height, count = 2400) {
  const context = await browser.newContext({ serviceWorkers: 'block', locale, viewport: { width, height } })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await context.route('**/*', route => {
    const url = route.request().url()
    // WebKit routes local images for native media controls through
    // Playwright too. These Blob URLs cannot contact a network host.
    if (url.startsWith('blob:') && route.request().resourceType() === 'image') return route.continue()
    if (url === home + 'app.js') return route.fulfill({ body: '', contentType: 'text/javascript' })
    const file = resolve(root, url.slice(home.length).split('?')[0] || 'index.html')
    if (!url.startsWith(home) || !file.startsWith(resolve(root) + sep)) {
      const { protocol, pathname } = new URL(url)
      errors.push('Unexpected request ' + protocol + ' ' + route.request().resourceType() +
        (protocol === 'http:' ? ' ' + pathname : ''))
      return route.abort()
    }
    return route.fulfill({ path: file })
  })
  await page.goto(home)
  const result = await page.evaluate(async count => {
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
    const microphones = Array.from({ length: 4 }, (_, i) => ({
      label: 'Person ' + i, offsetMs: i * 925, blob: new Blob(),
    }))
    const cues = Array.from({ length: count }, (_, i) => ({
      speaker: microphones[i % 4].label, start: 3000 * i + 75, end: 3000 * i + 3650,
      text: i ? 'Reviewed the next release.' : 'Person 1 asked for feedback.',
    }))
    const summary = ['Overview', 'Decisions', 'Action items', 'Open questions'].map((heading, i) => {
      const items = Array.from({ length: 32 }, (_, j) => {
        const cue = cues[Math.floor((32 * i + j) * cues.length / 128)]
        return '- Reviewed the next release. [' + stamp(cue.start) + ']'
      })
      return ['## ' + heading, ...items].join('\n')
    }).join('\n\n') + '\n- <img src=x> [99:99:99] [link](https://example.invalid)'
    const take = { date: new Date(), files: { durationMs: count * 3000 + 1000, mix: { blob: new Blob() }, microphones },
      notes: { complete: true, cues, summary } }
    const start = performance.now()
    ui.open(take)
    id('transcript-review').click()
    const dialog = id('transcript-dialog')
    const overflow = dialog.scrollWidth - dialog.clientWidth
    const layoutMs = Math.round(performance.now() - start)
    const search = id('transcript-search')
    const samples = ['pErSoN 3', 'No match', '', '01:59:57', '', 'rELeaSe'].map(query => {
      const before = performance.now()
      search.value = query
      search.dispatchEvent(new Event('input'))
      // Include synchronous layout. The test does not measure frame presentation.
      void dialog.scrollHeight
      return performance.now() - before
    })
    search.value = ''
    search.dispatchEvent(new Event('input'))
    const firstSearchMs = Math.round(samples[0])
    samples.sort((a, b) => a - b)
    const medianSearchMs = Math.round((samples[2] + samples[3]) / 2)
    return { overflow, layoutMs, firstSearchMs, medianSearchMs, lines: cues.length }
  }, count)
  assert.ok(result.overflow <= 1)
  const visible = page.locator('#transcript-cues p')
  const active = page.locator('#transcript-cues [aria-current="time"]')
  const focus = () => page.evaluate(() => Number(document.activeElement.dataset.cue))
  const position = () => page.evaluate(() => document.getElementById('transcript-audio').currentTime)
  const pageSize = await visible.count()
  assert.ok(pageSize > 1 && pageSize <= 100)
  assert.equal(await page.locator('#transcript-page option').count(), Math.ceil(count / pageSize))
  assert.equal(await page.locator('#summary-text [data-cue]').count(), 128)
  assert.equal(await page.locator('#summary-text :is(a, img, script)').count(), 0)
  await page.focus('#transcript-search')
  await page.keyboard.press('Tab')
  assert.equal(await page.evaluate(() => document.activeElement.id), 'transcript-skip')
  await page.keyboard.press('Enter')
  assert.ok(await page.evaluate(() => document.activeElement.matches('#transcript-done button')))
  await page.focus('#transcript-search')
  await page.keyboard.press('ArrowDown')
  assert.equal(await focus(), 75)
  await page.keyboard.press('End')
  assert.equal(await focus(), 3000 * (count - 1) + 75)
  await page.keyboard.press('Home')
  await page.keyboard.press('PageDown')
  assert.equal(await focus(), 3000 * pageSize + 75)
  await page.keyboard.press('ArrowUp')
  assert.equal(await focus(), 3000 * (pageSize - 1) + 75)
  await page.click('#transcript-next')
  await page.click('#transcript-prev')
  assert.equal(await page.inputValue('#transcript-page'), '0')

  // Hear both overlapping speakers, isolate the late-starting microphone,
  // then return to the same moment in the mix.
  await visible.nth(1).locator('button').click()
  assert.equal(await position(), 3.075)
  assert.equal(await active.count(), 2)
  await page.check('#mic-only')
  await visible.nth(1).locator('button').click()
  assert.equal(await position(), 2.15)
  assert.equal(await page.locator('#transcript-listen bdi').textContent(), '00:00:03')
  assert.equal(await active.count(), 1)
  assert.equal(await active.getAttribute('data-cue'), '3075')
  await page.uncheck('#mic-only')
  assert.equal(await position(), 3.075)
  assert.equal(await active.count(), 2)
  await page.check('#mic-only')
  await visible.nth(2).locator('button').click()
  await page.evaluate(() => document.getElementById('transcript-audio').pause())
  await page.uncheck('#mic-only')
  assert.equal(await position(), 6.075)
  assert.ok(await page.evaluate(() => document.getElementById('transcript-audio').paused))
  await page.evaluate(() => document.getElementById('transcript-audio').play())
  // Listening on a different page never moves the reader's place or focus.
  assert.ok(await page.evaluate(() => {
    const audio = document.getElementById('transcript-audio')
    const list = document.getElementById('transcript-cues')
    list.scrollTop = 150
    const before = list.scrollTop
    const focus = document.activeElement
    audio.currentTime = 302
    audio.dispatchEvent(new Event('timeupdate'))
    return before > 0 && list.scrollTop === before && focus === document.activeElement
  }))
  assert.equal(await page.inputValue('#transcript-page'), '0')
  assert.equal(await active.count(), 0)
  await page.click('#transcript-current')
  assert.equal(await focus(), 300075)
  assert.equal(await active.count(), 1)
  await page.keyboard.press('Enter')
  assert.equal(await position(), 300.075)
  await page.keyboard.press('Tab')
  assert.ok(await page.evaluate(() => document.activeElement.matches('#transcript-done button')))

  await page.fill('#transcript-search', 'No match')
  assert.ok(await page.isVisible('#transcript-no-match'))
  await page.fill('#transcript-search', 'pErSoN 1')
  assert.equal(await visible.first().locator('bdi').textContent(), 'Person 0')
  await page.selectOption('#transcript-speaker', 'Person 1')
  assert.equal(await visible.first().locator('bdi').textContent(), 'Person 1')
  await page.fill('#transcript-search', 'feedback')
  assert.ok(await page.isVisible('#transcript-no-match'))
  await page.selectOption('#transcript-speaker', '')
  assert.equal(await visible.count(), 1)
  await page.fill('#transcript-search', '01:59:57')
  await page.click('#transcript-cues button')
  assert.equal(await position(), 7197.075)
  await page.click('#transcript-copy')
  assert.equal(await page.evaluate(() => window.copied.trim().split('\n').length), count)
  await page.click('#transcript-srt')
  await page.waitForFunction(() => window.exports.srt)
  assert.equal(await page.evaluate(() => window.exports.srt.match(/ --> /g).length), count)
  await page.fill('#transcript-search', '')
  assert.equal(await visible.count(), pageSize)
  await page.selectOption('#summary-jump', { index: 3 })
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Action items')
  const cited = count * 1500 + 75
  await page.click('#summary-text [data-cue="' + cited + '"]')
  assert.equal(await position(), cited / 1000)
  assert.equal(await page.locator('#summary-text [aria-current="time"]').getAttribute('data-cue'), String(cited))
  await page.click('#summary-pause')
  assert.ok(await page.isDisabled('#summary-pause'))
  await page.click('#summary-copy')
  await page.click('#summary-download')
  await page.waitForFunction(() => window.exports.txt === window.copied)
  assert.ok(await page.evaluate(() => window.exports.txt.includes('Action items')))
  assert.equal(await page.locator('#summary-markdown, #transcript-text, #transcript-vtt').count(), 0)
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.getElementById('summary-text').textContent)
  assert.equal(await page.locator('#summary-jump option').count(), 0)
  assert.equal(await page.locator('#transcript-speaker option').count(), 0)
  assert.equal(await visible.count(), 0)
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ locale, width, ...result }))
  await context.close()
}

try {
  await check('en', 1280, 900, 10000)
  await check('de', 320, 640)
  await check('ar', 375, 720)
} finally { await browser.close() }
