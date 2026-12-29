// Use generated tones by default, or a short public Room to Meet ZIP.
// All network access is blocked. Check the actual WAVs at the fetch boundary.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve, sep } from 'node:path'
import { recordingFiles } from '../recording-files.js'

const playwright = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const engine = process.env.RECORDING_BROWSER || 'chromium'
assert.ok(['chromium', 'firefox', 'webkit'].includes(engine))
const home = 'http://127.0.0.1:4173/meet/'
const root = resolve(fileURLToPath(new URL('../', import.meta.url)))
async function fixture() {
  const bytes = execFileSync('ffmpeg', [
    '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=580:sample_rate=48000:duration=4',
    '-ac', '1', '-c:a', 'libopus', '-b:a', '32k', '-f', 'webm', 'pipe:1',
  ])
  const blob = new Blob([bytes], { type: 'audio/webm' })
  const files = recordingFiles(Array.from({ length: 5 }, (_, i) => ({ label: 'Mic ' + i, blob, offsetMs: 0 })), 4000)
  return { name: 'test.zip', mimeType: 'application/zip', buffer: Buffer.from(await (await files.archive()).arrayBuffer()) }
}
const zip = process.env.RECORDING_ARCHIVE || await fixture()
const browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.CHROME_PATH || undefined } : {})

async function check(locale, width) {
  const context = await browser.newContext({ serviceWorkers: 'block', locale, viewport: { width, height: 700 } })
  const errors = []
  await context.route('**/*', route => {
    const url = route.request().url()
    const path = resolve(root, url.slice(home.length).split('?')[0] || 'index.html')
    if (!url.startsWith(home) || !path.startsWith(root + sep)) {
      errors.push('Unexpected network request')
      return route.abort()
    }
    return route.fulfill({ path })
  })
  const page = await context.newPage()
  page.on('pageerror', error => errors.push(error.message))
  page.setDefaultTimeout(12000)
  await page.goto(home)
  await page.waitForSelector('[data-version]:not(:empty)')
  await page.evaluate(() => {
    const input = document.createElement('input')
    input.type = 'file'
    input.hidden = true
    input.id = 'fixture'
    document.body.append(input)
  })
  await page.setInputFiles('#fixture', zip)
  const count = await page.evaluate(async () => {
    const { openRecording } = await import('./recording-import.js')
    const { startRecovery } = await import('./recording-recovery.js')
    const files = await openRecording(document.querySelector('#fixture').files[0])
    const writer = startRecovery()
    const tracks = [files.mix, ...files.microphones]
    if (files.count < 2 || files.bytes > 6000000) throw Error('Expected a short multitrack fixture')
    const pieces = 800
    for (let i = 0; i < pieces; i++) {
      tracks.forEach(({ blob, offsetMs }, index) => {
        const piece = blob.slice(Math.floor(blob.size * i / pieces), Math.floor(blob.size * (i + 1) / pieces))
        if (piece.size) writer.append(index, 'Same', offsetMs, blob.type, files.durationMs, piece)
      })
    }
    if (!await writer.finish(files.durationMs, false)) throw Error('Could not write test snapshot')
    return files.count
  })
  await page.reload()
  await page.click('#entry-recordings')
  const restore = page.locator('[data-record=restore]')
  await restore.waitFor()
  await restore.evaluate(button => {
    const meter = button.parentElement.querySelector('progress')
    const observer = new MutationObserver(() => {
      if (!meter.value) return
      observer.disconnect()
      window.canceledAt = meter.value
      button.click()
    })
    observer.observe(meter, { attributes: true, attributeFilter: ['value'] })
    button.click()
  })
  await page.waitForFunction(() => window.canceledAt > 0 && !document.querySelector('[data-record=delete]')?.disabled)
  assert.ok(await page.evaluate(() => window.canceledAt < 1))
  assert.equal(await page.innerText('#record-error'), '')
  await restore.focus()
  await page.keyboard.press('Enter')
  await page.waitForSelector('[data-record=notes]')
  await page.click('[data-record=notes]')
  await page.click('#transcript-inputs summary')
  const options = page.locator('#transcript-inputs div input')
  assert.equal(await options.count(), count)
  assert.equal(await page.locator('#transcript-inputs bdi').nth(1).textContent(), 'Same (2)')
  const expected = await page.evaluate(async () => {
    const { listRecoveries, recoverRecording } = await import('./recording-recovery.js')
    const { speechClips } = await import('./speech-audio.js')
    const [entry] = await listRecoveries()
    const { files } = await recoverRecording(entry.id)
    async function digest(blob) {
      return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))).join('.')
    }
    const hashes = []
    for await (const clip of speechClips(files.microphones[1].blob)) hashes.push(await digest(clip.blob))
    window.uploads = []
    window.fetch = async (_, { body }) => {
      window.uploads.push(await digest(body.get('file')))
      return Response.json({ text: 'Test sentence.' })
    }
    return hashes
  })
  assert.ok(expected.length > 0)
  await page.click('#estimate')
  await page.waitForSelector('#estimate-result')
  const all = await page.textContent('#estimate-duration')
  await page.click('#transcript-settings')
  await page.check('#ai-temporary')
  await page.fill('#ai-key', 'sk-offline-fixture-only')
  await page.click('#ai-save')
  await page.waitForSelector('#transcribe:enabled')
  const allOption = page.locator('#transcript-inputs > label input')
  if (count >= 4) await allOption.uncheck()
  else for (let i = 0; i < count; i++) await options.nth(i).uncheck()
  assert.ok(await page.isDisabled('#transcribe'))
  assert.ok(await page.isDisabled('#estimate'))
  await options.nth(1).check()
  assert.ok(await page.isVisible('#microphone-warning'))
  if (count >= 4) assert.ok(await allOption.evaluate(el => el.indeterminate))
  assert.ok(await page.isVisible('#estimate-result'))
  const selected = await page.textContent('#estimate-duration')
  assert.notEqual(selected, all)
  assert.deepEqual(await page.evaluate(() => window.uploads), [])
  assert.equal(await page.evaluate(() => {
    const panel = document.querySelector('#transcript-dialog')
    return panel.scrollWidth - panel.clientWidth
  }), 0)
  await page.keyboard.press('Escape')
  await page.click('[data-record=notes]')
  assert.equal(await page.locator('#transcript-inputs div input:checked').count(), 1)
  await page.click('#transcript-options summary')
  await page.uncheck('#include-summary')
  // A confirmed delete must cancel an active upload before the first
  // storage write, including when the browser refuses that deletion.
  await page.evaluate(() => {
    const events = window.duringDelete = []
    const request = window.fetch
    window.fetch = (_, { signal }) => new Promise((resolve, reject) => {
      window.fetch = request
      events.push('sending')
      signal.addEventListener('abort', () => {
        events.push('stopped')
        reject(signal.reason)
      }, { once: true })
    })
    const transaction = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function (...args) {
      const tx = transaction.apply(this, args)
      if (args[1] === 'readwrite') {
        IDBDatabase.prototype.transaction = transaction
        events.push('deleting')
        queueMicrotask(() => tx.abort())
      }
      return tx
    }
  })
  await page.click('#transcribe')
  await page.waitForFunction(() => window.duringDelete.length > 0)
  await page.keyboard.press('Escape')
  await page.click('[data-record=delete]')
  await page.click('[data-record=cancel]')
  assert.deepEqual(await page.evaluate(() => window.duringDelete), ['sending'])
  await page.click('[data-record=delete]')
  await page.click('[data-record=confirm]')
  await page.waitForFunction(() => document.querySelector('#record-error').textContent)
  assert.deepEqual(await page.evaluate(() => window.duringDelete), ['sending', 'stopped', 'deleting'])
  await page.click('[data-record=notes]')
  assert.equal(await page.locator('#transcript-inputs div input:checked').count(), 1)
  assert.equal(await page.isChecked('#include-summary'), false)
  await page.click('#transcribe')
  await page.waitForSelector('#summarize:enabled')
  assert.deepEqual((await page.evaluate(() => window.uploads)).sort(), expected.sort())
  assert.match(await page.innerText('#transcript-cues'), /Same \(2\)/)
  if (locale === 'en' && expected.length === 1) {
    // A response with no words can race the Stop button. Finish the local
    // cursor on resume, even with no cues. Do not submit the clip twice.
    await page.keyboard.press('Escape')
    await page.setInputFiles('#record-file', zip)
    await page.waitForFunction(() => document.querySelectorAll('[data-record=notes]').length === 2)
    await page.locator('[data-record=notes]').first().click()
    await page.click('#transcript-inputs summary')
    if (count >= 4) await allOption.uncheck()
    else for (let i = 0; i < count; i++) await options.nth(i).uncheck()
    await options.nth(1).check()
    await page.click('#estimate')
    await page.waitForSelector('#estimate-result')
    await page.evaluate(() => {
      window.emptyReplies = 0
      window.fetch = async () => ({
        ok: true, status: 200,
        async json() {
          window.emptyReplies++
          document.querySelector('#transcript-stop').click()
          return { text: '' }
        },
      })
    })
    await page.click('#transcribe')
    await page.waitForFunction(() => window.emptyReplies === 1 && !document.querySelector('#transcribe').disabled)
    assert.equal(await page.textContent('#transcribe'), 'Resume and summarize')
    await page.click('#transcribe')
    await page.waitForFunction(() => document.querySelector('#transcript-status').textContent === 'No speech detected.')
    assert.equal(await page.evaluate(() => window.emptyReplies), 1)
  }
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ locale, width, all, selected, clips: expected.length }))
  await context.close()
}

try {
  const locales = process.env.CHECK_LOCALES?.split(',') || ['en', 'de', 'ar']
  for (const locale of locales) await check(locale, locale === 'en' ? 1280 : 320)
} finally { await browser.close() }
