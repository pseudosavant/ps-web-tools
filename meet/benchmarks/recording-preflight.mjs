// Run against a local Room to Meet ZIP. Never upload audio, access devices,
// configure a provider or print filenames, keys, captions or participant names.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const archive = process.env.RECORDING_ARCHIVE
assert.ok(archive, 'Set RECORDING_ARCHIVE to a Room to Meet ZIP.')
const home = 'http://127.0.0.1:4173/'
const modules = ['recording-files.js', 'recording-worker.js', 'recording-import.js', 'speech-audio.js']
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined })
try {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  await page.route('**/*', route => {
    const url = route.request().url()
    if (url === home) return route.fulfill({ contentType: 'text/html', body: '<input type="file">' })
    const source = modules.find(name => url === home + name)
    if (!source) return route.abort()
    return route.fulfill({ path: fileURLToPath(new URL('../' + source, import.meta.url)) })
  })
  await page.goto(home)
  await page.setInputFiles('input', archive)
  const opened = await page.evaluate(async () => {
    const { openRecording } = await import('./recording-import.js')
    const start = performance.now()
    const files = window.recording = await openRecording(document.querySelector('input').files[0])
    return { durationMs: files.durationMs, count: files.count, bytes: files.bytes, openMs: performance.now() - start }
  })
  console.log(JSON.stringify({ browser: browser.version(), ...opened }))
  let preview
  for (const mode of ['speechRanges', 'speechClips']) {
    const result = await page.evaluate(async mode => {
      const source = await import('./speech-audio.js')
      const scan = source[mode]
      const signal = new AbortController().signal
      const ranges = []
      let firstMs = null, audioMs = 0, seconds = 0, bytes = 0, longTasks = 0, longestTaskMs = 0
      const observer = new PerformanceObserver(entries => {
        for (const entry of entries.getEntries()) {
          longTasks++
          longestTaskMs = Math.max(longestTaskMs, entry.duration)
        }
      })
      if (PerformanceObserver.supportedEntryTypes.includes('longtask')) observer.observe({ type: 'longtask' })
      const start = performance.now()
      for (const [i, mic] of recording.microphones.entries()) {
        for await (const clip of scan(mic.blob, signal)) {
          if (mic.offsetMs + clip.startMs >= recording.durationMs) break
          firstMs ??= performance.now() - start
          const ms = clip.endMs - clip.startMs
          ranges.push([i, clip.startMs, clip.endMs])
          audioMs += ms
          seconds += Math.ceil(ms / 1000)
          if (mode === 'speechClips') bytes += clip.blob.size
          else if (clip.blob) throw Error('Local estimate encoded audio')
        }
      }
      const elapsedMs = performance.now() - start
      await new Promise(resolve => setTimeout(resolve, 50))
      observer.disconnect()
      return { mode, ranges, count: ranges.length, audioMs, seconds, bytes, firstMs, elapsedMs, longTasks, longestTaskMs }
    }, mode)
    const { ranges, ...metrics } = result
    if (preview) {
      assert.equal(ranges.length, preview.length)
      for (let i = 0; i < ranges.length; i++) assert.deepEqual(ranges[i], preview[i])
    } else preview = ranges
    console.log(JSON.stringify(metrics))
  }
} finally { await browser.close() }
