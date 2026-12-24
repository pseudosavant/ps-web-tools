// Use an explicitly provided local speech sample. No device access, playback,
// signaling, external requests or cloud services. Times are wall-clock seconds.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const seconds = Number(process.env.RECORDING_SECONDS || 90)
assert.ok(Number.isInteger(seconds) && seconds >= 30)
assert.ok(process.env.RECORDING_SAMPLE, 'Set RECORDING_SAMPLE to a local speech recording.')
const sample = await readFile(process.env.RECORDING_SAMPLE)
assert.ok(sample.length <= 5_000_000)
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined })
try {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  const origin = 'http://127.0.0.1:4173/'
  await page.route('**/*', route => {
    const url = route.request().url()
    if (url === origin) return route.fulfill({ contentType: 'text/html', body: '<button>Start</button>' })
    for (const file of ['recording-audio.js', 'recording-files.js', 'recording-worker.js', 'recording-import.js']) {
      if (url === origin + file) return route.fulfill({ path: fileURLToPath(new URL('../' + file, import.meta.url)) })
    }
    return route.abort()
  })
  page.on('console', entry => console.log(entry.text()))
  await page.goto(origin)
  await page.click('button')
  const archive = process.env.RECORDING_ARCHIVE
  const downloaded = archive && page.waitForEvent('download', { timeout: 0 })
  console.log({ version: browser.version(), seconds, started: new Date() })
  const result = await page.evaluate(async ({ seconds, sample, save }) => {
    const { createAudioRecording } = await import('./recording-audio.js')
    const source = new AudioContext()
    await source.resume()
    const buffer = await source.decodeAudioData(Uint8Array.from(atob(sample), c => c.charCodeAt(0)).buffer)
    const people = Array.from({ length: 5 }, (_, i) => ({ name: 'Voice ' + i, userId: i, peerId: i }))
    const remote = new Map()
    function connect(i) {
      remote.get(i)?.player.stop()
      const dest = source.createMediaStreamDestination()
      dest.channelCount = 1
      const player = source.createBufferSource()
      player.buffer = buffer
      player.loop = true
      player.connect(dest)
      player.start(0, (i * 3) % buffer.duration)
      remote.set(i, { player, microphoneOn: true, audio: { stream: dest.stream } })
    }
    people.forEach(p => connect(p.userId))
    let bytes = 0, chunks = 0, maxInterval = 0, interrupted = false
    window.MediaRecorder = class extends MediaRecorder {
      constructor(...args) {
        super(...args)
        let previous = performance.now()
        this.addEventListener('dataavailable', event => {
          const now = performance.now()
          bytes += event.data.size
          chunks++
          maxInterval = Math.max(maxInterval, now - previous)
          previous = now
        })
      }
    }
    const rec = createAudioRecording(() => { interrupted = true })
    await rec.ready
    const start = performance.now()
    let lastReport = -600, lastSwap = 0, swaps = 0
    const delay = ms => new Promise(resolve => setTimeout(resolve, ms))
    while (!interrupted) {
      const elapsed = (performance.now() - start) / 1000
      if (elapsed >= seconds) break
      // The fifth mic joins late. Alternate speakers with short overlaps,
      // disconnect one remote periodically and replace a live input.
      const tick = Math.floor(elapsed)
      if (tick - lastSwap >= 90) {
        connect((++swaps) % people.length)
        lastSwap = tick
      }
      const arrived = elapsed >= Math.min(60, seconds / 4)
      const active = Math.floor(elapsed / 6) % (arrived ? 5 : 4)
      for (const [i, data] of remote) data.microphoneOn = i === active || tick % 60 >= 55
      const present = people.filter(p => (arrived || p.userId !== 4) && (p.userId !== 1 || tick % 75 < 63))
      rec.update(present, { remote })
      if (tick - lastReport >= 300 || lastReport === 0 && tick >= 10) {
        lastReport = tick
        console.log(JSON.stringify({ tick, audioMs: rec.elapsed(), bytes, chunks, swaps,
          maxInterval: Math.round(maxInterval), jsHeap: performance.memory?.usedJSHeapSize }))
      }
      await delay(Math.min(995, 1000 * (seconds - elapsed)))
    }
    const end = performance.now()
    const { files, failed } = await rec.finish()
    await source.close()
    const zip = await files.archive()
    const exportMs = performance.now() - end
    if (save) {
      const link = document.createElement('a')
      link.href = URL.createObjectURL(zip)
      link.download = 'recording-soak.zip'
      link.click()
    }
    return { failed, interrupted, elapsedMs: end - start, durationMs: files.durationMs, swaps,
      count: files.count, audioBytes: bytes, chunks, maxInterval, exportMs, zipBytes: zip.size,
      offsets: files.microphones.map(row => row.offsetMs) }
  }, { sample: sample.toString('base64'), seconds, save: !!archive })
  console.log(JSON.stringify(result))
  if (downloaded) await (await downloaded).saveAs(archive)
  assert.equal(result.failed || result.interrupted, false)
  assert.equal(result.count, 5)
  assert.ok(result.audioBytes > 0 && result.zipBytes > result.audioBytes)
  assert.ok(result.offsets.at(-1) >= Math.min(60, seconds / 4) * 1000 - 300)
} finally { await browser.close() }
