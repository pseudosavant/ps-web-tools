// Run inside the existing two-browser call harness. Use only the browser's fake devices.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { crc32 } from 'node:zlib'

function unzip(blob) {
  const files = new Map()
  let i = 0
  while (blob.readUInt32LE(i) === 0x04034b50) {
    assert.equal(blob.readUInt16LE(i + 8), 0)
    const at = i + 30 + blob.readUInt16LE(i + 26)
    const name = blob.toString('utf8', i + 30, at)
    const data = blob.subarray(at, at + blob.readUInt32LE(i + 18))
    assert.equal(crc32(data), blob.readUInt32LE(i + 14))
    files.set(name, data)
    i = at + data.length
  }
  assert.equal(blob.readUInt32LE(i), 0x02014b50)
  assert.equal(blob.readUInt32LE(blob.length - 22), 0x06054b50)
  assert.equal(blob.readUInt32LE(blob.length - 6), i)
  return files
}

async function save(page, kind) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('[data-record="' + kind + '"]').first().click(),
  ])
  return readFile(await download.path())
}

async function start(host, guest, recovery = false) {
  if (recovery) {
    await host.keyboard.press('Shift+A')
    await host.waitForSelector('#recordings-dialog')
    await host.click('#record-new')
  } else await host.click('#record-open')
  assert.equal(await host.isChecked('#record-recovery'), false)
  if (recovery) {
    await host.check('#record-recovery')
    assert.ok(await host.isVisible('#recovery-hint'))
    await host.waitForSelector('#recovery-pressure')
    await host.uncheck('#record-recovery')
    assert.ok(await host.isHidden('#recovery-pressure'))
    await host.check('#record-recovery')
  }
  const dimensions = page => page.evaluate(() => ['.topbar', '#stage'].map(sel =>
    document.querySelector(sel).getBoundingClientRect().height))
  const before = await dimensions(host)
  await host.click('#record-start')
  await guest.waitForSelector('#record-notice')
  assert.match(await guest.innerText('#record-who'), /Alex is recording audio/)
  assert.equal(await guest.locator('#record-consent').count(), 0)
  await host.waitForSelector('.topbar #record-bar[data-phase=live]')
  assert.deepEqual(await dimensions(host), before)
  assert.equal(await guest.isVisible('.topbar #record-bar'), true)
}

export async function record(host, guest, joinLate) {
  await host.evaluate(() => {
    window.recorded = []
    window.OriginalAudioContext = window.AudioContext
    window.AudioContext = class extends AudioContext {
      constructor(...options) {
        super(...options)
        window.captureContext = this
      }
    }
    window.MediaRecorder = class extends MediaRecorder {
      start(...args) {
        window.recorded.push([this.stream.getTracks().map(track => track.kind), this.audioBitsPerSecond])
        return super.start(...args)
      }
    }
  })
  await guest.click('#record-open')
  assert.equal(await guest.isVisible('#record-new'), false)
  assert.ok(await guest.isVisible('#record-guest-tip'))
  await guest.keyboard.press('Escape')
  await start(host, guest)
  await host.evaluate(() => { window.AudioContext = window.OriginalAudioContext })
  for (const page of [host, guest]) {
    await page.waitForSelector('#record-bar[data-phase=live]')
    assert.ok(await page.locator('#record-bar').evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth))
  }
  assert.equal(await host.getAttribute('#mic-button', 'aria-pressed'), 'false')
  await host.waitForTimeout(2200)
  await guest.click('#mic-button')
  await host.click('#mic-button')
  await host.waitForTimeout(2800)
  await guest.click('#mic-button')
  await host.waitForTimeout(1500)
  // Suspend a real Web Audio context and require a gesture for resumption.
  await host.evaluate(async () => {
    const ctx = window.captureContext
    ctx.resume = () => navigator.userActivation.isActive && window.expectGesture ?
      window.OriginalAudioContext.prototype.resume.call(ctx) : Promise.reject(Error('Gesture needed'))
    await ctx.suspend()
  })
  await host.waitForSelector('#record-bar[data-phase=paused]')
  await host.click('#record-bar')
  await host.waitForSelector('#record-resume')
  const frozenTime = await host.innerText('#record-detail-time')
  await host.waitForTimeout(1300)
  assert.equal(await host.innerText('#record-detail-time'), frozenTime)
  assert.equal(await guest.isVisible('#record-bar[data-phase=live]'), true)
  await host.evaluate(() => { window.expectGesture = true })
  await host.click('#record-resume')
  await host.waitForSelector('#record-bar[data-phase=live]')
  await host.keyboard.press('Escape')
  await host.waitForTimeout(450)
  await guest.click('#record-bar')
  await guest.waitForSelector('#record-details')
  assert.match(await guest.innerText('#record-details-title'), /Alex is recording audio/)
  const stopIcon = guest.locator('#record-stop [data-icon="stop"] path')
  for (const colorScheme of ['light', 'dark']) {
    await guest.emulateMedia({ colorScheme })
    assert.equal(await stopIcon.evaluate(path => getComputedStyle(path).fill), 'rgb(255, 255, 255)')
  }
  await guest.emulateMedia({ colorScheme: null })
  await guest.click('#record-stop')
  await host.waitForSelector('#recordings-dialog')
  assert.deepEqual(await host.evaluate(() => window.recorded), [[['audio'],48000],[['audio'],32000],[['audio'],32000]])
  assert.equal(await host.isVisible('#record-unsaved'), true)
  const player = host.locator('#recordings-list .recording-player').first()
  assert.ok(await player.isVisible())
  const preview = player.locator('audio')
  assert.ok(await preview.isHidden())
  assert.equal(await preview.evaluate(el => el.paused), true)
  const previous = await preview.getAttribute('src')
  await host.selectOption('#recordings-list select', '2')
  assert.notEqual(await preview.getAttribute('src'), previous)
  assert.match(await preview.getAttribute('aria-label'), /Guest/)
  await preview.evaluate(el => { el.muted = true })
  await player.locator('.player-play').click()
  await host.waitForFunction(() => !document.querySelector('#recordings-list audio').paused)
  await host.selectOption('#recordings-list select', '0')
  assert.equal(await preview.evaluate(el => el.paused), true)
  const mix = await save(host, 'mix')
  assert.equal(await host.isVisible('#record-unsaved'), false)
  const files = unzip(await save(host, 'zip'))
  assert.equal(files.size, 4)
  assert.deepEqual(files.get('mix.webm'), mix)
  const timing = JSON.parse(files.get('timing.json'))
  assert.equal(timing.files.length, 3)
  assert.equal(timing.gaps.length, 1)
  assert.ok(timing.gaps[0].durationMs >= 1200)
  assert.match(await host.innerText('.take-warning:visible'), /Missing audio/)
  assert.ok(timing.durationMs > 5800)
  const decoded = []
  for (const { name } of timing.files) {
    const data = files.get(name)
    const result = await host.evaluate(async content => {
      const ctx = new OfflineAudioContext(1, 48000, 48000)
      const bytes = Uint8Array.from(atob(content), c => c.charCodeAt(0))
      const player = new Audio()
      const url = URL.createObjectURL(new Blob([bytes], { type: 'audio/webm' }))
      player.src = url
      await new Promise((resolve, reject) => { player.onloadedmetadata = resolve; player.onerror = reject })
      const metadata = player.duration
      URL.revokeObjectURL(url)
      const buffer = await ctx.decodeAudioData(bytes.buffer)
      const pcm = buffer.getChannelData(0)
      const peak = (from, to) => pcm.subarray(48000 * from, 48000 * to).reduce((p, n) => Math.max(p, Math.abs(n)), 0)
      return { metadata, channels:buffer.numberOfChannels, duration:buffer.duration, early:peak(.2, 2), middle:peak(3, 5) }
    }, data.toString('base64'))
    console.log(name, data.length, result)
    assert.equal(result.channels, 1)
    assert.ok(Math.abs(result.metadata - timing.durationMs / 1000) < .45)
    assert.ok(Math.abs(result.duration - timing.durationMs / 1000) < .45)
    decoded.push(result)
  }
  assert.ok(decoded[0].early > .001 && decoded[0].middle > .001)
  assert.ok(decoded[1].early < .001 && decoded[1].middle > .001)
  assert.ok(decoded[2].early > .001 && decoded[2].middle < .001)
  await preview.evaluate(async el => { window.preview = el; el.muted = true; await el.play() })
  await host.keyboard.press('Escape')
  await host.waitForFunction(() => window.preview.paused && !window.preview.hasAttribute('src'))
  await host.click('#mic-button')
  assert.equal(await host.evaluate(async () => (await (await import('./recording-recovery.js')).listRecoveries()).length), 0)
  // Simulate little quota without filling the profile. The local warning
  // must never change the recording or appear on another participant.
  await host.evaluate(() => {
    navigator.storage.estimate = async () => ({ usage: 999000, quota: 1000000 })
  })
  await start(host, guest, true)
  await guest.click('#record-dismiss')
  await host.waitForSelector('#record-bar[data-phase=live]')
  await host.click('#record-open[data-recording]')
  await host.click('#record-browse')
  await host.waitForSelector('#recordings-list .recording-player')
  assert.ok(await host.isHidden('#record-new'))
  await host.keyboard.press('Escape')
  assert.ok(await host.isVisible('#record-bar[data-phase=live]'))
  const remote = guest.locator('.tile:not(.tile-self, .tile-screen)')
  await remote.locator('.tile-fullscreen').click()
  await remote.locator('#record-bar').click()
  await guest.waitForSelector('#record-stop')
  assert.equal(await guest.getAttribute('#record-details', 'aria-describedby'), 'record-description')
  await guest.click('#record-details [data-close=record-details].button-secondary')
  await remote.locator('.tile-fullscreen').evaluate(el => el.click())
  await guest.waitForSelector('body.meeting-fullscreen-active', { state: 'detached' })
  await guest.waitForSelector('.topbar #record-bar')
  await host.click('#fullscreen-call')
  await host.waitForSelector('#call > #record-bar')
  assert.equal(await host.isVisible('.topbar'), false)
  assert.equal(await host.locator('#record-bar').evaluate(el => getComputedStyle(el).position), 'fixed')
  await host.click('#fullscreen-call')
  await host.waitForSelector('.topbar #record-bar')
  const late = await joinLate()
  const joinedAt = Date.now()
  // A late participant may still be outside the call when the recording
  // is already running. Time admission and notice delivery separately.
  try {
    await late.waitForSelector('#call:not([hidden])', { timeout: 45000 })
    const admitted = Date.now()
    await late.waitForSelector('#record-notice', { timeout: 15000 })
    console.log({ admissionMs: admitted - joinedAt, recordingNoticeMs: Date.now() - admitted })
  } catch (error) {
    console.error('Late join failed', await late.evaluate(() => ({
      inCall: !document.querySelector('#call').hidden, hidden: document.hidden,
      recording: !document.querySelector('#record-bar').hidden,
      connected: window.pcs.filter(pc => pc.connectionState === 'connected').length,
      peers: document.querySelectorAll('.tile:not(.tile-self)').length,
    })))
    throw error
  }
  assert.match(await late.innerText('#record-who'), /Alex is recording audio/)
  assert.equal(await late.isVisible('#record-leave'), true)
  await late.waitForTimeout(750)
  for (const page of [host, guest, late]) await page.waitForSelector('#record-bar[data-phase=live]')
  await host.waitForSelector('#record-warning')
  await host.click('#record-bar')
  await host.waitForSelector('#record-pressure')
  assert.match(await host.textContent('#record-pressure'), /storage is low/)
  assert.ok(await guest.isHidden('#record-warning'))
  await host.keyboard.press('Escape')
  await host.evaluate(() => { delete navigator.storage.estimate })
  await host.waitForTimeout(1600)
}

export async function afterRecording(host) {
  await host.waitForSelector('#post-call')
  await host.waitForSelector('#post-call #entry-recordings [data-storage=local]')
  assert.match(await host.innerText('#entry-recording-meta'), /Mic tracks \(3\)/)
  assert.equal(await host.innerText('#entry-recording-count'), '(2)')
  if (!await host.isVisible('#recordings-dialog')) await host.click('#entry-recordings')
  await host.waitForSelector('#recordings-list section:nth-child(2)')
  assert.equal(await host.locator('#recordings-list [data-storage=local]').count(), 1)
  assert.equal(await host.locator('#recordings-list [data-storage=tab]').count(), 1)
  assert.ok((await save(host, 'mix')).length > 1000)
  const zip = await save(host, 'zip')
  const files = unzip(zip)
  const timing = JSON.parse(files.get('timing.json'))
  assert.equal(files.size, 5)
  assert.deepEqual(timing.gaps, [])
  assert.ok(timing.files.find(file => file.name.includes('Late arrival')).offsetMs > 0)
  console.log('Fullscreen stop, third participant notice and uninterrupted timing passed.')
  const saved = () => host.evaluate(async () => (await (await import('./recording-recovery.js')).listRecoveries()).length)
  assert.equal(await saved(), 1)
  await checkServices(host)
  for (let n = 2; n; n--) {
    await host.locator('[data-record=delete]').first().click()
    await host.click('[data-record=confirm]')
  }
  await host.waitForSelector('.topbar-options #entry-recordings')
  assert.equal(await host.textContent('#entry-recording-count'), '')
  assert.equal(await saved(), 0)
  await checkImport(host, zip)
  await checkArchiveWorker(host)
  console.log('Recording notices, mono tracks, mute, ZIP, meeting end and cleanup passed.')
}

async function checkArchiveWorker(host) {
  const verified = await host.evaluate(async () => {
    const { recordingFiles } = await import('./recording-files.js')
    const { openRecording } = await import('./recording-import.js')
    const blob = new Blob([Uint8Array.of(26, 69, 223, 163), new Uint8Array(3 * 1024 ** 2)], { type: 'audio/webm' })
    const take = recordingFiles([{ blob, offsetMs: 0 }, { blob, offsetMs: 50, label: 'Mic' }], 7000, [])
    const results = []
    const Native = window.Worker
    let closed = 0
    window.Worker = class extends Native {
      terminate() { super.terminate(); closed++ }
    }
    try {
      const zip = await take.archive()
      const opened = await openRecording(zip)
      if (opened.mix.blob.size !== blob.size || opened.microphones[0].offsetMs !== 50) throw Error('Incorrect archive')
      for (const action of [opt => take.archive(opt), opt => openRecording(zip, opt)]) {
        const stop = new AbortController()
        try { await action({ signal: stop.signal, progress: () => stop.abort() }) }
        catch (error) { results.push(error.name) }
      }
      // A platform without dedicated workers still supports ZIP downloads.
      window.Worker = undefined
      if ((await take.archive()).size !== zip.size) throw Error('Missing fallback')
    } finally { window.Worker = Native }
    return { closed, results }
  })
  assert.deepEqual(verified, { closed: 4, results: ['AbortError', 'AbortError'] })
  console.log('Large ZIP worker, cancellation, termination and fallback passed.')
}

async function checkImport(host, zip) {
  await host.click('#entry-settings')
  await host.click('#additional-settings-tab')
  await host.click('#settings-recordings')
  assert.equal(await host.isVisible('#record-empty'), true)
  const file = { name: 'room-to-meet-2026-12-22T15-36-48-tracks.zip', mimeType: 'application/zip', buffer: zip }
  const broken = Buffer.from(zip)
  broken[100] ^= 1
  await host.setInputFiles('#record-file', { ...file, buffer: broken })
  await host.waitForSelector('#record-error:not(:empty)')
  assert.equal(await host.locator('#recordings-list section').count(), 0)
  await host.setInputFiles('#record-file', file)
  await host.waitForSelector('#recordings-list .recording-player')
  assert.equal(await host.isVisible('#record-unsaved'), false)
  assert.equal(await host.isVisible('[data-record=zip]'), false)
  assert.equal(await host.locator('#recordings-list select option').count(), 4)
  assert.match(await host.innerText('#recordings-list select'), /Late arrival/)
  assert.deepEqual(await save(host, 'mix'), unzip(zip).get('mix.webm'))
  await host.click('[data-record=delete]')
  await host.click('[data-record=cancel]')
  await host.click('[data-record=delete]')
  await host.click('[data-record=confirm]')
  await host.waitForSelector('#recordings-dialog', { state: 'hidden' })
  await host.keyboard.press('Escape')
  console.log('Verified local ZIP playback, damage detection, mix extraction and removal.')
}

// The surrounding harness aborts every non-local request. Stub both cloud
// providers here so these tests never spend credits or send audio off-device.
async function checkServices(page) {
  const calls = []
  const fake = { openai: 'sk-' + 'a'.repeat(24), openrouter: 'sk-or-v1-' + 'b'.repeat(24) }
  let rejected = false, release
  const pending = new Promise(resolve => { release = resolve })
  await page.route(/^https:\/\/(api\.openai\.com|openrouter\.ai)\//, async route => {
    const req = route.request()
    const url = new URL(req.url())
    const provider = url.hostname === 'api.openai.com' ? 'openai' : 'openrouter'
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type' }
    if (req.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 })
    const audio = url.pathname.endsWith('/audio/transcriptions')
    const data = req.postDataBuffer()
    calls.push({ provider, audio, path: url.pathname, key: req.headers().authorization, data })
    let json, status = 200
    if (audio) {
      if (!rejected && calls.length === 2) {
        status = 401
        rejected = true
        await pending
        json = { error: { message: 'Do not reveal this error or API key.' } }
      } else {
        json = provider === 'openai' ? { text: 'First <b>sample</b> & review.' } :
          { text: 'A second sample.', segments: [{ start: 0.1, end: 0.9, text: 'A second sample.' }] }
      }
    } else {
      const text = JSON.stringify({
        language: 'en', decisions: [], questions: [], actions: [],
        overview: [{ time: '00:00:00', text: provider === 'openai' ? 'OpenAI notes' : 'OpenRouter notes' }],
      })
      json = provider === 'openai' ?
        { output: [{ type: 'message', content: [{ type: 'output_text', text }] }] } :
        { choices: [{ message: { content: text } }] }
    }
    return route.fulfill({ headers, status, json })
  })

  async function exported(selector) {
    const [download] = await Promise.all([page.waitForEvent('download'), page.click(selector)])
    return readFile(await download.path(), 'utf8')
  }

  const open = page.locator('[data-record=notes]')
  await open.last().click()
  assert.equal(await page.isEnabled('#transcribe'), false)
  await page.click('#estimate')
  await page.waitForSelector('#estimate-result')
  const estimate = await page.innerText('#estimate-duration')
  assert.match(estimate, /across [2-9] clips/)
  assert.match(await page.innerText('#estimate-cost'), /USD/)
  assert.equal(calls.length, 0)
  await page.click('#transcript-settings')
  assert.equal(await page.inputValue('#ai-provider'), 'openai')
  await page.fill('#ai-key', fake.openrouter)
  await page.click('#ai-save')
  assert.match(await page.innerText('#ai-key-error'), /valid API key/)
  await page.fill('#ai-key', fake.openai)
  await page.click('#ai-save')
  await page.waitForSelector('#transcribe:enabled')
  assert.equal(calls.length, 0)
  await page.click('#transcribe')
  await page.waitForFunction(() => document.querySelector('#transcript-progress').value > 0)
  assert.equal(await page.isVisible('#transcript-background'), true)
  assert.equal(await page.isVisible('#transcript-sent'), true)
  await page.keyboard.press('Escape')
  await page.waitForSelector('#recordings-list progress:visible')
  await open.last().click()
  await page.waitForSelector('#transcript-stop')
  release()
  await page.waitForSelector('#transcript-error:not(:empty)')
  assert.match(await page.innerText('#transcript-error'), /Check your API key/)
  assert.equal(await page.isVisible('#transcript-partial'), true)
  assert.equal(await page.isChecked('#parallel-clips'), false)
  assert.equal(await page.locator('#transcript-cues b').count(), 0)
  assert.equal(await page.innerText('#transcribe'), 'Resume and summarize')
  assert.notEqual(await page.innerText('#estimate-duration'), estimate)
  await page.click('#transcribe')
  await page.waitForSelector('#summary-download')
  assert.ok(await page.isHidden('#transcript-reader'))
  await page.click('#transcript-review')
  assert.ok(await page.isVisible('#transcript-reader .recording-player'))
  assert.equal(await page.isVisible('#transcript-partial'), false)
  await page.fill('#transcript-search', 'no match here')
  await page.waitForSelector('#transcript-no-match')
  await page.fill('#transcript-search', 'aLeX')
  assert.equal(await page.locator('#transcript-cues p:visible').count(), 1)
  await page.locator('#transcript-audio').evaluate(el => { el.muted = true })
  await page.click('#transcript-cues [data-cue]:visible')
  await page.waitForFunction(() => {
    const audio = document.querySelector('#transcript-audio')
    const stamp = Number(document.querySelector('#transcript-cues p:not([hidden]) button').dataset.cue)
    return !audio.paused && stamp > 1000 && audio.currentTime >= stamp / 1000
  })
  const mixUrl = await page.getAttribute('#transcript-audio', 'src')
  await page.check('#mic-only')
  await page.click('#transcript-cues [data-cue]:visible')
  await page.waitForFunction(() => !document.querySelector('#transcript-audio').paused)
  assert.notEqual(await page.getAttribute('#transcript-audio', 'src'), mixUrl)
  assert.match(await page.innerText('#transcript-listen'), /Alex/)
  await page.uncheck('#mic-only')
  assert.equal(await page.getAttribute('#transcript-audio', 'aria-label'), 'Meeting mix')
  const srt = await exported('#transcript-srt')
  assert.match(srt, /^1\r\n00:00:00,\d{3} --> /)
  assert.match(srt, /Guest: First &lt;b&gt;sample/)
  assert.match(srt, /Alex: First/)
  assert.ok(srt.indexOf('Guest:') < srt.indexOf('Alex:'))
  assert.equal(await page.locator('#transcript-vtt, #transcript-text, #summary-markdown').count(), 0)
  const text = JSON.parse(calls.at(-1).data).input
  assert.match(text, /Guest: First <b>sample/)
  await page.click('#transcript-copy')
  await page.waitForFunction(text => window.copied === text, text)
  assert.ok(calls.slice(0, -1).every(call => call.audio && call.data.includes('gpt-transcribe') &&
    call.data.includes('RIFF') && !call.data.includes('Alex') && !call.data.includes('Guest')))
  assert.equal(calls.length, text.trim().split('\n').length + 2)
  const expected = 'Overview\n- OpenAI notes' + (text.startsWith('[00:00:00]') ? ' [00:00:00]' : '')
  assert.equal(await exported('#summary-download'), expected)
  await page.click('#summary-copy')
  await page.waitForFunction(value => window.copied === value, expected)
  assert.equal(JSON.parse(calls.at(-1).data).input, text)
  assert.equal(calls.at(-1).path, '/v1/responses')
  await page.keyboard.press('Escape')

  await page.waitForFunction(() => !document.querySelector('#transcript-audio').hasAttribute('src'))
  await open.first().click()
  assert.equal(await page.inputValue('#transcript-search'), '')
  await page.click('#transcript-settings')
  assert.equal(await page.inputValue('#ai-key'), '')
  assert.ok(await page.isVisible('#ai-forget'))
  await page.selectOption('#ai-provider', 'openrouter')
  await page.check('#ai-temporary')
  assert.equal(await page.isVisible('#ai-storage'), false)
  await page.fill('#ai-key', fake.openrouter)
  await page.click('#ai-save')
  await page.waitForFunction(() => document.querySelector('#transcript-provider').textContent.includes('OpenRouter'))
  assert.equal(await page.evaluate(() => localStorage.getItem('ps-web-tools-meeting-ai-openrouter')), null)
  await page.click('#estimate')
  await page.waitForSelector('#estimate-result')
  assert.equal(await page.isVisible('#estimate-cost'), false)
  assert.match(await page.innerText('#estimate-details'), /rates/)
  await page.click('#transcribe')
  await page.waitForSelector('#summary-download')
  await page.click('#transcript-review')
  assert.match(await page.innerText('#transcript-cues'), /second sample/)
  const payload = JSON.parse(calls.at(-2).data)
  assert.equal(payload.input_audio.format, 'wav')
  assert.equal(Buffer.from(payload.input_audio.data, 'base64').toString('ascii', 0, 4), 'RIFF')
  assert.match(await exported('#summary-download'), /^Overview\n- OpenRouter notes/)
  assert.equal(calls.at(-1).path, '/api/v1/chat/completions')
  for (const call of calls) assert.equal(call.key, 'Bearer ' + fake[call.provider])
  await page.click('#summary-again')
  await page.click('#transcript-settings')
  await page.click('#ai-forget')
  await page.selectOption('#ai-provider', 'openai')
  await page.click('#ai-forget')
  assert.equal(await page.evaluate(() => Object.values(localStorage).some(value => value.startsWith('sk-'))), false)
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  console.log('Verified both service adapters, retry, speaker order, captions, summaries and key removal with mock responses.')
}
