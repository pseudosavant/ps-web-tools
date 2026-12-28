// Run against a local Room to Meet ZIP. Never upload audio, access devices,
// configure a provider or print filenames, keys, captions or participant names.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

const playwright = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const engine = process.env.RECORDING_BROWSER || 'chromium'
assert.ok(['chromium', 'firefox', 'webkit'].includes(engine))
const archive = process.env.RECORDING_ARCHIVE
assert.ok(archive, 'Set RECORDING_ARCHIVE to a Room to Meet ZIP.')
const home = 'http://127.0.0.1:4173/'
const modules = ['recording-files.js', 'resources.js', 'recording-worker.js', 'recording-import.js', 'speech-audio.js']
const browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.CHROME_PATH || undefined } : {})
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
  if (process.env.RECORDING_AUDIT === '1') {
    // Cold runs use a distinct immutable Blob. Compare each sent WAV to a
    // full decode before timing resume on the original estimated tracks.
    const passes = await page.evaluate(async () => {
      const { speechClips } = await import('./speech-audio.js')
      const references = new Map()
      const native = OfflineAudioContext.prototype.decodeAudioData
      let calls = 0
      OfflineAudioContext.prototype.decodeAudioData = function (...args) {
        calls++
        return native.apply(this, args)
      }
      const results = []
      const done = i => i % 5 !== 4
      for (const mode of ['cold', 'afterEstimate', 'resume', 'coldResume']) {
        calls = 0
        const start = performance.now()
        const fresh = mode.startsWith('cold')
        const resume = mode.toLowerCase().includes('resume')
        let sent = 0, verified = 0
        for (const [i, mic] of recording.microphones.entries()) {
          const input = fresh ? mic.blob.slice(0, mic.blob.size, mic.blob.type) : mic.blob
          const signal = new AbortController().signal
          let n = 0
          for await (const { startMs, endMs, blob } of speechClips(input, signal, undefined, resume ? done : undefined)) {
            if (mic.offsetMs + startMs >= recording.durationMs) break
            n++
            const key = i + '/' + n
            if (mode === 'cold') references.set(key, { startMs, endMs })
            const ref = references.get(key)
            if (!ref || ref.startMs !== startMs || ref.endMs !== endMs) throw Error('Clip timing changed')
            if (!resume || !done(n)) {
              const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())).join(',')
              if (mode === 'cold') ref.digest = digest
              if (digest !== ref.digest) throw Error('Audio bytes changed')
              sent++
            } else if (blob) throw Error('Accepted clip was encoded again')
            verified++
          }
        }
        if (verified !== references.size) throw Error('Clip count changed')
        results.push({ mode, sent, verified, decodes: calls, elapsedMs: Math.round(performance.now() - start) })
      }
      return results
    })
    for (const pass of passes) console.log(JSON.stringify(pass))
  }
} finally { await browser.close() }
