// Stress the recovery format and writer lock without waiting hours per case.
// Each track is a repeated opaque byte pattern, never played or transcribed.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const home = 'http://127.0.0.1:4173/'
const sample = process.env.RECORDING_SAMPLE
assert.ok(sample, 'Set RECORDING_SAMPLE to a short public WebM clip.')
const rows = Number(process.env.RECOVERY_ROWS || 800)
const paceMs = Number(process.env.RECOVERY_PACE || 60)
assert.ok(Number.isInteger(paceMs) && paceMs >= 0 && paceMs <= 250)
const tracks = 6
const chunkSize = 8500
const passes = Number(process.env.RECOVERY_PASSES || 1)
assert.ok(Number.isInteger(rows) && rows > 0 && rows <= 12000)
assert.ok(Number.isInteger(passes) && passes > 0 && passes <= 10)
const root = resolve(process.env.MEETING_ROOT || fileURLToPath(new URL('../', import.meta.url)))
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined })
const timeout = setTimeout(() => {
  console.error('Recovery case exceeded its deadline')
  void browser.close()
}, (120 + passes * 120) * 1000)
try {
  const context = await browser.newContext({ serviceWorkers: 'block' })
  await context.route('**/*', route => {
    const url = route.request().url()
    if (url === home) return route.fulfill({ contentType: 'text/html', body: '<input type="file">' })
    const file = url.slice(home.length)
    if (!url.startsWith(home) || !/^recording-(?:recovery|files|worker|import)\.js$/.test(file)) return route.abort()
    return route.fulfill({ path: resolve(root, file) })
  })
  const writer = await context.newPage()
  await writer.goto(home)
  await writer.setInputFiles('input', sample)
  const source = await writer.evaluate(async ({ rows, tracks, chunkSize, paceMs }) => {
    const { startRecovery } = await import('./recording-recovery.js')
    const { checksum } = await import('./recording-files.js')
    const file = document.querySelector('input').files[0]
    if (file.size < chunkSize + tracks || file.size > 5000000) throw Error('Unexpected fixture size')
    const seed = new Uint8Array(await file.slice(0, chunkSize + tracks).arrayBuffer())
    const blocks = Array.from({ length: tracks }, (_, i) => {
      // Retain the WebM signature and make the contents distinct per channel.
      const bytes = seed.slice(0, chunkSize)
      bytes[chunkSize - 1] = i
      return new Blob([bytes], { type: 'audio/webm' })
    })
    const expected = []
    for (const blob of blocks) expected.push(await checksum(new Blob(Array(rows).fill(blob))))
    let failed = false
    const start = performance.now()
    const recording = startRecovery(() => { failed = true })
    for (let r = 0; r < rows; r++) {
      for (let i = 0; i < tracks; i++) {
        recording.append(i, 'Mic ' + i, 0, 'audio/webm', (r + 1) * 3000, blocks[i])
      }
      if (paceMs && (r + 1) % 32 === 0) await new Promise(resolve => setTimeout(resolve, paceMs))
      if (failed) throw Error('Write failed')
    }
    const id = await recording.finish(rows * 3000, false)
    if (!id || failed) throw Error('Finalization failed')
    return { expected, writeMs: Math.round(performance.now() - start) }
  }, { rows, tracks, chunkSize, paceMs })
  console.log(JSON.stringify({ browser: browser.version(), paceMs, chunks: rows * tracks, bytes: rows * tracks * chunkSize, writeMs: source.writeMs }))
  const page = await context.newPage()
  await writer.close()
  await page.goto(home)
  for (let i = 0; i < passes; i++) {
    const result = await page.evaluate(async ({ verify, cancel }) => {
      const { listRecoveries, recoverRecording } = await import('./recording-recovery.js')
      const { openRecording } = await import('./recording-import.js')
      const { checksum } = await import('./recording-files.js')
      const [take] = await listRecoveries()
      let cancelMs
      if (cancel) {
        const ctrl = new AbortController()
        const start = performance.now()
        try {
          await recoverRecording(take.id, { signal: ctrl.signal, progress: () => ctrl.abort() })
          throw Error('Canceled restore completed')
        } catch (error) {
          if (error.name !== 'AbortError') throw error
        }
        cancelMs = Math.round(performance.now() - start)
      }
      const started = performance.now()
      let maxDelay = 0, last = started, calls = 0, first, progress = 0
      function tick() {
        const now = performance.now()
        maxDelay = Math.max(maxDelay, now - last)
        last = now
      }
      const timer = setInterval(tick, 20)
      const { files } = await recoverRecording(take.id, { progress(value) {
        if (!(value >= progress && value <= 1)) throw Error('Invalid progress')
        first ??= performance.now() - started
        progress = value
        calls++
      } })
      tick()
      clearInterval(timer)
      const restoreMs = performance.now() - started
      if (files.durationMs !== take.durationMs) throw Error('Duration changed')
      const metrics = { restoreMs: Math.round(restoreMs), maxDelay: Math.round(maxDelay), cancelMs,
        firstMs: first == null ? null : Math.round(first), calls, progress }
      if (!verify) return metrics
      const zip = await files.archive()
      metrics.zipMs = Math.round(performance.now() - started - restoreMs)
      const reopened = await openRecording(zip)
      const actual = []
      for (const { blob } of [reopened.mix, ...reopened.microphones]) actual.push(await checksum(blob))
      return { ...metrics, actual }
    }, { verify: i + 1 === passes, cancel: i === 0 && process.env.RECOVERY_CANCEL === '1' })
    if (result.actual) assert.deepEqual(result.actual, source.expected)
    if (result.calls) assert.equal(result.progress, 1)
    console.log(JSON.stringify({ ...result, actual: result.actual && 'verified' }))
  }
  assert.equal(await page.evaluate(async () => {
    const { clearRecoveries, listRecoveries } = await import('./recording-recovery.js')
    await clearRecoveries()
    return (await listRecoveries()).length
  }), 0)
} finally {
  clearTimeout(timeout)
  await browser.close()
}
