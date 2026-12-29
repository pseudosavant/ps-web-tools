// Isolated previews with generated silence. No call, device access or provider.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve, sep } from 'node:path'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const root = resolve(fileURLToPath(new URL('../', import.meta.url)))
const home = 'http://127.0.0.1:4173/meet/'
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--mute-audio'] })
try {
  const page = await browser.newPage({ serviceWorkers: 'block', locale: 'en', hasTouch: true })
  page.setDefaultTimeout(7000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => {
    const url = route.request().url()
    if (url === home) return route.fulfill({ contentType: 'text/html', body: `<!doctype html>
      <meta charset="utf-8"><meta name="viewport" content="width=device-width">
      <link rel="stylesheet" href="styles.css"><link rel="stylesheet" href="recording-player.css">
      <div id="fixture"><audio aria-label="First" controls></audio></div>` })
    const path = resolve(root, url.slice(home.length).split('?')[0])
    if (!url.startsWith(home) || !path.startsWith(root + sep)) return route.abort()
    return route.fulfill({ path })
  })
  await page.goto(home)
  await page.evaluate(async () => {
    const { createPreview } = await import('./recording-player.js')
    const { initializeLocalization, setLanguage } = await import('./i18n.js')
    await initializeLocalization()
    window.chooseLocale = setLanguage
    const bytes = new Uint8Array(44 + 12 * 8000).fill(128, 44)
    const view = new DataView(bytes.buffer)
    bytes.set(new TextEncoder().encode('RIFF    WAVEfmt '))
    bytes.set(new TextEncoder().encode('data'), 36)
    for (const [at, value] of [[4, bytes.length - 8], [16, 16], [20, 65537], [24, 8000], [28, 8000],
      [32, 524289], [40, bytes.length - 44]]) view.setUint32(at, value, true)
    const track = window.track = { blob: new Blob([bytes], { type: 'audio/wav' }), offsetMs: 3000 }
    window.reports = []
    const revoke = URL.revokeObjectURL.bind(URL)
    window.released = []
    URL.revokeObjectURL = url => { window.released.push(url); revoke(url) }
    const report = text => window.reports.push(text)
    const fixture = document.getElementById('fixture')
    const first = window.first = fixture.querySelector('audio')
    const second = window.second = document.createElement('audio')
    second.setAttribute('aria-label', 'Second')
    const a = window.a = createPreview(first, report)
    const b = window.b = createPreview(second, report)
    fixture.append(b.element)
    a.select(track, 15000)
    b.select(track, 15000)
    fixture.style.cssText = 'margin: 20px; padding: 12px; background:var(--surface-raised);width:420px'
  })
  await page.waitForFunction(() => first.readyState >= 1 && second.readyState >= 1)
  const initialUrls = await page.evaluate(() => [first.src, second.src])
  const row = page.getByRole('group', { name: 'First' })
  const play = row.locator('.player-play')
  const seek = row.locator('.player-seek')
  const mute = row.locator('.player-mute')
  const volume = row.locator('.player-volume')
  assert.equal(await page.locator('audio[controls], audio:visible').count(), 0)
  assert.equal(await play.getAttribute('aria-label'), 'Play audio')
  assert.equal(await seek.getAttribute('aria-valuetext'), '0:00 of 0:12')
  await play.press('Enter')
  await page.waitForFunction(() => first.currentTime > 0)
  assert.equal(await play.getAttribute('aria-label'), 'Pause playback')
  await play.press('Space')
  assert.ok(await page.evaluate(() => first.paused))
  await seek.press('Home')
  await page.waitForFunction(() => !first.seeking && first.currentTime === 0)
  await seek.press('ArrowRight')
  await page.waitForFunction(() => !first.seeking)
  assert.equal(await page.evaluate(() => first.currentTime), 1)
  await seek.press('Shift+ArrowRight')
  await page.waitForFunction(() => !first.seeking)
  assert.equal(await page.evaluate(() => first.currentTime), 11)
  const rect = await seek.boundingBox()
  await seek.tap({ position: { x: rect.width / 2, y: rect.height / 2 } })
  assert.ok(await page.evaluate(() => Math.abs(first.currentTime - 6) < .5))
  await mute.click()
  await page.waitForFunction(() => first.muted)
  await row.getByRole('button', { name: 'Unmute playback' }).press('Space')
  await volume.press('ArrowLeft')
  assert.equal(await page.evaluate(() => first.volume), .99)
  await volume.press('Home')
  await row.getByRole('button', { name: 'Unmute playback' }).click()
  assert.equal(await page.evaluate(() => first.volume), .99)
  await page.evaluate(() => a.playAt(4500))
  assert.ok(await page.evaluate(() => !first.paused && first.currentTime >= 4.5))
  await page.getByRole('group', { name: 'Second' }).locator('.player-play').click()
  await page.waitForFunction(() => first.paused && !second.paused)
  await page.evaluate(() => {
    b.pause()
    Object.defineProperty(first, 'duration', { configurable: true, value: Infinity })
    a.select(track, 3903000)
  })
  assert.equal(await seek.getAttribute('max'), '3900')
  const widths = [195, 237, 265, 280, 320, 375, 390, 440, 520]
  for (const locale of ['en', 'ar']) {
    await page.evaluate(async locale => { await chooseLocale(locale); a.select(track, 3903000) }, locale)
    for (const width of widths) {
      await page.locator('#fixture').evaluate((el, width) => { el.style.width = width + 24 + 'px' }, width)
      const fits = await row.evaluate(el => el.scrollWidth <= el.clientWidth + 1 &&
        el.querySelector('.player-seek').clientWidth >= 44 && el.clientHeight <= 48)
      assert.ok(fits, locale + ' at ' + width)
    }
  }
  await page.evaluate(async () => {
    await chooseLocale('en')
    delete first.duration
    a.select({ blob: new Blob(['bad audio'], { type: 'audio/wav' }) })
  })
  await page.waitForFunction(() => reports.length)
  assert.ok(await play.isDisabled())
  await page.evaluate(() => a.select(track, 15000))
  await page.waitForFunction(() => first.readyState >= 1)
  assert.ok(await play.isEnabled())
  await page.evaluate(async () => { await a.playAt(5000); a.clear(); b.clear() })
  assert.equal(await page.locator('audio[src]').count(), 0)
  const released = await page.evaluate(() => window.released)
  assert.equal(new Set(released).size, 4)
  assert.ok(initialUrls.every(url => released.includes(url)))
  assert.ok(await page.evaluate(() => first.paused && second.paused))
  assert.deepEqual(errors, [])
  console.log({ version: browser.version(), layoutChecks: widths.length * 2, playback: true, errorRecovery: true })
} finally { await browser.close() }
