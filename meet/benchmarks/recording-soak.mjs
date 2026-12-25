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
// Do not silently wait forever if a browser loses the recording tab.
const deadline = setTimeout(() => {
  console.error('Recording benchmark exceeded the capture window by five minutes.')
  void browser.close()
}, (seconds + 300) * 1000)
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
  const interruptEvery = Number(process.env.RECORDING_INTERRUPT_INTERVAL || 0)
  assert.ok(!interruptEvery || (Number.isInteger(interruptEvery) && interruptEvery >= 10))
  const recovery = process.env.RECORDING_RECOVERY === '1'
  let downloaded
  const listen = tab => tab.once('download', item => { downloaded = item })
  if (archive && !recovery) listen(page)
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
  let result = await page.evaluate(async ({ seconds, sample, save, recovery, interruptEvery }) => {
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
    let capture, held = false, interruptions = 0, resumed = 0, lastPause = 0
    if (interruptEvery) {
      window.AudioContext = class extends AudioContext {
        constructor(...args) { super(...args); capture = this }
      }
    }
    const rec = createAudioRecording(() => { interrupted = true }, {
      recovery, onRecoveryError() { interrupted = true },
      onInterruption(paused) {
        held = paused
        if (paused) interruptions++
        else resumed++
      },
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
      // Alternate a frozen document, an audio device interruption, and both.
      // The source clock keeps running as it would on other participants' devices.
      if (interruptEvery && tick - lastPause >= interruptEvery && tick + 6 < seconds) {
        lastPause = tick
        const mode = interruptions % 3
        if (mode !== 1) document.dispatchEvent(new Event('freeze'))
        if (mode !== 0) await capture.suspend()
        await delay(mode === 1 ? 1350 : 2200)
        if (mode !== 1) document.dispatchEvent(new Event('resume'))
        if (mode === 2) rec.resume()
        for (let i = 0; i < 35 && held; i++) await delay(100)
        if (held) throw Error('Recording failed to resume')
      }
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
      return { interrupted, interruptions, resumed, elapsedMs: end - start, swaps, audioBytes: bytes, chunks, maxInterval, visible: active.length }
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
    return { failed, interrupted, interruptions, resumed, gaps: files.gaps, elapsedMs: end - start, durationMs: files.durationMs, swaps,
      count: files.count, audioBytes: bytes, chunks, maxInterval, exportMs, zipBytes: zip.size,
      offsets: files.microphones.map(row => row.offsetMs) }
  }, { sample: sample.toString('base64'), seconds, save: !!archive, recovery, interruptEvery })
  if (recovery) {
    assert.equal(result.interrupted, false)
    assert.equal(result.visible, 0)
    // Drop the writer without calling finish. Recover only the checkpoints
    // committed to disk at the time the recording tab disappeared.
    console.log('Capture complete', JSON.stringify(result))
    const receiver = await context.newPage()
    receiver.on('console', entry => console.log(entry.text()))
    if (archive) listen(receiver)
    await page.close({ runBeforeUnload: false })
    console.log('Writer closed')
    await receiver.goto(origin)
    const restored = await receiver.evaluate(async save => {
      const { listRecoveries, recoverRecording, deleteRecovery } = await import('./recording-recovery.js')
      const start = performance.now()
      const [take] = await listRecoveries()
      console.log('Checkpoint bytes', take?.bytes)
      const { files, interrupted } = await recoverRecording(take.id)
      console.log('Reconstructed recording', files.durationMs)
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
      return { failed: !interrupted, gaps: files.gaps, deleted: !(await listRecoveries()).length, readMs, exportMs,
        durationMs: files.durationMs, count: files.count, zipBytes: zip.size, storedBytes: take.bytes,
        restoredBytes: [files.mix, ...files.microphones].reduce((sum, file) => sum + file.blob.size, 0),
        offsets: files.microphones.map(row => row.offsetMs) }
    }, !!archive)
    result = { ...result, ...restored }
    assert.ok(result.deleted)
    // Closing the page can flush a final chunk after the last in-page sample.
    // Compare the checkpoint to the restored bytes, allowing a duration field.
    assert.ok(result.storedBytes > 0 && result.restoredBytes >= result.storedBytes)
    assert.ok(result.restoredBytes - result.storedBytes <= 11 * (result.count + 1))
  }
  if (profile) console.log(JSON.stringify({ recovery, cpuSeconds: activeCPU,
    percentOfCore: activeCPU * 100000 / result.elapsedMs, seconds }))
  const omittedMs = result.gaps?.reduce((sum, item) => sum + item.durationMs, 0) || 0
  console.log(JSON.stringify({ ...result, gaps: result.gaps?.length, omittedMs }))
  if (interruptEvery) {
    assert.ok(result.interruptions > 0 && result.resumed === result.interruptions)
    assert.equal(result.gaps?.length, result.interruptions)
  }
  if (archive) {
    for (let i = 0; !downloaded && i < 300; i++) await new Promise(resolve => setTimeout(resolve, 100))
    assert.ok(downloaded, 'No download after ZIP export')
    await downloaded.saveAs(archive)
  }
  assert.equal(result.failed || result.interrupted, false)
  assert.equal(result.count, 5)
  assert.ok(result.audioBytes > 0 && result.zipBytes > (result.storedBytes || result.audioBytes))
  assert.ok(result.offsets.at(-1) >= Math.min(60, seconds / 4) * 1000 - omittedMs - 300)
} finally {
  clearTimeout(deadline)
  await browser.close()
}
