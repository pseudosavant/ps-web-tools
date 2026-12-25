// Use a short public Room to Meet ZIP containing two or more microphones.
// All network access is blocked. Check the actual WAVs at the fetch boundary.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve, sep } from 'node:path'

const playwright = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const engine = process.env.RECORDING_BROWSER || 'chromium'
assert.ok(['chromium', 'firefox', 'webkit'].includes(engine))
const home = 'http://127.0.0.1:4173/meet/'
const root = resolve(fileURLToPath(new URL('../', import.meta.url)))
const zip = process.env.RECORDING_ARCHIVE
assert.ok(zip, 'Set RECORDING_ARCHIVE to a short public ZIP. The second microphone must contain speech.')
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
  await page.click('#transcribe')
  await page.waitForSelector('#summarize:enabled')
  assert.deepEqual((await page.evaluate(() => window.uploads)).sort(), expected.sort())
  assert.match(await page.innerText('#transcript-cues'), /Same \(2\)/)
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ locale, width, all, selected, clips: expected.length }))
  await context.close()
}

try {
  const locales = process.env.CHECK_LOCALES?.split(',') || ['en', 'de', 'ar']
  for (const locale of locales) await check(locale, locale === 'en' ? 1280 : 320)
} finally { await browser.close() }
