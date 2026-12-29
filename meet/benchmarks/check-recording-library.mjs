// Exercise the real recording library against generated tracks and temporary
// browser storage. No device access, providers or meeting connection.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve, sep } from 'node:path'
import { readFile } from 'node:fs/promises'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const root = resolve(fileURLToPath(new URL('../', import.meta.url)))
const home = 'http://127.0.0.1:4173/meet/'
const sample = execFileSync('ffmpeg', [
  '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=580:sample_rate=48000:duration=3',
  '-ac', '1', '-c:a', 'libopus', '-b:a', '32k', '-f', 'webm', 'pipe:1',
])
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined })
try {
  const page = await browser.newPage({ serviceWorkers: 'block', locale: 'en', viewport: { width: 320, height: 700 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => {
    const url = route.request().url()
    if (url === home + 'app.js') return route.fulfill({ contentType: 'text/javascript', body: '' })
    const path = resolve(root, url.slice(home.length).split('?')[0] || 'index.html')
    if (!url.startsWith(home) || !path.startsWith(root + sep)) return route.abort()
    return route.fulfill({ path })
  })
  async function start() {
    await page.goto(home)
    await page.evaluate(async bytes => {
      const { initializeLocalization, setLanguage } = await import('./i18n.js')
      const { setupRecordingLibrary } = await import('./recording-library.js')
      const { recordingFiles } = await import('./recording-files.js')
      const { startRecovery } = await import('./recording-recovery.js')
      await initializeLocalization()
      window.setLanguage = setLanguage
      const id = name => document.getElementById(name)
      const library = window.library = setupRecordingLibrary({
        showDialogue(name) { id(name).showModal() },
        isOwner() { return false }, notify() {},
      })
      const blob = new Blob([Uint8Array.from(atob(bytes), c => c.charCodeAt(0))], { type: 'audio/webm' })
      const rows = ['', 'Renée'.repeat(8), 'سمير'.repeat(10), '木'.repeat(40)].map(label => ({ label, offsetMs: 0, blob }))
      const files = recordingFiles(rows, 3000)
      window.save = async mode => {
        let recoveryId
        if (mode !== 'tab') {
          const writer = startRecovery()
          rows.forEach(({ label }, i) => writer.append(i, label, 0, blob.type, 3000, blob))
          recoveryId = await writer.finish(3000, mode === 'partial')
          if (!recoveryId) throw Error('Missing checkpoint')
        }
        library.finished(Promise.resolve({ files, recoveryId }))
      }
      window.post = visible => {
        id('entry').dataset.step = visible ? 'post' : 'home'
        id('entry-actions').hidden = visible
        id('post-call').hidden = !visible
      }
    }, sample.toString('base64'))
  }
  await start()
  await page.evaluate(() => { window.post(true); return window.save('tab') })
  await page.waitForSelector('#record-unsaved')
  assert.equal(await page.locator('#recordings-list [data-storage=tab]').count(), 1)
  assert.ok(await page.isHidden('#recordings-list [data-storage=tab]'))
  assert.ok(await page.isHidden('#record-retention'))
  const [mix] = await Promise.all([page.waitForEvent('download'), page.click('[data-record=mix]')])
  assert.equal(await mix.failure(), null)
  assert.match(await page.innerText('#recordings-list [data-storage=tab]'), /ZIP/)
  await page.evaluate(() => window.save('local'))
  await page.waitForSelector('#recordings-list [data-storage=local]')
  await page.evaluate(() => window.save('partial'))
  await page.waitForSelector('#recordings-list [data-storage=partial]')
  await page.keyboard.press('Escape')
  const entry = page.locator('#post-call #entry-recordings')
  assert.match(await entry.innerText(), /Recordings \(3\)/)
  assert.match(await entry.innerText(), /Latest · 0:03 · Mic tracks \(3\)/)
  assert.match(await entry.innerText(), /may be incomplete/)
  const locales = ['en', 'de', 'es', 'fr', 'ar', 'pt-BR', 'hi', 'ja', 'zh-Hans']
  let checks = 0
  for (const width of [320, 375, 768, 1280]) {
    await page.setViewportSize({ width, height: 740 })
    for (const locale of locales) {
      assert.equal(await page.evaluate(tag => window.setLanguage(tag), locale), locale)
      const fits = scope => page.evaluate(scope => {
        const root = document.querySelector(scope)
        return [root, ...root.querySelectorAll('section, button, select, audio, small, h3, p')].every(el =>
          !el.clientWidth || (el.clientWidth + 1 >= el.scrollWidth && el.getBoundingClientRect().right <= innerWidth + 1))
      }, scope)
      assert.ok(await fits('#post-call'), 'Post-call ' + locale + ' at ' + width)
      await entry.focus()
      await page.keyboard.press('Enter')
      await page.waitForSelector('#recordings-list audio')
      assert.ok(await fits('#recordings-dialog'), 'Dialog ' + locale + ' at ' + width)
      assert.equal(await page.locator('#recordings-list section').count(), 3)
      assert.equal(await page.locator('#recordings-list option').count(), 12)
      await page.keyboard.press('Escape')
      checks++
    }
  }
  await page.evaluate(() => window.setLanguage('en'))
  await page.evaluate(() => window.post(false))
  await page.waitForSelector('.topbar-options > #entry-recordings')
  await start()
  await page.waitForSelector('#entry-recording-count:not(:empty)')
  assert.match(await page.innerText('#entry-recordings'), /Recordings \(2\)/)
  await page.click('#entry-recordings')
  assert.equal(await page.locator('[data-record=restore]').count(), 2)
  await page.locator('[data-record=restore]').first().click()
  await page.waitForSelector('#recordings-list select')
  assert.equal(await page.locator('#recordings-list option').count(), 4)
  const [restored] = await Promise.all([page.waitForEvent('download'), page.click('[data-record=mix]')])
  const bytes = await readFile(await restored.path())
  const decoded = await page.evaluate(async data => {
    const audio = new OfflineAudioContext(1, 1, 16000)
    return (await audio.decodeAudioData(Uint8Array.from(atob(data), c => c.charCodeAt(0)).buffer)).duration
  }, bytes.toString('base64'))
  assert.ok(Math.abs(decoded - 3) < .05)
  await page.evaluate(() => {
    const future = Date.now() + 86400001
    Date.now = () => future
    window.dispatchEvent(new Event('focus'))
  })
  await page.waitForSelector('#recordings-list [data-storage=tab]')
  assert.equal(await page.locator('[data-record=restore]').count(), 0)
  assert.equal(await page.locator('#recordings-list audio').count(), 1)
  await page.evaluate(() => window.library.clear())
  assert.ok(await page.isVisible('#entry-recordings'))
  assert.equal(await page.textContent('#entry-recording-count'), '')
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ browser: browser.version(), checks, decoded, reload: true, expired: true }))
} finally { await browser.close() }
