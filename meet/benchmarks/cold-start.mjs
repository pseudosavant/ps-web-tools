// Measure a fresh browser process with no permission prompts, ICE gathering,
// media devices, offers or remote traffic. Never call getCapabilities until
// the simulated Join. Record UI stalls as well as the constructor duration.
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const modes = (process.env.HINTS || 'none,current,hardware').split(',')
const count = Number(process.env.RUNS || 2)
const preview = Number(process.env.PREVIEW_MS ?? 500)
assert.ok(Number.isSafeInteger(count) && count > 0 && preview >= 0)
for (let pass = 0; pass < count; pass++) for (const mode of pass % 2 ? modes.slice().reverse() : modes) {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined })
  try {
    const page = await browser.newPage()
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<main></main>' }))
    await page.goto('http://127.0.0.1:4173/')
    const result = await page.evaluate(async ({ mode, preview }) => {
      const ms = () => Math.round(performance.now() - start)
      const start = performance.now()
      const row = {}
      const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
      let last = ms()
      let worst = 0
      const timer = setInterval(() => {
        const t = ms()
        worst = Math.max(worst, t - last)
        last = t
      }, 25)
      const config = { codec: 'vp8', width: 640, height: 360, bitrate: 500000, framerate: 15 }
      if (mode === 'hardware') Object.assign(config, { codec: 'avc1.42001f', hardwareAcceleration: 'prefer-hardware' })
      function result(r) {
        row.resolved = ms()
        row.support = r.supported
      }
      if (mode === 'capabilities') {
        const { codec, ...video } = config
        navigator.mediaCapabilities.encodingInfo({ type: 'webrtc', video: { ...video, contentType: 'video/H264' } })
          .then(result, () => { row.unsupported = true })
      } else if (mode === 'worker') {
        const url = URL.createObjectURL(new Blob([
          'onmessage = ({ data }) => VideoEncoder.isConfigSupported(data).then(r => { postMessage(r); close() })'
        ], { type: 'text/javascript' }))
        const worker = new Worker(url)
        worker.onmessage = event => result(event.data)
        worker.postMessage(config)
        URL.revokeObjectURL(url)
      } else if (mode !== 'none') VideoEncoder.isConfigSupported(config).then(result)
      row.hintTask = ms()
      await wait(preview)
      row.join = ms()
      const a = new RTCPeerConnection({ iceServers: [] })
      row.first = ms() - row.join
      a.close()
      await wait(250)
      const t = ms()
      const b = new RTCPeerConnection({ iceServers: [] })
      row.second = ms() - t
      b.close()
      row.untilReady = ms() - row.join
      await wait(250)
      clearInterval(timer)
      row.worstTask = worst
      return row
    }, { mode, preview })
    console.log(JSON.stringify({ browser: browser.version(), pass, mode, preview, ...result }))
  } finally { await browser.close() }
}
