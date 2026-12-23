// Render the same uncertain boundary on both GPU APIs. Only the model output
// is synthetic. The real ingest, history, filtering and compositor still run.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const root = fileURLToPath(new URL('../', import.meta.url))
const home = 'http://127.0.0.1:4173/meet/'
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined })
try {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  await page.route('**/*', route => {
    const url = route.request().url()
    if (url === home) return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' })
    const path = resolve(root, url.slice(home.length))
    if (!url.startsWith(home) || !path.startsWith(root) || !path.endsWith('.js')) return route.abort()
    return route.fulfill({ path })
  })
  await page.goto(home)
  const checks = await page.evaluate(async () => {
    const { createTemporalMatte } = await import('./background-models.js')
    const { blurStrength } = await import('./background-settings.js')
    const { WebGLBackend, WebGPUBackend } = await import('./vendor/background-effects/longpipe/model.js')
    const reference = await import('./benchmarks/hd/renderer.js')
    const webgl = await import('./longpipe-webgl.js')
    const adapter = await navigator.gpu?.requestAdapter()
    const webgpu = adapter && !adapter.info?.isFallbackAdapter && !adapter.isFallbackAdapter &&
      await import('./longpipe-webgpu.js')
    class TierModel {
      constructor(gpu, { w, h }) {
        const alpha = new Float32Array(w * h * 4)
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          const edge = x - w * .5 + 3 * Math.sin(y * .3)
          alpha[4 * (x + y * w)] = Math.max(0, Math.min(1, .5 + edge * .09))
        }
        this.output = gpu.tensor(h, w, 4, alpha)
      }
      run() {}
    }
    const lib = { WebGLBackend, WebGPUBackend, TierModel }
    const chart = new OffscreenCanvas(640, 352)
    const ctx = chart.getContext('2d', { alpha: false, willReadFrequently: true })
    ctx.fillStyle = '#fff'
    for (let x = 0; x < chart.width; x += 8) ctx.fillRect(x, 0, 4, chart.height)
    ctx.fillStyle = '#d44020'
    ctx.fillRect(chart.width / 2, 0, chart.width / 2, chart.height)
    const camera = await createImageBitmap(chart)
    const frame = new VideoFrame(chart, { timestamp: 0 })
    ctx.fillStyle = '#007f24'
    ctx.fillRect(0, 0, chart.width, chart.height)
    const background = await createImageBitmap(chart)
    const results = []
    for (const mode of ['blur', 'replace']) {
      const settings = { lib, mode, background: mode === 'replace' ? background : null,
        width: 160, height: 88, weights: {}, config: {}, createTemporalMatte }
      const baseline = reference.createGpuEffect({ ...settings, options: { learned: true, lens: mode === 'blur' } })
      const renderers = { webgl: webgl.createGpuEffect(settings) }
      if (webgpu) renderers.webgpu = await webgpu.createGpuEffect(settings)
      const pixels = async (effect, source, strength) => {
        const output = await effect.render(source, strength)
        try {
          if (output.width !== chart.width || output.height !== chart.height) throw Error('Bad dimensions')
          ctx.drawImage(output, 0, 0)
          return ctx.getImageData(0, 0, chart.width, chart.height).data
        } finally { output.close() }
      }
      const levels = Object.entries(mode === 'blur' ? blurStrength : { replace: 0 })
      if (mode === 'blur') levels.push(['low', blurStrength.low], ['medium', blurStrength.medium])
      for (const [level, strength] of levels) {
        // The earlier lab reference uses quarter-size blur for all radii.
        // At the two finer settings compare to WebGL on the bitmap path.
        const fine = level === 'very-low' || level === 'low'
        const expected = await pixels(fine ? renderers.webgl : baseline, camera, strength)
        for (const [api, effect] of Object.entries(renderers)) {
          const actual = await pixels(effect, level === 'low' && api === 'webgpu' ? camera : frame, strength)
          let edge = 0, total = 0
          for (let i = 0; i < actual.length; i++) {
            const diff = Math.abs(actual[i] - expected[i])
            total += diff
            if (Math.abs((i >> 2) % chart.width - chart.width / 2) < 32) edge += diff
          }
          results.push({ api, level, mean: total / actual.length, edge: edge / (63 * chart.height * 4),
            background: actual[4 * 48 + 1], foreground: actual[4 * 512] })
        }
      }
      // Some drivers accept external textures at compilation, then reject
      // the first camera frame. Exercise both failures with a real device.
      if (mode === 'replace' && webgpu && globalThis.GPUDevice?.prototype.importExternalTexture) {
        const device = GPUDevice.prototype
        const { importExternalTexture, popErrorScope } = device
        const copy = GPUQueue.prototype.copyExternalImageToTexture
        for (const failure of ['import', 'validation']) {
          let attempts = 0, copies = 0, injected = false
          let effect
          try {
            device.importExternalTexture = function (options) {
              attempts++
              if (failure === 'import') throw Error('Camera import unavailable')
              return importExternalTexture.call(this, options)
            }
            device.popErrorScope = async function () {
              const error = await popErrorScope.call(this)
              if (attempts && !injected && failure === 'validation') {
                injected = true
                return new GPUValidationError('Camera import rejected')
              }
              return error
            }
            GPUQueue.prototype.copyExternalImageToTexture = function (...args) {
              if (args[0].source === frame) copies++
              return copy.apply(this, args)
            }
            effect = await webgpu.createGpuEffect(settings)
            // Warm up on a bitmap as the worker does. The first camera
            // import needs its own check even if dimensions do not change.
            await pixels(effect, camera, 0)
            for (let i = 0; i < 2; i++) {
              const p = await pixels(effect, frame, 0)
              if (p[4 * 48 + 1] !== 127 || Math.abs(p[4 * 512] - 212) > 1) throw Error('Unsafe import fallback')
            }
            await effect.sync()
            if (attempts > 1 || copies !== 2 || (attempts && failure === 'validation' && !injected)) {
              throw Error('Failed camera import was not disabled')
            }
          } finally {
            effect?.close()
            Object.assign(device, { importExternalTexture, popErrorScope })
            GPUQueue.prototype.copyExternalImageToTexture = copy
          }
        }
      }
      for (const effect of [baseline, ...Object.values(renderers)]) {
        await effect.sync()
        effect.close()
      }
    }
    for (const item of [camera, frame, background]) item.close()
    return results
  })
  for (const check of checks) {
    assert.ok(check.mean < .5 && check.edge < 1, JSON.stringify(check))
    assert.ok(Math.abs(check.foreground - 212) <= 1, JSON.stringify(check))
    if (check.level === 'replace') assert.equal(check.background, 127)
    if (check.level === 'very-high') assert.ok(Math.abs(check.background - 188) <= 3)
  }
  console.log('Passed GPU parity', [...new Set(checks.map(c => c.api))], {
    cases: checks.length, largestEdgeMean: Math.max(...checks.map(c => c.edge))
  })
} finally { await browser.close() }
