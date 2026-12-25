// Time a fresh synthetic 1080p capture through the first playback event.
// To isolate the startup order, supply an older background-effects.js from
// an otherwise compatible release. Its imports still use this checkout.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve, sep } from 'node:path'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const root = fileURLToPath(new URL('../', import.meta.url))
const home = 'http://127.0.0.1:4173/meet/'
const previous = process.env.EFFECT_BASE
const rounds = Number(process.env.RUNS || 5)
assert.ok(Number.isSafeInteger(rounds) && rounds > 0)
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || undefined,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream']
})

async function measure({ variant, renderer, denoise }) {
  const start = performance.now()
  const stream = await navigator.mediaDevices.getUserMedia({
    video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30, max: 30 } }
  })
  const captured = performance.now()
  const track = stream.getVideoTracks()[0]
  const video = document.createElement('video')
  let effect
  try {
    effect = await window.effects[variant].createBackgroundEffect(track, {
      mode: 'off', renderer, strictRenderer: true, autoContrast: true, whiteBalance: true, denoise, outputHeight: 1080
    })
    const ready = performance.now()
    video.muted = video.playsInline = true
    document.body.append(video)
    video.srcObject = new MediaStream([effect.track])
    await video.play()
    const playing = performance.now()
    await new Promise((resolve, reject) => {
      let count = 0
      const timer = setTimeout(() => reject(new Error('Camera stopped delivering frames')), 6500)
      function next() {
        if (++count < 10) return video.requestVideoFrameCallback(next)
        clearTimeout(timer)
        resolve()
      }
      video.requestVideoFrameCallback(next)
    })
    return { open: captured - start, graph: ready - captured, first: playing - start,
      frames: performance.now() - playing, height: video.videoHeight, backend: effect.backend }
  } finally {
    video.pause()
    video.srcObject = null
    video.remove()
    effect?.stop()
    track.stop()
  }
}

try {
  const context = await browser.newContext({ serviceWorkers: 'block', locale: 'en-US' })
  await context.route('**/*', route => {
    const url = route.request().url()
    if (!url.startsWith(home)) return route.abort()
    if (previous && url === home + 'background-effects.js?before') return route.fulfill({ path: resolve(previous) })
    const path = resolve(root, url.slice(home.length).split(/[?#]/)[0] || 'index.html')
    if (!path.startsWith(resolve(root) + sep)) return route.abort()
    return route.fulfill({ path })
  })
  const page = await context.newPage()
  await page.goto(home)
  await page.waitForSelector('[data-version]:not(:empty)')
  const support = await page.evaluate(async compare => {
    const { detectBackgroundSupport } = await import('./longpipe-selection.js')
    const support = await detectBackgroundSupport()
    window.effects = {}
    if (compare) window.effects.before = await import('./background-effects.js?before')
    window.effects.current = await import('./background-effects.js?current')
    return support
  }, Boolean(previous))
  assert.ok(support.webgpu || support.webgl, 'Camera effects need WebGPU or WebGL 2')
  for (const renderer of ['webgpu', 'webgl']) {
    if (!support[renderer]) continue
    for (const denoise of [false, true]) {
      for (let round = 0; round < rounds; round++) {
        const order = previous ? ['before', 'current'] : ['current']
        for (const variant of round % 2 ? order.reverse() : order) {
          const data = await page.evaluate(measure, { variant, renderer, denoise })
          console.log(JSON.stringify({ variant, renderer, denoise, round, ...data }))
          assert.equal(data.height, 1080)
          assert.equal(data.backend, 'longpipe-' + renderer)
        }
      }
    }
  }
} finally {
  await browser.close()
}
