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
  const profile = process.env.RECORDING_PROFILE === '1' && await browser.newBrowserCDPSession()
  async function sampleCPU() {
    if (!profile) return
    const { processInfo } = await profile.send('SystemInfo.getProcessInfo')
    return new Map(processInfo.map(({ id, cpuTime }) => [id, cpuTime]))
  }
  const context = await browser.newContext({ serviceWorkers: 'block' })
  const page = await context.newPage()
  const origin = 'http://127.0.0.1:4173/'
  await page.context().route('**/*', route => {
    const url = route.request().url()
    if (url === origin) return route.fulfill({ contentType: 'text/html', body: '<button>Start</button>' })
    for (const file of ['recording-audio.js', 'recording-recovery.js', 'recording-files.js', 'recording-worker.js', 'recording-import.js']) {
      if (url === origin + file) return route.fulfill({ path: fileURLToPath(new URL('../' + file, import.meta.url)) })
    }
    return route.abort()
  })
  page.on('console', entry => console.log(entry.text()))
  await page.goto(origin)
  await page.click('button')
  const archive = process.env.RECORDING_ARCHIVE
  const recovery = process.env.RECORDING_RECOVERY === '1'
  const receiver = recovery ? await page.context().newPage() : page
  const downloaded = archive && receiver.waitForEvent('download', { timeout: 0 })
  console.log({ version: browser.version(), seconds, started: new Date() })
  let startCPU, activeCPU
  if (profile) {
    await page.exposeFunction('measureCPU', async () => {
      const current = await sampleCPU()
      if (!startCPU) { startCPU = current; return }
      activeCPU = 0
      for (const [id, time] of current) {
        if (startCPU.has(id)) activeCPU += Math.max(0, time - startCPU.get(id))
      }
    })
  }
  let result = await page.evaluate(async ({ seconds, sample, save, recovery }) => {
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
    const rec = createAudioRecording(() => { interrupted = true }, {
      recovery, onRecoveryError() { interrupted = true },
    })
    await rec.ready
    await window.measureCPU?.()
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
    await window.measureCPU?.()
    if (recovery) {
      const { listRecoveries } = await import('./recording-recovery.js')
      const active = await listRecoveries()
      return { interrupted, elapsedMs: end - start, swaps, audioBytes: bytes, chunks, maxInterval, visible: active.length }
    }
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
  }, { sample: sample.toString('base64'), seconds, save: !!archive, recovery })
  if (recovery) {
    assert.equal(result.interrupted, false)
    assert.equal(result.visible, 0)
    // Drop the writer without calling finish. Recover only the checkpoints
    // committed to disk at the time the recording tab disappeared.
    await page.close({ runBeforeUnload: false })
    await receiver.goto(origin)
    const restored = await receiver.evaluate(async save => {
      const { listRecoveries, recoverRecording, deleteRecovery } = await import('./recording-recovery.js')
      const start = performance.now()
      const [take] = await listRecoveries()
      const { files, interrupted } = await recoverRecording(take.id)
      const readMs = performance.now() - start
      const zip = await files.archive()
      const exportMs = performance.now() - start - readMs
      if (save) {
        const link = document.createElement('a')
        link.href = URL.createObjectURL(zip)
        link.download = 'recovered.zip'
        link.click()
      }
      await deleteRecovery(take.id)
      return { failed: !interrupted, deleted: !(await listRecoveries()).length, readMs, exportMs,
        durationMs: files.durationMs, count: files.count, zipBytes: zip.size, storedBytes: take.bytes,
        offsets: files.microphones.map(row => row.offsetMs) }
    }, !!archive)
    result = { ...result, ...restored }
    assert.ok(result.deleted)
    assert.ok(result.storedBytes > 0 && result.storedBytes <= result.audioBytes)
  }
  if (profile) console.log(JSON.stringify({ recovery, cpuSeconds: activeCPU,
    percentOfCore: activeCPU * 100000 / result.elapsedMs, seconds }))
  console.log(JSON.stringify(result))
  if (downloaded) await (await downloaded).saveAs(archive)
  assert.equal(result.failed || result.interrupted, false)
  assert.equal(result.count, 5)
  assert.ok(result.audioBytes > 0 && result.zipBytes > (result.storedBytes || result.audioBytes))
  assert.ok(result.offsets.at(-1) >= Math.min(60, seconds / 4) * 1000 - 300)
} finally { await browser.close() }
