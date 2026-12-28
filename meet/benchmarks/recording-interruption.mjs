// Exercise the native recorder and real Web Audio suspension with one
// explicitly supplied local speech sample. No devices, playback or uploads.
// Lifecycle events are simulated. This does not emulate a phone OS lock.
// Set RECORDING_CONTAINER=mp4 to exercise native AAC when supported.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const playwright = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const engine = process.env.RECORDING_BROWSER || 'chromium'
assert.ok(['chromium', 'firefox', 'webkit'].includes(engine))
assert.ok(process.env.RECORDING_SAMPLE, 'Set RECORDING_SAMPLE to a short speech recording.')
const sample = await readFile(process.env.RECORDING_SAMPLE)
assert.ok(sample.length <= 5_000_000)
const browser = await playwright[engine].launch({
  executablePath: engine === 'chromium' ? process.env.CHROME_PATH || undefined : undefined,
})
try {
  const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 390, height: 780 } })
  const home = 'http://127.0.0.1:4173/'
  const modules = ['invite.js', 'recording-audio.js', 'recording-files.js', 'resources.js', 'recording-import.js',
    'recording-worker.js', 'recording-recovery.js', 'recording-session.js']
  await page.route('**/*', route => {
    const url = route.request().url()
    if (url === home) return route.fulfill({ contentType: 'text/html', body: '<button>Start</button>' })
    const module = modules.find(file => url === home + file)
    if (!module) return route.abort()
    return route.fulfill({ path: fileURLToPath(new URL('../' + module, import.meta.url)) })
  })
  await page.goto(home)
  const missing = await page.evaluate(() => [
    'AudioContext', 'MediaRecorder', 'IDBDatabase',
  ].filter(key => !globalThis[key]))
  assert.ok(!missing.length, 'This browser build lacks ' + missing.join(', '))
  await page.click('button')
  const result = await page.evaluate(async ({ sample, mp4 }) => {
    const { createRecordingSession } = await import('./recording-session.js')
    const { openRecording } = await import('./recording-import.js')
    const { recoverRecording, deleteRecovery } = await import('./recording-recovery.js')
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
    async function until(ok) {
      const limit = performance.now() + 6000
      while (!ok()) {
        if (performance.now() > limit) throw Error('Missing recording transition')
        await sleep(10)
      }
    }
    if (mp4) {
      const supports = MediaRecorder.isTypeSupported.bind(MediaRecorder)
      MediaRecorder.isTypeSupported = type => type.startsWith('audio/mp4') && supports(type)
    }
    const source = new AudioContext()
    await source.resume()
    const audio = await source.decodeAudioData(Uint8Array.from(atob(sample), c => c.charCodeAt(0)).buffer)
    function microphone() {
      const dest = source.createMediaStreamDestination()
      const player = source.createBufferSource()
      player.buffer = audio
      player.loop = true
      player.connect(dest)
      player.start()
      return dest.stream
    }
    let recorder, result
    window.AudioContext = class extends AudioContext {
      constructor() { super(); recorder = this }
    }
    const local = { audio: microphone() }
    const remote = { audio: { stream: microphone() }, microphoneOn: true }
    const state = { phase: 'active', sessionId: 'test', isOrganizer: true, participants: [
      { isSelf: true, name: 'Host', userId: 'a' },
      { name: 'Guest', userId: 'b', peerId: 'guest', connected: true },
    ] }
    const media = { local, localMicrophoneOn: true, remote: new Map([['guest', remote]]) }
    let notice, flushes = 0
    const original = MediaRecorder.prototype.requestData
    MediaRecorder.prototype.requestData = function () { flushes++; return original.call(this) }
    const writers = new Set()
    const transaction = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function (...args) {
      if (args[1] === 'readwrite') writers.add(this)
      return transaction.apply(this, args)
    }
    const session = createRecordingSession({
      getState: () => state, getMedia: () => media,
      send(_, packet) { if (packet.type === 'live') notice = packet.id },
      changed() {}, finished(finished) { result = finished },
    })
    const acknowledge = id => session.receive({ id, type: 'shown' }, 'guest')
    session.begin({ recovery: true })
    await until(() => session.status()?.phase === 'live')
    const initial = notice
    acknowledge(initial)
    await sleep(1800)
    const at = () => session.status().elapsed
    const suspended = () => session.status().interrupted
    await recorder.suspend()
    await until(suspended)
    const paused = at()
    await sleep(450)
    if (paused !== at()) throw Error('Clock advanced while paused')
    session.resume()
    await until(() => !suspended())
    if (notice === initial) throw Error('Old receipt still current')
    acknowledge(initial)
    const fresh = notice
    await sleep(1400)
    const mutedEnd = at()
    acknowledge(fresh)
    await sleep(1500)
    // Simulate the OS reclaiming an idle connection to the recovery store.
    await until(() => writers.size > 0)
    for (const db of writers) db.close()
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    document.dispatchEvent(new Event('visibilitychange'))
    document.dispatchEvent(new Event('freeze'))
    const frozenAt = at()
    await sleep(1400)
    session.resume()
    if (!suspended() || at() !== frozenAt) throw Error('Background freeze did not hold')
    local.audio.getAudioTracks()[0].stop()
    local.audio = microphone()
    delete document.hidden
    document.dispatchEvent(new Event('resume'))
    await until(() => !suspended())
    if (notice === fresh) throw Error('Stale receipt after returning')
    const recoveredAt = at()
    acknowledge(notice)
    // Withhold further sync ticks and receipts. The audio-thread cutoff
    // must silence only the remote source after the receipt lease expires.
    await sleep(17900)
    session.stop()
    const { files, recoveryId, failed, interrupted } = await result
    const writerCount = writers.size
    IDBDatabase.prototype.transaction = transaction
    const saved = await recoverRecording(recoveryId)
    const zip = await files.archive()
    const opened = await openRecording(zip)
    const digest = async blob => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].join(',')
    const same = await digest(zip) === await digest(await saved.files.archive())
    await deleteRecovery(recoveryId)
    const decoded = await Promise.all([opened.mix, ...opened.microphones].map(async row =>
      source.decodeAudioData(await row.blob.arrayBuffer())))
    function peak(track, from, to) {
      const samples = decoded[track]
      const offset = opened.microphones[track - 1].offsetMs
      const data = samples.getChannelData(0).subarray(
        Math.max(0, Math.round((from - offset) * samples.sampleRate / 1000)),
        Math.round((to - offset) * samples.sampleRate / 1000))
      if (!data.length) throw Error('Empty verification window')
      return data.reduce((p, v) => Math.max(p, Math.abs(v)), 0)
    }
    await source.close()
    return { format: files.mix.blob.type, failed, interrupted, same, flushes, writerCount,
      durationMs: files.durationMs, gaps: files.gaps,
      reopenedGaps: opened.gaps, savedGaps: saved.files.gaps, savedInterrupted: saved.interrupted,
      endpoints: decoded.map((buf, i) => Math.round(buf.duration * 1000) + (i ? opened.microphones[i - 1].offsetMs : 0)),
      remoteBefore: peak(2, 300, paused - 200), stale: peak(2, paused + 250, mutedEnd - 200),
      renewed: peak(2, mutedEnd + 250, frozenAt - 200), afterFreeze: peak(2, recoveredAt + 300, recoveredAt + 2200),
      replacedLocal: peak(1, recoveredAt + 300, recoveredAt + 2200),
      expired: peak(2, recoveredAt + 16400, recoveredAt + 17400),
      unaffected: peak(1, recoveredAt + 16400, recoveredAt + 17400) }
  }, { sample: sample.toString('base64'), mp4: process.env.RECORDING_CONTAINER === 'mp4' })
  console.log(JSON.stringify({ browser: browser.version(), ...result }))
  assert.equal(result.failed, false)
  assert.equal(result.writerCount, 2)
  assert.ok(result.interrupted && result.same && result.savedInterrupted)
  assert.equal(result.gaps.length, 2)
  assert.deepEqual(result.gaps, result.reopenedGaps)
  assert.deepEqual(result.gaps, result.savedGaps)
  assert.ok(result.gaps[0].durationMs >= 400 && result.gaps[1].durationMs >= 1300)
  assert.ok(result.endpoints.every(ms => Math.abs(ms - result.durationMs) < 450))
  assert.ok(result.flushes >= 3)
  assert.ok(result.remoteBefore > .001 && result.renewed > .001 && result.afterFreeze > .001)
  assert.ok(result.replacedLocal > .001 && result.unaffected > .001)
  assert.ok(result.stale < .001 && result.expired < .001)
} finally { await browser.close() }
