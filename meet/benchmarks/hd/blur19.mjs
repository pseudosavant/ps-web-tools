// Synthetic slanted edges. Only the segmentation output is synthetic.
// Render identical inputs through beta 18 and the working tree. No camera,
// network requests or model weights are needed.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { blurFine19, modes } from './blurFine19.mjs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'

const base = 'c60ce2731d1b4070c057274fc245802e3d12ac80'
const root = fileURLToPath(new URL('../../', import.meta.url))
const home = 'http://127.0.0.1:4173/meet/'
const smoke = process.argv.includes('--smoke')
const variant = process.env.BLUR_FINE19 || 'current'
assert.ok(variant === 'current' || modes.includes(variant))
const assets = new Map()
for (const name of ['webgl', 'webgpu', 'kernel', 'detail', 'network']) {
  const file = 'longpipe-' + name + '.js'
  if (variant !== 'current') {
    const source = await readFile(resolve(root, file), 'utf8')
    assets.set(file, blurFine19(source, name, variant))
  }
  assets.set('old/' + file, execFileSync('git', ['show', base + ':meet/' + file], { cwd: root, encoding: 'utf8' }))
}

async function compare({ height, api, smoke, chartOutput, scaled }) {
  const { createTemporalMatte } = await import('./background-models.js')
  const { blurStrength } = await import('./background-settings.js')
  const { WebGLBackend, WebGPUBackend } = await import('./vendor/background-effects/longpipe/model.js')
  const file = 'longpipe-' + api + '.js'
  const renderers = [await import('./old/' + file), await import('./' + file)]
  const width = height * 16 / 9
  const slopes = [1/32, 3/16, -9/16]
  const rows = height / slopes.length
  const ctx = new OffscreenCanvas(width, height).getContext('2d', { alpha: false, willReadFrequently: true })
  const chart = ctx.createImageData(width, height)
  const srgb = x => Math.round(255 * (x <= .0031308 ? x * 12.92 : 1.055 * x ** (1/2.4) - .055))
  const linear = Array.from({ length: 256 }, (_, i) =>
    i <= 10 ? i / (255 * 12.92) : ((i / 255 + .055) / 1.055) ** 2.4)
  const center = y => width * .375 + .375 + (y % rows - rows / 2) * slopes[Math.floor(y / rows)]
  const foreground = width * .75
  for (let y = 0; y < height; y++) {
    const edge = center(y)
    for (let x = 0; x < width; x++) {
      const i = 4 * (x + y * width)
      const v = x < edge - .5 ? 0 : x > edge + .5 ? 255 : srgb(x - edge + .5)
      chart.data[i] = x < foreground ? v : 212
      chart.data[i+1] = x < foreground ? v : 64
      chart.data[i+2] = x < foreground ? v : 32
      chart.data[i+3] = 255
    }
  }
  ctx.putImageData(chart, 0, 0)
  // On the HD WebGL path a larger camera can feed a smaller output.
  // Sample the same continuous edges at the camera pixel centers.
  let input = ctx.canvas
  const size = {width,height}
  if (scaled) {
    const ratio = 1080 / height
    input = new OffscreenCanvas(1920,1080)
    const hires = input.getContext('2d')
    const data = hires.createImageData(input.width,input.height)
    for (let y=0; y<input.height; y++) {
      const edge = (center(Math.max(0,(y+.5)/ratio-.5))+.5)*ratio-.5
      for (let x=0; x<input.width; x++) {
        const i = 4*(y*input.width+x)
        const v = srgb(Math.min(1, Math.max(0, x-edge+.5)))
        data.data[i] = x < foreground*ratio ? v : 212
        data.data[i+1] = x < foreground*ratio ? v : 64
        data.data[i+2] = x < foreground*ratio ? v : 32
        data.data[i+3] = 255
      }
    }
    hires.putImageData(data,0,0)
  }
  const frame = await createImageBitmap(input)
  class TierModel {
    constructor(gpu, { w, h }) {
      const mask = new Float32Array(4 * w * h)
      for (let y = 0; y < h; y++) for (let x = w * .75; x < w; x++) mask[4 * (x + y * w)] = 1
      this.output = gpu.tensor(h, w, 4, mask)
    }
    run() {}
  }
  const config = { lib: { WebGLBackend, WebGPUBackend, TierModel }, width: 448, height: 256,
    mode: 'blur', background: null, weights: {}, config: {}, createTemporalMatte }

  // Match the second moment of the old discrete Gaussian at quarter scale.
  // Add 1.25 pixels² for the four-wide box and 2.75 for bilinear reconstruction.
  function sigmaFor(strength) {
    const s = Math.max(2, Math.round(height / 96)) * strength
    const n = 2 * Math.min(12, Math.ceil(s * 1.5))
    let sum = 1, moment = 0
    for (let k = 1; k <= n; k++) {
      const weight = 2 * Math.exp(-.5 * (k / s) ** 2)
      sum += weight
      moment += weight * k * k
    }
    return Math.sqrt(16 * moment / sum + 4)
  }

  function crossing(values, level) {
    for (let i = 1; i < values.length; i++) {
      const v = values[i-1], next = values[i]
      if (v < level && next >= level) return i - 1 + (level - v) / (next - v)
    }
    throw Error('Missing slanted edge')
  }

  // Reference uses the identical rasterized source in linear light. Compute
  // only the profiles that are scored. Fractional offsets repeat every 32 rows.
  function profiles(sigma) {
    const radius = Math.ceil(sigma * 4)
    const weights = Array.from({ length: 2 * radius + 1 }, (_, i) => Math.exp(-.5 * ((i-radius) / sigma) ** 2))
    const sum = weights.reduce((a,b) => a+b, 0)
    const cache = new Map(), result = []
    for (let y = 0; y < height; y++) {
      if (y % rows < radius || y % rows >= rows - radius) continue
      const band = Math.floor(y / rows)
      const key = band * 32 + y % 32
      const scale = Math.hypot(1, slopes[band])
      const span = Math.ceil(3 * sigma * scale) + 2
      const x = Math.floor(center(y)) - span
      if (!cache.has(key)) {
        const values = []
        for (let j = 0; j <= 2 * span; j++) {
          let total = 0
          for (let ky = 0; ky < weights.length; ky++) {
            const start = (y + ky - radius) * width + x + j - radius
            let tmp = 0
            for (let kx = 0; kx < weights.length; kx++) {
              tmp += weights[kx] * linear[chart.data[4 * (start + kx)]]
            }
            total += weights[ky] * tmp
          }
          values.push(total / (sum * sum))
        }
        cache.set(key, { target: values.map(srgb), midpoint: crossing(values, .5) })
      }
      result.push({ ...cache.get(key), start: y * width + x, scale, band })
    }
    return result
  }

  const round = value => Math.round(value * 10000) / 10000
  function quality(data, reference) {
    const residuals = slopes.map(() => [])
    let error = 0, count = 0, spread = 0
    for (const { target, midpoint, start, scale, band } of reference) {
      const observed = target.map((v, i) => {
        const pixel = data[4 * (start+i)]
        error += Math.abs(pixel-v)
        count++
        return linear[pixel]
      })
      residuals[band].push((crossing(observed,.5) - midpoint) / scale)
      spread += (crossing(observed,.9) - crossing(observed,.1)) / scale
    }
    let variance = 0
    for (const errors of residuals) {
      const mean = errors.reduce((a,b) => a+b, 0) / errors.length
      for (const d of errors) variance += (d - mean) ** 2
    }
    return { jitterPx: round(Math.sqrt(variance / reference.length)), mae: round(error / count),
      widthPx: round(spread / reference.length) }
  }

  // Render the same two slanted-edge crops for both versions. This is a
  // synthetic chart. No device frames or segmentation fixtures are saved.
  const pair = [], results = []
  const proof = chartOutput && document.createElement('canvas')
  if (proof) {
    proof.width = 1140
    proof.height = 626
    const p = proof.getContext('2d')
    p.fillStyle = '#f3f7fc'
    p.fillRect(0, 0, proof.width, proof.height)
    p.fillStyle = '#102b48'
    p.font = 'bold 29px system-ui'
    p.fillText('Diagonal edges at 720p', 32, 48)
    p.font = '17px system-ui'
    p.fillStyle = '#365470'
    p.fillText('WebGPU    /    4× crop', 870, 45)
    p.font = 'bold 20px system-ui'
    p.fillText('Beta 18', 174, 96)
    p.fillText('Beta 19', 650, 96)
    p.fillText('Very Low', 32, 233)
    p.fillText('Low', 32, 487)
  }
  function swatch(data, x, y) {
    const pixels = new Uint8ClampedArray(data.buffer, data.byteOffset, data.length)
    ctx.putImageData(new ImageData(pixels, width, height), 0, 0)
    const p = proof.getContext('2d')
    for (let i = 0; i < 2; i++) {
      p.drawImage(ctx.canvas, width * .375 - 28, rows * (i + 1.5) - 28, 56, 56,
        x + i * 228, y, 224, 224)
    }
  }
  const batch = smoke ? 3 : 8, rounds = smoke ? 2 : 10
  async function time(effect, strength) {
    const start = performance.now()
    for (let i = 0; i < batch; i++) (await effect.render(frame, strength, size)).close()
    await effect.sync()
    return (performance.now() - start) / batch
  }
  async function read(effect, strength) {
    const out = await effect.render(frame, strength, size)
    try {
      await effect.sync()
      if (out.width !== width || out.height !== height) throw Error('Incorrect output dimensions')
      ctx.drawImage(out, 0, 0)
      const data = ctx.getImageData(0, 0, width, height).data
      const point = 4 * (width * (height / 2) + width - 32)
      if ([212,64,32].some((value,i) => Math.abs(data[point+i]-value)>1)) throw Error('Foreground changed')
      return data
    } finally { out.close() }
  }
  try {
    for (const renderer of renderers) pair.push(await renderer.createGpuEffect(config))
    for (const level of ['very-low','medium','low','high','very-high']) {
      const strength = blurStrength[level]
      const weak = level === 'very-low' || level === 'low'
      const reference = weak ? profiles(sigmaFor(strength)) : null
      const before = await read(pair[0], strength), after = await read(pair[1], strength)
      let changed = 0, maxDelta = 0
      for (let i = 0; i < before.length; i++) {
        if (before[i] === after[i]) continue
        changed++
        maxDelta = Math.max(maxDelta, Math.abs(before[i]-after[i]))
      }
      if (proof && weak) {
        const y = level === 'low' ? 367 : 113
        swatch(before, 174, y)
        swatch(after, 650, y)
      }
      const row = { api, height, level, changed, maxDelta }
      if (weak) {
        const samples = [[],[]]
        row.sigma = round(sigmaFor(strength))
        row.beta18 = quality(before, reference)
        row.current = quality(after, reference)
        for (const effect of pair) await time(effect, strength)
        for (let n = 0; n < rounds; n++) {
          for (const i of n % 2 ? [1,0] : [0,1]) samples[i].push(await time(pair[i], strength))
        }
        for (const [i,result] of [row.beta18,row.current].entries()) {
          const sorted = [...samples[i]].sort((a,b) => a-b)
          result.medianMs = round((sorted[rounds/2-1] + sorted[rounds/2]) / 2)
          result.p90Ms = round(sorted[Math.ceil(.9 * rounds)-1])
          result.batchMsPerFrame = samples[i].map(round)
        }
      }
      results.push(row)
    }
  } finally {
    for (const effect of pair) effect.close()
    frame.close()
  }
  return { results, chart: proof ? proof.toDataURL() : null }
}

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined })
try {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  await page.route('**/*', route => {
    const url = route.request().url()
    if (url === home) return route.fulfill({ body: '<!doctype html>', contentType: 'text/html' })
    if (!url.startsWith(home)) return route.abort()
    const asset = url.slice(home.length)
    if (assets.has(asset)) return route.fulfill({ body: assets.get(asset), contentType: 'text/javascript' })
    if (!/^(?:longpipe-[\w-]+|background-(?:models|settings)|vendor\/background-effects\/longpipe\/[\w-]+)\.js$/.test(asset)) {
      return route.abort()
    }
    return route.fulfill({ path: resolve(root, asset) })
  })
  await page.goto(home)
  const scaled = process.argv.includes('--scaled')
  for (const height of scaled || (smoke && !process.argv.includes('--both')) ? [720] : [720,1080]) {
    for (const api of scaled ? ['webgl'] : ['webgl','webgpu']) {
      const chartOutput = process.argv.includes('--chart') && api === 'webgpu' && height === 720 && variant === 'current'
      const {results, chart} = await page.evaluate(compare, { height, api, smoke, chartOutput, scaled })
      if (chart) {
        assert.ok(process.env.LAB)
        await writeFile(resolve(process.env.LAB, 'edges19.png'), Buffer.from(chart.split(',')[1], 'base64'))
      }
      for (const row of results) {
        console.log(JSON.stringify({ browser: browser.version(), variant, scaled, smoke, ...row }))
        if (!row.beta18) assert.equal(row.maxDelta, 0, 'Unexpected strong blur change')
      }
    }
  }
} finally { await browser.close() }
