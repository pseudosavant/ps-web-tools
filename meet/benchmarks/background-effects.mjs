// Run in headless Chromium. The default input is a moving shape at 720p.
// CAMERA_CLIP can point to a local talking-head video. Only local files are served.
// BASELINE_ROOT can point to a previous Room to Meet folder for alternating comparisons.
// Use MODE=blur or replace, LANDSCAPE=1 or PORTRAIT=1 and DESKTOP=1 to narrow runs.
// COMPOSITE=auto,webgl,webgpu rotates the default and both explicit renderers.
// PROBE=1 adds a frame number to the output and reads it at playback. Run separately
// from throughput tests because the pixel read itself can slow down the browser.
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
const methods = (process.env.COMPOSITE || 'auto').split(',')
const maskWidth = Number(process.env.MASK_WIDTH || 0)
assert.ok([0, 384, 448, 512].includes(maskWidth), 'Expected a supported MASK_WIDTH')
assert.ok(methods.every(key => ['auto', 'webgl', 'webgpu'].includes(key)), 'Unknown COMPOSITE method')
assert.ok(Number.isSafeInteger(runs) && runs > 0 && Number.isFinite(duration) && duration > 0)
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined })

async function measure(version, mode, portrait, method) {
  const renderer = method === 'auto' ? undefined : method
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
    const dir = version === 'before' ? resolve(baseline) : root
    const path = resolve(dir, name)
    if (!path.startsWith(dir + sep)) return route.abort()
    await route.fulfill({ path })
  })
  await page.goto(home)
  const result = await page.evaluate(async ({ mode, portrait, duration, clip, probe, blurLevel, renderer, maskWidth }) => {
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
    let output, start, error, mask
    const maskChanges = []
    const masks = new WeakMap()
    // Only count the frames drawn to the outgoing canvas. A new worker
    // may finish a warmup frame before the old one stops sending pictures.
    globalThis.Worker = class extends Worker {
      postMessage(data, ...args) {
        if (data.size && data.frame) start = performance.now()
        return super.postMessage(data, ...args)
      }
      constructor(...args) {
        super(...args)
        this.addEventListener('message', ({ data }) => {
          if (data.output) masks.set(data.output, [data.width, data.height])
        })
      }
    }
    const samples = []
    const ages = []
    const starts = new Map()
    const reader = probe && document.createElement('canvas').getContext('2d', { willReadFrequently: true })
    let sequence = 0
    const { drawImage } = CanvasRenderingContext2D.prototype
    function record(image) {
      const shape = masks.get(image)
      if (shape && (mask?.[0] !== shape[0] || mask?.[1] !== shape[1])) {
        mask = shape
        maskChanges.push({ timeMs: Math.round(performance.now() - setup), mask })
      }
      samples.push(performance.now() - start)
    }
    if (globalThis.ImageBitmapRenderingContext) {
      const prototype = ImageBitmapRenderingContext.prototype
      const swap = prototype.transferFromImageBitmap
      const stamp = probe && new OffscreenCanvas(source.width, source.height).getContext('2d')
      prototype.transferFromImageBitmap = function (image) {
        if (this.canvas !== output) return swap.call(this, image)
        record(image)
        if (!stamp) return swap.call(this, image)
        if (stamp.canvas.width !== image.width) stamp.canvas.width = image.width
        if (stamp.canvas.height !== image.height) stamp.canvas.height = image.height
        stamp.drawImage(image, 0, 0)
        mark(stamp)
        return swap.call(this, stamp.canvas.transferToImageBitmap())
      }
    }
    function mark(ctx) {
      sequence = (sequence + 1) & 4095
      starts.set(sequence, start)
      ctx.save()
      ctx.globalCompositeOperation = 'source-over'
      for (let i = 0; i < 12; i++) {
        ctx.fillStyle = sequence & (1 << i) ? '#fff' : '#000'
        ctx.fillRect(i * 8, 0, 8, 8)
      }
      ctx.restore()
    }
    CanvasRenderingContext2D.prototype.drawImage = function (image, ...args) {
      if (image instanceof HTMLVideoElement && this.canvas !== source) {
        start = performance.now()
      }
      drawImage.call(this, image, ...args)
      if (image instanceof ImageBitmap && this.canvas === output) {
        record(image)
        if (probe) mark(this)
      }
    }
    const { captureStream } = HTMLCanvasElement.prototype
    HTMLCanvasElement.prototype.captureStream = function (...args) {
      output = this
      return captureStream.apply(this, args)
    }
    const playbackGaps = []
    const setup = performance.now()
    const effect = await createBackgroundEffect(camera, {
      mode, blurLevel, renderer, strictRenderer: !!renderer, onError: cause => { error = cause.message },
      fixedSize: maskWidth ? { w: maskWidth, h: maskWidth / 2 + 32 } : undefined
    })
    const player = document.createElement('video')
    player.muted = player.playsInline = true
    player.srcObject = new MediaStream([effect.track])
    document.body.append(player)
    await Promise.race([
      player.play(),
      wait(10_000).then(() => { throw new Error(error || 'No processed frame arrived') })
    ])
    const startupMs = performance.now() - setup
    let frames = 0
    let previous
    function frame() {
      frames++
      const now = performance.now()
      if (previous !== undefined) playbackGaps.push(now - previous)
      previous = now
      if (probe) {
        drawImage.call(reader, player, 0, 0, 96, 8, 0, 0, 96, 8)
        const data = reader.getImageData(0, 4, 96, 1).data
        let id = 0
        for (let i = 0; i < 12; i++) if (data[i * 32 + 16] > 127) id |= 1 << i
        if (starts.has(id)) {
          ages.push(now - starts.get(id))
          starts.delete(id)
        }
      }
      player.requestVideoFrameCallback(frame)
    }
    player.requestVideoFrameCallback(frame)
    await wait(750)
    samples.length = ages.length = frames = playbackGaps.length = 0
    previous = undefined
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
    ages.sort((a, b) => a - b)
    playbackGaps.sort((a, b) => a - b)
    if (probe && ages.length < frames * 0.9) throw new Error('Too few matched playback timestamps')
    const round = value => Number(value.toFixed(2))
    return {
      backend: effect.backend, mask, maskChanges, width, height, startupMs: round(startupMs),
      longestGapMs: round(playbackGaps.at(-1) ?? 0),
      p95GapMs: round(playbackGaps[Math.floor(playbackGaps.length * 0.95)] ?? 0),
      ...(probe ? { measured: ages.length, playbackMs: round(ages[Math.floor(ages.length * 0.5)]),
        playbackP95Ms: round(ages[Math.floor(ages.length * 0.95)]) } : {}),
      rendered: samples.length, delivered: frames, fps: round(frames / seconds),
      medianMs: round(samples[Math.floor(samples.length * 0.5)]),
      p95Ms: round(samples[Math.floor(samples.length * 0.95)]),
      // Wall time includes scheduling and worker waits.
      processingMsPerSecond: round(samples.reduce((sum, value) => sum + value, 0) / seconds)
    }
  }, { mode, portrait, duration, clip: !!clip, probe: !!process.env.PROBE, blurLevel: process.env.BLUR_LEVEL,
    renderer, maskWidth })
  assert.ok(result.delivered > 0 && result.rendered > 0)
  assert.ok(result.mask, 'No complete frames from the GPU worker')
  if (renderer) assert.equal(result.backend, 'longpipe-' + renderer)
  if (maskWidth) assert.equal(Math.max(...result.mask), maskWidth)
  console.log(JSON.stringify({ version, mode, portrait, method, ...result }))
  await context.close()
}

try {
  const { gpu } = await (await browser.newBrowserCDPSession()).send('SystemInfo.getInfo')
  console.log(JSON.stringify({ browser: browser.version(), duration, runs, renderer: gpu.auxAttributes.glRenderer,
    device: process.env.DESKTOP ? 'desktop' : 'Pixel 7 emulation', input: clip ? 'local clip' : 'synthetic' }))
  for (let i = 0; i < runs; i++) {
    for (const portrait of process.env.PORTRAIT ? [true] : process.env.LANDSCAPE ? [false] : [true, false]) {
      for (const mode of process.env.MODE ? [process.env.MODE] : ['blur', 'replace']) {
        const entries = methods.map(method => [baseline ? 'after' : 'current', method])
        if (baseline) entries.unshift(['before', 'auto'])
        // Rotate first place between runs to share warm caches fairly.
        for (let n = 0; n < entries.length; n++) {
          const [version, method] = entries[(i + n) % entries.length]
          await measure(version, mode, portrait, method)
        }
      }
    }
  }
} finally {
  await browser.close()
}
