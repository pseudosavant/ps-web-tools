// Run in headless Chromium. The default input is a moving shape at 720p.
// CAMERA_CLIP can point to a local talking-head video. Only local files are served.
// BASELINE_ROOT can point to a previous Room to Meet folder for alternating comparisons.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve, sep } from 'node:path'

const { chromium, devices } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const root = resolve(process.env.MEETING_ROOT || fileURLToPath(new URL('../', import.meta.url)))
const baseline = process.env.BASELINE_ROOT
const home = 'http://127.0.0.1:4173/meet/'
const clip = process.env.CAMERA_CLIP
const duration = Number(process.env.DURATION_MS || 5000)
const runs = Number(process.env.RUNS || 1)
assert.ok(Number.isSafeInteger(runs) && runs > 0 && Number.isFinite(duration) && duration > 0)
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--enable-unsafe-swiftshader'] })

async function measure(version, mode, portrait) {
  const context = await browser.newContext({
    ...(!process.env.DESKTOP ? devices['Pixel 7'] : {}), serviceWorkers: 'block'
  })
  const page = await context.newPage()
  page.on('pageerror', error => console.error(error.message))
  await context.route('**/*', async route => {
    const url = route.request().url()
    if (!url.startsWith(home)) return route.abort()
    const name = url.slice(home.length).split(/[?#]/)[0]
    if (!name) return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' })
    if (clip && name === 'camera') return route.fulfill({ path: clip })
    const dir = version === 'before' && !name.startsWith('vendor/') ? resolve(baseline) : root
    const path = resolve(dir, name)
    if (!path.startsWith(dir + sep)) return route.abort()
    await route.fulfill({ path })
  })
  await page.goto(home)
  const result = await page.evaluate(async ({ mode, portrait, duration, clip, gpu, local }) => {
    const { createBackgroundEffect } = await import('./background-effects.js')
    const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
    const source = document.createElement('canvas')
    source.width = portrait ? 720 : 1280
    source.height = portrait ? 1280 : 720
    const ctx = source.getContext('2d')
    let video
    if (clip) {
      video = document.createElement('video')
      video.loop = video.muted = video.playsInline = true
      video.src = URL.createObjectURL(await (await fetch('./camera')).blob())
      await video.play()
    }
    const draw = () => {
      if (video) {
        const scale = Math.max(source.width / video.videoWidth, source.height / video.videoHeight)
        const width = video.videoWidth * scale
        const height = video.videoHeight * scale
        ctx.drawImage(video, (source.width - width) / 2, (source.height - height) / 2, width, height)
      } else {
        ctx.fillStyle = '#254466'
        ctx.fillRect(0, 0, source.width, source.height)
        ctx.fillStyle = '#ead0bb'
        ctx.beginPath()
        ctx.arc(source.width / 2 + 100 * Math.sin(performance.now() / 1000), source.height / 2, 200, 0, Math.PI * 2)
        ctx.fill()
      }
    }
    draw()
    const interval = setInterval(draw, 1000 / 30)
    const camera = source.captureStream(30).getVideoTracks()[0]
    // Measure capture through the matching foreground composite, including worker round trips.
    let snapshot, output, start, error
    const samples = []
    const { drawImage } = CanvasRenderingContext2D.prototype
    CanvasRenderingContext2D.prototype.drawImage = function (image, ...args) {
      if (image instanceof HTMLVideoElement && this.canvas !== source) {
        snapshot = this.canvas
        start = performance.now()
      }
      drawImage.call(this, image, ...args)
      if (image === snapshot && this.canvas === output) samples.push(performance.now() - start)
    }
    const { captureStream } = HTMLCanvasElement.prototype
    HTMLCanvasElement.prototype.captureStream = function (...args) {
      output = this
      return captureStream.apply(this, args)
    }
    let worker = false
    if (local) globalThis.Worker = undefined
    else globalThis.Worker = class extends Worker {
      constructor(...args) {
        super(...args)
        this.addEventListener('message', event => { if (event.data.mask) worker = true })
      }
    }
    const effect = await createBackgroundEffect(camera, { mode, gpu, onError: cause => { error = cause.message } })
    const player = document.createElement('video')
    player.muted = player.playsInline = true
    player.srcObject = new MediaStream([effect.track])
    document.body.append(player)
    await Promise.race([
      player.play(),
      wait(10_000).then(() => { throw new Error(error || 'No processed frame arrived') })
    ])
    let frames = 0
    function frame() {
      frames++
      player.requestVideoFrameCallback(frame)
    }
    player.requestVideoFrameCallback(frame)
    await wait(750)
    samples.length = frames = 0
    const started = performance.now()
    await wait(duration)
    const seconds = (performance.now() - started) / 1000
    const width = player.videoWidth
    const height = player.videoHeight
    effect.stop()
    clearInterval(interval)
    if (error) throw new Error(error)
    if (camera === effect.track || effect.track.readyState !== 'ended' || camera.readyState !== 'live') {
      throw new Error('Camera track ownership failed')
    }
    camera.stop()
    samples.sort((a, b) => a - b)
    const round = value => Number(value.toFixed(2))
    return {
      backend: effect.backend, worker, width, height,
      rendered: samples.length, delivered: frames, fps: round(frames / seconds),
      medianMs: round(samples[Math.floor(samples.length * 0.5)]),
      p95Ms: round(samples[Math.floor(samples.length * 0.95)]),
      // Wall time includes scheduling and worker waits.
      processingMsPerSecond: round(samples.reduce((sum, value) => sum + value, 0) / seconds)
    }
  }, { mode, portrait, duration, clip: !!clip, gpu: !!process.env.GPU, local: !!process.env.LOCAL })
  assert.ok(result.delivered > 0 && result.rendered > 0)
  console.log(JSON.stringify({ version, mode, portrait, ...result }))
  await context.close()
}

try {
  console.log(JSON.stringify({ browser: browser.version(), duration, runs,
    device: process.env.DESKTOP ? 'desktop' : 'Pixel 7 emulation', input: clip ? 'local clip' : 'synthetic' }))
  for (let i = 0; i < runs; i++) {
    for (const portrait of process.env.PORTRAIT ? [true] : [true, false]) {
      for (const mode of ['blur', 'replace']) {
        const versions = baseline ? ['before', 'after'] : ['current']
        for (const version of i % 2 ? versions.reverse() : versions) await measure(version, mode, portrait)
      }
    }
  }
} finally {
  await browser.close()
}
