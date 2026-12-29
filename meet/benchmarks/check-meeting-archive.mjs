// Full meeting ZIP round trip with generated tones and a mock fetch boundary.
// Never send the audio or use a saved key. A fresh profile simulates resuming
// elsewhere, without any storage shared between the two sessions.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { recordingFiles } from '../recording-files.js'
import { openRecording } from '../recording-import.js'
import { openTranscript } from '../meeting-archive.js'

const home = 'http://127.0.0.1:4173/meet/'
const root = resolve(fileURLToPath(new URL('../', import.meta.url)))
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const date = 'room-to-meet-2026-12-22T15-36-48-'
const mimeType = 'application/zip'
const key = 'sk-archive-offline-fixture-only'
const rows = ['Lee', 'Lee', 'Sam', 'مريم'].map((label, i) => {
  const bytes = execFileSync('ffmpeg', [
    '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=' + (460 + i * 200) + ':sample_rate=48000:duration=4',
    '-ac', '1', '-c:a', 'libopus', '-b:a', '32k', '-f', 'webm', 'pipe:1',
  ])
  return { blob: new Blob([bytes], { type: 'audio/webm' }), label, offsetMs: i * 220 }
})
const files = recordingFiles([{ ...rows[0], label: '' }, ...rows], 4700, [{ atMs: 2400, durationMs: 700 }])
const input = { name: date + 'tracks.zip', mimeType, buffer: Buffer.from(await (await files.archive()).arrayBuffer()) }
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--disable-gpu'] })
const errors = []
const measurements = {}

async function open(zip, width, locale = 'en', stopFirst = false) {
  const page = await browser.newPage({ locale, viewport: { width, height: 720 }, serviceWorkers: 'block' })
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => {
    const url = route.request().url()
    const file = resolve(root, url.slice(home.length).split('?')[0] || 'index.html')
    if (!url.startsWith(home) || !file.startsWith(root + sep)) {
      errors.push('Unexpected network request')
      return route.abort()
    }
    return route.fulfill({ path: file })
  })
  await page.goto(home)
  await page.waitForSelector('[data-version]:not(:empty)')
  await page.evaluate(stopFirst => {
    window.uploads = []
    window.keywords = []
    window.summaries = []
    window.prompts = []
    const local = window.fetch
    window.fetch = async (url, options) => {
      if (!String(url).startsWith('https://api.openai.com/')) return local(url, options)
      if (url.endsWith('/responses')) {
        const { input, instructions } = JSON.parse(options.body)
        window.summaries.push(input)
        window.prompts.push(instructions)
        if (window.holdSummary) await new Promise(resolve => { window.finishSummary = resolve })
        if (window.stopSummary) document.getElementById('transcript-stop').click()
        const language = window.badLanguage ? 'sv' : document.documentElement.lang
        return Response.json({ output: [{ type: 'message', content: [
          { type: 'output_text', text: JSON.stringify({
            language, overview: [], decisions: [{ text: 'Confirmed the correction. ' + language, time: '00:00:00' }],
            actions: [], questions: [],
          }) },
        ] }] })
      }
      if (!url.endsWith('/transcriptions')) throw Error('Unknown request')
      window.keywords.push(options.body.getAll('keywords[]'))
      const data = await options.body.get('file').arrayBuffer()
      const digest = await crypto.subtle.digest('SHA-256', data)
      window.uploads.push(Array.from(new Uint8Array(digest)).join('.'))
      if (window.holdClip) await new Promise(resolve => { window.finishClip = resolve })
      return { ok: true, async json() {
        if (stopFirst) document.getElementById('transcript-stop').click()
        return { text: stopFirst ? 'First line' : 'Later line ' + window.uploads.length }
      } }
    }
  }, stopFirst)
  await page.click('#entry-recordings')
  await page.setInputFiles('#record-file', zip)
  await page.waitForSelector('[data-record=notes]')
  await page.click('[data-record=notes]')
  await page.waitForSelector('#transcript-dialog')
  assert.deepEqual(await page.evaluate(() => [window.uploads, window.summaries]), [[], []])
  return page
}

async function configure(page) {
  await page.click('#transcript-settings')
  await page.check('#ai-temporary')
  await page.fill('#ai-key', key)
  await page.click('#ai-save')
  await page.waitForSelector('#services-dialog', { state: 'hidden' })
}

async function download(page) {
  if (!await page.isVisible('#meeting-archive')) await page.click('#transcript-save summary')
  const [file] = await Promise.all([page.waitForEvent('download'), page.click('#meeting-archive')])
  assert.equal(file.suggestedFilename(), date + 'meeting.zip')
  const buffer = await readFile(await file.path())
  assert.equal(buffer.includes(key), false)
  const reopened = await openRecording(new Blob([buffer]))
  assert.deepEqual(reopened.gaps, files.gaps)
  assert.deepEqual(reopened.microphones.map(m => m.offsetMs), rows.map(m => m.offsetMs))
  const notes = await openTranscript(reopened)
  return { name: file.suggestedFilename(), mimeType, buffer, notes }
}

async function fits(page, selector) {
  const overflow = await page.locator(selector).evaluate(el => el.scrollWidth - el.clientWidth)
  assert.ok(overflow <= 1, selector + ' overflowed by ' + overflow)
}

// Large enough to exercise both ZIP workers. Inert bytes with WebM headers,
// never decoded. This measures archive handling, not recognition or playback.
async function largeArchive(page) {
  const result = await page.evaluate(async () => {
    const { recordingFiles } = await import('./recording-files.js')
    const { openRecording } = await import('./recording-import.js')
    const { meetingArchive, openTranscript } = await import('./meeting-archive.js')
    const { newTranscript } = await import('./transcript.js')
    const blob = new Blob([Uint8Array.of(26, 69, 223, 163), new Uint8Array(2 * 1024 ** 2 - 4)], { type: 'audio/webm' })
    const tracks = Array.from({ length: 7 }, (_, i) => ({ label: 'Microphone ' + i, blob, offsetMs: 0 }))
    const files = recordingFiles(tracks, 7201000)
    const cues = Array.from({ length: 10000 }, (_, i) => ({
      start: i * 720, end: i * 720 + 1200, speaker: tracks[1 + i % 6].label, text: 'Generated line ' + i,
    }))
    const notes = { ...newTranscript(), cues, complete: true, track: 6, summary: '## Notes\n- Fixture' }
    let workers = 0
    const Native = window.Worker
    window.Worker = class extends Native { terminate() { workers++; super.terminate() } }
    try {
      const start = performance.now()
      const audio = await files.archive()
      const packed = performance.now()
      const archive = await meetingArchive({ files, notes })
      const exported = performance.now()
      const restored = await openTranscript(await openRecording(archive))
      const done = performance.now()
      return {
        count: restored.cues.length, workers, audioBytes: audio.size, meetingBytes: archive.size,
        audioZipMs: Math.round(packed - start), meetingZipMs: Math.round(exported - packed),
        openMeetingMs: Math.round(done - exported),
      }
    } finally { window.Worker = Native }
  })
  assert.equal(result.count, 10000)
  assert.equal(result.workers, 3)
  return result
}

async function combined() {
  // Nothing leaves the tab until a deliberate send. Once the audio step
  // succeeds, stopping or retrying the summary must never reupload clips.
  const page = await open(input, 375)
  await configure(page)
  await page.waitForSelector('#transcribe:enabled')
  assert.equal(await page.textContent('#transcribe'), 'Transcribe and summarize')
  assert.match(await page.textContent('#transcript-disclosure'), /full transcript and speaker names to OpenAI/)
  assert.deepEqual(await page.evaluate(() => [window.uploads, window.summaries]), [[], []])
  await page.evaluate(() => { window.holdSummary = window.badLanguage = true })
  await page.click('#transcribe')
  await page.waitForFunction(() => !!window.finishSummary)
  assert.equal(await page.textContent('#transcript-status'), 'Creating summary…')
  assert.ok(await page.isHidden('#transcript-percent'))
  assert.ok(await page.isVisible('#transcript-stop'))
  const uploads = await page.evaluate(() => window.uploads)
  assert.equal(uploads.length, rows.length)
  await page.keyboard.press('Escape')
  await page.waitForSelector('#recordings-list progress:visible')
  assert.equal(await page.textContent('[data-record=notes]'), 'View progress')
  await page.click('[data-record=notes]')
  await page.evaluate(() => { window.holdSummary = false; window.finishSummary() })
  await page.waitForSelector('#transcript-error:not(:empty)')
  assert.ok(await page.isHidden('#summary-output'))
  assert.ok(await page.isHidden('#transcript-reader'))
  assert.ok(await page.isVisible('#transcript-review'))
  const [srt] = await Promise.all([page.waitForEvent('download'), page.click('#transcript-srt')])
  assert.equal(srt.suggestedFilename(), date + 'transcript.srt')
  assert.equal((await readFile(await srt.path(), 'utf8')).match(/ --> /g).length, rows.length)
  await page.evaluate(() => { window.badLanguage = false; window.stopSummary = true })
  await page.click('#summarize')
  await page.waitForSelector('#summarize:enabled')
  assert.match(await page.textContent('#transcript-status'), /stopped/i)
  assert.ok(await page.isVisible('#transcript-srt'))
  await page.evaluate(() => { window.stopSummary = false })
  await page.click('#summarize')
  await page.waitForSelector('#summary-download')
  assert.equal(await page.textContent('[data-record=notes]'), 'Summary and transcript')
  assert.doesNotMatch(await page.textContent('#recordings-list'), /Summary ready/)
  assert.ok(await page.isHidden('#transcript-reader'))
  assert.ok(await page.isHidden('#summary-tools'))
  assert.deepEqual(await page.evaluate(() => window.uploads), uploads)
  assert.equal(await page.evaluate(() => window.summaries.length), 3)
  await page.close()

  // A settings change during transcription must not reroute the summary.
  for (const change of ['language', 'provider']) {
    const fresh = await open(input, 320)
    await configure(fresh)
    await fresh.evaluate(() => { window.holdClip = true })
    await fresh.click('#transcribe')
    await fresh.waitForFunction(() => !!window.finishClip)
    await fresh.evaluate(async change => {
      if (change === 'language') await (await import('./i18n.js')).setLanguage('de')
      else (await import('./ai-services.js')).saveService('openrouter', 'sk-or-fake-archive-only', true)
      window.holdClip = false
      window.finishClip()
    }, change)
    await fresh.waitForSelector('#transcript-error:not(:empty)')
    assert.equal(await fresh.textContent('#transcript-error'), await fresh.evaluate(async () =>
      (await import('./i18n.js')).t('Settings changed. Review the provider and language before summarizing.')))
    assert.equal(await fresh.evaluate(() => window.uploads.length), rows.length)
    assert.deepEqual(await fresh.evaluate(() => window.summaries), [])
    assert.ok(await fresh.isHidden('#transcript-reader'))
    assert.ok(await fresh.isVisible('#transcript-srt'))
    await fresh.close()
  }
  measurements.combinedRetry = { clips: uploads.length, reuploads: 0, settingChanges: 2 }
}

try {
  await combined()
  const first = await open(input, 1280, 'en', true)
  assert.ok(await first.isHidden('#transcribe'))
  assert.ok(await first.isVisible('#transcript-settings.button-primary'))
  await first.click('#transcript-options summary')
  await first.fill('#transcript-spellings', 'Heliotrope, <Garden>')
  assert.ok(await first.isVisible('#spelling-error'))
  await first.fill('#transcript-spellings', 'Heliotrope, Garden')
  await first.click('#transcript-inputs summary')
  await first.locator('#transcript-inputs div input').first().uncheck()
  await first.uncheck('#parallel-clips')
  await configure(first)
  await first.click('#transcribe')
  await first.waitForSelector('#transcript-save summary')
  assert.deepEqual(await first.evaluate(() => window.summaries), [])
  const prior = await first.evaluate(() => window.uploads)
  assert.deepEqual(await first.evaluate(() => window.keywords), [['Heliotrope', 'Garden']])
  assert.equal(prior.length, 1)
  const partial = await download(first)
  assert.equal(partial.buffer.includes('Heliotrope'), false)
  assert.equal(partial.notes.complete, false)
  assert.equal(partial.notes.cues[0].speaker, 'Lee (2)')
  assert.equal(partial.notes.cues.length, 1)
  assert.deepEqual(partial.notes.excluded, new Set([0]))
  measurements.partialBytes = partial.buffer.length
  await first.close()

  const next = await open(partial, 320)
  await next.waitForSelector('#transcript-verify')
  await next.click('#transcript-inputs summary')
  assert.equal(await next.locator('#transcript-inputs div input:checked').count(), 3)
  assert.equal(await next.locator('#transcript-inputs div input:disabled').count(), 4)
  await configure(next)
  assert.ok(await next.isDisabled('#transcribe'))
  await next.click('#estimate')
  await next.waitForSelector('#transcribe:enabled')
  assert.match(await next.textContent('#estimate-duration'), /2 clips/)
  assert.equal(await next.isChecked('#parallel-clips'), false)
  assert.deepEqual(await next.evaluate(() => window.uploads), [])
  await next.click('#transcript-options summary')
  await next.uncheck('#include-summary')
  assert.ok(await next.isHidden('#summary-language'))
  await next.click('#transcribe')
  await next.waitForSelector('#summarize:enabled')
  assert.deepEqual(await next.evaluate(() => window.summaries), [])
  assert.equal(await next.textContent('[data-record=notes]'), 'Review transcript')
  assert.doesNotMatch(await next.textContent('#recordings-list'), /Transcript ready/)
  const resumed = await next.evaluate(() => window.uploads)
  assert.deepEqual(await next.evaluate(() => window.keywords), [[], []])
  assert.match(await next.textContent('#summary-language'), /English/)
  assert.ok(await next.evaluate(() => document.querySelector('#summarize').getBoundingClientRect().top <
    document.querySelector('#transcript-output').getBoundingClientRect().top))
  assert.equal(resumed.length, 2)
  assert.equal(new Set([...prior, ...resumed]).size, 3)
  measurements.uniqueUploads = prior.length + resumed.length
  await fits(next, '#transcript-dialog')
  await next.click('#transcript-edit')
  await next.focus('#transcript-search')
  await next.keyboard.press('ArrowDown')
  await next.keyboard.press('Tab')
  assert.equal(await next.evaluate(() => document.activeElement.classList.contains('edit-line')), true)
  await next.keyboard.press('Enter')
  await next.waitForSelector('#edit-line-dialog')
  await next.fill('#edit-line-speaker', 'Sam')
  assert.ok(await next.isDisabled('#edit-line-save'))
  assert.ok(await next.isVisible('#edit-line-conflict'))
  await next.fill('#edit-line-speaker', 'Renée')
  await next.fill('#edit-line-text', 'Checked <b>locally</b>')
  await next.click('#edit-line-save')
  assert.equal(await next.locator('#transcript-cues b').count(), 0)
  assert.equal(await next.locator('#transcript-cues bdi').first().textContent(), 'Renée')
  await next.check('#mic-only')
  await next.locator('#transcript-cues [data-cue]').first().click()
  assert.match(await next.textContent('#transcript-listen'), /Renée/)
  await next.evaluate(() => document.querySelector('#transcript-audio').pause())
  await next.click('#summarize')
  await next.waitForSelector('#summary-output')
  assert.equal(await next.textContent('[data-record=notes]'), 'Summary and transcript')
  assert.doesNotMatch(await next.textContent('#recordings-list'), /Summary ready/)
  const [sent] = await next.evaluate(() => window.summaries)
  assert.match(sent, /Renée: Checked <b>locally<\/b>/)
  assert.doesNotMatch(sent, /Lee|First line/)
  const complete = await download(next)
  assert.equal(complete.notes.complete, true)
  assert.equal(complete.notes.cues[0].speaker, 'Renée')
  assert.match(complete.notes.summary, /Confirmed the correction/)
  measurements.completeBytes = complete.buffer.length
  await next.close()

  const review = await open(complete, 320, 'de')
  assert.equal(await review.locator('#transcript-cues p').count(), 3)
  assert.ok(await review.isVisible('#summary-output'))
  assert.ok(await review.isHidden('#transcript-service'))
  await review.click('#transcript-review')
  const locales = ['de', 'ar', 'es', 'pt-BR', 'fr', 'hi', 'ja', 'zh-Hans', 'en']
  for (const tag of locales) {
    await review.evaluate(async tag => (await import('./i18n.js')).setLanguage(tag), tag)
    await fits(review, '#transcript-dialog')
    if (await review.getAttribute('#transcript-edit', 'aria-pressed') !== 'true') await review.click('#transcript-edit')
    await review.locator('#transcript-cues .edit-line').first().click()
    await fits(review, '#edit-line-dialog')
    assert.ok(await review.isVisible('#edit-line-warning'))
    if (tag !== 'en') await review.keyboard.press('Escape')
  }
  measurements.locales = locales.length
  await review.fill('#edit-line-text', 'Second edit')
  await review.click('#edit-line-save')
  assert.ok(await review.isHidden('#summary-output'))
  assert.equal(await review.textContent('[data-record=notes]'), 'Review transcript')
  assert.doesNotMatch(await review.textContent('#recordings-list'), /Transcript ready/)
  assert.ok(await review.isVisible('#summary-start'))
  assert.ok(await review.isDisabled('#summarize'))
  assert.deepEqual(await review.evaluate(() => [window.uploads, window.summaries]), [[], []])
  const revised = await download(review)
  assert.equal(revised.notes.summary, '')
  assert.equal(revised.notes.cues[0].text, 'Second edit')
  assert.equal(revised.buffer.includes('Confirmed the correction'), false)
  // Opening a ZIP and changing the interface language never calls a provider.
  // Only a deliberate summary action can replace the imported result.
  const regenerate = await open(complete, 320, 'de')
  await regenerate.click('#summary-again')
  assert.equal(await regenerate.getAttribute('#summary-again', 'aria-expanded'), 'true')
  await regenerate.click('#summary-again')
  assert.ok(await regenerate.isHidden('#summary-start'))
  await regenerate.click('#summary-again')
  await configure(regenerate)
  assert.deepEqual(await regenerate.evaluate(() => window.summaries), [])
  assert.match(await regenerate.textContent('#summary-language'), /Deutsch/)
  const original = await regenerate.textContent('#summary-text')
  await regenerate.evaluate(() => { window.badLanguage = true })
  await regenerate.click('#summarize')
  await regenerate.waitForSelector('#transcript-error:not(:empty)')
  assert.equal(await regenerate.textContent('#summary-text'), original)
  await regenerate.evaluate(() => { window.badLanguage = false; window.stopSummary = true })
  await regenerate.click('#summarize')
  await regenerate.waitForSelector('#summarize:enabled')
  assert.equal(await regenerate.textContent('#summary-text'), original)
  await regenerate.evaluate(() => { window.stopSummary = false })
  for (const tag of locales) {
    await regenerate.evaluate(async tag => (await import('./i18n.js')).setLanguage(tag), tag)
    if (await regenerate.isHidden('#summary-start')) await regenerate.click('#summary-again')
    await fits(regenerate, '#transcript-dialog')
    const name = await regenerate.evaluate(async () => (await import('./i18n.js')).languageName())
    assert.ok((await regenerate.textContent('#summary-language')).includes(name))
    await regenerate.click('#summarize')
    await regenerate.waitForSelector('#summary-again[aria-expanded=false]:enabled')
    assert.ok((await regenerate.evaluate(() => window.prompts.at(-1))).includes(name + ' (' + tag + ')'))
    assert.equal(await regenerate.textContent('#summary-text h4'),
      await regenerate.evaluate(async () => (await import('./i18n.js')).t('Decisions')))
    assert.ok((await regenerate.textContent('#summary-text')).includes('correction. ' + tag))
  }
  assert.deepEqual(await regenerate.evaluate(() => window.uploads), [])
  assert.equal(await regenerate.evaluate(() => window.summaries.length), 2 + locales.length)
  const replacement = await download(regenerate)
  assert.match(replacement.notes.summary, /correction\. en/)
  await regenerate.close()
  measurements.large = await largeArchive(review)
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ browser: browser.version(), ...measurements }))
} finally { await browser.close() }
