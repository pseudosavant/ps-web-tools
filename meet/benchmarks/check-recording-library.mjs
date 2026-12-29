// Exercise the real recording library against generated tracks and temporary
// browser storage. No device access, providers or meeting connection.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve, sep } from 'node:path'
import { mkdir, readFile } from 'node:fs/promises'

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
  assert.equal(await page.innerText('#record-unsaved'), 'Save your recording before closing or reloading this tab.')
  assert.equal(await page.locator('#record-retention, #recovery-retention').count(), 0)
  assert.equal(await page.locator('#recordings-list [data-storage=tab]').count(), 1)
  assert.ok(await page.isHidden('#recordings-list [data-storage=tab]'))
  const [mix] = await Promise.all([page.waitForEvent('download'), page.click('[data-record=mix]')])
  assert.equal(await mix.failure(), null)
  assert.ok(await page.isHidden('#record-unsaved'))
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
        return [root, ...root.querySelectorAll('section, button, select, .recording-player, input[type=range], small, h3, p')].every(el =>
          !el.clientWidth || (el.clientWidth + 1 >= el.scrollWidth && el.getBoundingClientRect().right <= innerWidth + 1))
      }, scope)
      assert.ok(await fits('#post-call'), 'Post-call ' + locale + ' at ' + width)
      await entry.focus()
      await page.keyboard.press('Enter')
      await page.waitForSelector('#recordings-list .recording-player')
      assert.ok(await fits('#recordings-dialog'), 'Dialog ' + locale + ' at ' + width)
      assert.equal(await page.locator('#recordings-list section').count(), 3)
      assert.equal(await page.locator('#recordings-list .recording-player:visible').count(), 3)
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

  // Show a genuine completed in-tab recording. Use one uninterrupted
  // microphone and a local provider fixture with a mid-sentence boundary.
  await start()
  await page.emulateMedia({ colorScheme: 'dark' })
  const text = 'We will meet at the new office on Monday to review the garden plan. Please bring the detailed plans for the courtyard.'
  await page.evaluate(async ({ bytes, text }) => {
    const { recordingFiles } = await import('./recording-files.js')
    const { saveService } = await import('./ai-services.js')
    saveService('openai', 'sk-local-synthetic-test-only', true)
    const local = window.fetch
    window.fetch = async (url, options) => {
      if (!String(url).startsWith('https://api.openai.com/')) return local(url, options)
      if (url.endsWith('/transcriptions')) return Response.json({ text })
      const anchors = JSON.parse(options.body).input.match(/^\[(\d\d:\d\d:\d\d)\]/gm)
      const time = anchors.at(-1).slice(1, -1)
      return Response.json({ output: [{ type: 'message', content: [
        { type: 'output_text', text: JSON.stringify({ language: 'en',
          overview: [{ time: '00:00:00', text: 'The team will review the garden plan on Monday.' }],
          decisions: [], actions: [{ time, text: 'Bring the courtyard plans.' }], questions: [],
        }) },
      ] }] })
    }
    Object.defineProperty(navigator, 'clipboard', { value: { writeText(value) { window.copied = value } } })
    const blob = new Blob([Uint8Array.from(atob(bytes), c => c.charCodeAt(0))], { type: 'audio/webm' })
    const files = recordingFiles(['', 'Robin'].map(label => ({ label, offsetMs: 0, blob })), 3000)
    document.getElementById('record-new').hidden = false
    window.library.finished(Promise.resolve({ files }))
  }, { bytes: sample.toString('base64'), text })
  await page.click('[data-record=notes]')
  await page.click('#transcribe')
  await page.waitForSelector('#summary-download')
  assert.equal(await page.locator('#summary-text [data-cue]').count(), 2)
  await page.click('#transcript-review')
  assert.equal(await page.locator('#transcript-cues [data-cue]').count(), 1)
  await page.click('#transcript-copy')
  assert.equal(await page.evaluate(() => window.copied.trim()), '[00:00:00] Robin: ' + text)
  await page.locator('#summary-text [data-cue]').last().click()
  await page.waitForSelector('#summary-text [data-cue]:last-child[aria-current=time]')
  assert.ok(await page.isVisible('#transcript-cues [aria-current=time]'))
  assert.ok(await page.evaluate(() => document.getElementById('transcript-audio').currentTime > 0))
  const citation = page.locator('#summary-text [data-cue]').last()
  await page.fill('#transcript-search', await citation.textContent())
  assert.equal(await page.getAttribute('#transcript-cues [data-cue]', 'data-cue'), await citation.getAttribute('data-cue'))
  await page.fill('#transcript-search', '')
  assert.equal(await page.getAttribute('#transcript-cues [data-cue]', 'data-cue'), '0')
  await page.keyboard.press('Escape')
  await page.waitForSelector('#recordings-dialog')
  assert.equal(await page.textContent('[data-record=notes]'), 'Summary and transcript')
  assert.equal(await page.innerText('#record-unsaved'), 'Save your recording and notes before closing or reloading this tab.')
  assert.doesNotMatch(await page.innerText('#recordings-list'), /Summary ready|Transcript ready/)
  assert.equal(await page.locator('#recordings-dialog audio[controls]').count(), 0)
  assert.equal(await page.locator('[data-record] .action-icon:visible').count(), 4)
  for (const width of [320, 390, 520, 1280]) {
    await page.setViewportSize({ width, height: 844 })
    assert.ok(await page.locator('#recordings-dialog').evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth))
    if (process.env.SCREEN_DIR) {
      await mkdir(process.env.SCREEN_DIR, { recursive: true })
      await page.mouse.move(1, 1)
      await page.locator('#recordings-dialog').screenshot({ path: resolve(process.env.SCREEN_DIR, 'Completed-' + width + '.png') })
    }
  }
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ browser: browser.version(), checks, decoded, reload: true, expired: true }))
} finally { await browser.close() }
