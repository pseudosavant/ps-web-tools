// Run from a local checkout. FIXTURES_ROOT/manifest.json must be an array of
// { image, alpha } pairs. Each alpha image is a grayscale opacity reference.
// This measures the compositor's output on stills. It does not measure speed.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

assert.ok(process.env.FIXTURES_ROOT, 'Set FIXTURES_ROOT to a folder containing manifest.json and paired images')
const fixtures = resolve(process.env.FIXTURES_ROOT)
const pairs = JSON.parse(await readFile(resolve(fixtures, 'manifest.json'), 'utf8'))
assert.ok(Array.isArray(pairs) && pairs.length, 'Expected at least one image and alpha pair')
const files = pairs.flatMap(({ image, alpha }) => [image, alpha]).map(name => {
  const path = resolve(fixtures, name)
  assert.ok(path.startsWith(fixtures + sep), 'Keep all fixture files inside FIXTURES_ROOT')
  return path
})
const backend = process.env.BACKEND || 'longpipe-webgl'
assert.ok(['longpipe-webgl', 'mediapipe-gpu', 'mediapipe-cpu'].includes(backend), 'Unknown BACKEND')
const root = resolve(process.env.MEETING_ROOT || fileURLToPath(new URL('../', import.meta.url)))
const home = 'http://127.0.0.1:4173/meet/'
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')

async function measure({ backend, count }) {
  const { makeCompositor, startWorkerModel, blurStrength } = await import('./background-effects.js')
  const limits = { height: 720, mobile: false }
  const blur = makeCompositor('blur', null, limits)
  const replace = makeCompositor('replace', null, limits)

  async function load(index) {
    const image = new Image()
    image.src = './fixture/' + index
    await image.decode()
    // Feed a still through the same capture path as a camera frame.
    return Object.assign(image, { videoWidth: image.naturalWidth, videoHeight: image.naturalHeight })
  }

  function solid(color) {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = color
    ctx.fillRect(0, 0, 1, 1)
    return Object.assign(canvas, { naturalWidth: 1, naturalHeight: 1 })
  }

  // White on black exposes the actual opacity after the compositor's confidence
  // adjustment and upsampling for both Float32 and ImageBitmap masks.
  const opacity = makeCompositor('replace', solid('black'), limits)
  const white = solid('white')
  const reader = document.createElement('canvas')
  const ctx = reader.getContext('2d', { willReadFrequently: true })
  function pixels(source) {
    const { width, height } = reader
    ctx.drawImage(source, 0, 0, width, height)
    return ctx.getImageData(0, 0, width, height).data
  }

  // A pixel is in the edge band if its 12 px neighborhood crosses 50% opacity.
  // A summed area table makes this linear in the number of output pixels.
  function edgeBand(alpha, width, height) {
    const stride = width + 1
    const sums = new Uint32Array(stride * (height + 1))
    for (let y = 0; y < height; y++) {
      let row = 0
      for (let x = 0; x < width; x++) {
        if (alpha[y * width + x] >= 0.5) row++
        sums[(y + 1) * stride + x + 1] = row + sums[y * stride + x + 1]
      }
    }
    return Uint8Array.from(alpha, (_, i) => {
      const x = i % width, y = Math.floor(i / width)
      const l = Math.max(0, x - 12), r = Math.min(width, x + 13)
      const t = Math.max(0, y - 12), b = Math.min(height, y + 13)
      const area = sums[b * stride + r] - sums[b * stride + l] - sums[t * stride + r] + sums[t * stride + l]
      return area > 0 && area < (r - l) * (b - t)
    })
  }

  function mae(reference, actual, band, channels) {
    let total = 0, edge = 0, edgeCount = 0
    for (let i = 0; i < band.length; i++) {
      let error = 0
      for (let k = 4 * i; k < 4 * i + channels; k++) error += Math.abs(reference[k] - actual[k])
      total += error
      if (band[i]) { edge += error; edgeCount++ }
    }
    if (!edgeCount) throw new Error('Expected a visible subject boundary in each alpha image')
    const divisor = channels === 1 ? 255 : channels
    return { mean: total / band.length / divisor, edge: edge / edgeCount / divisor }
  }

  const rows = []
  const model = await startWorkerModel(backend, new AbortController().signal, 30_000)
  try {
    for (let i = 0; i < count; i++) {
      const [image, matte] = await Promise.all([load(i * 2), load(i * 2 + 1)])
      const input = blur.capture(image, backend)
      blur.prepareOutput()
      const { width, height } = blur.canvas
      reader.width = width
      reader.height = height
      const truth = pixels(matte)
      const alpha = Float32Array.from({ length: width * height }, (_, j) => truth[j * 4] / 255)
      const band = edgeBand(alpha, width, height)
      const mask = await model.segment(input, 20_000)
      try {
        opacity.capture(Object.assign(white, { videoWidth: width, videoHeight: height }), backend)
        opacity.render(mask)
        const scores = { alpha: mae(truth, pixels(opacity.canvas), band, 1) }
        for (const [mode, strength] of Object.entries({ ...blurStrength, replace: 1 })) {
          const compositor = mode === 'replace' ? replace : blur
          function render(result) {
            compositor.capture(image, backend)
            compositor.render(result, strength)
            return pixels(compositor.canvas)
          }
          const reference = render({ width, height, alpha, soft: true })
          scores[mode] = mae(reference, render(mask), band, 3)
        }
        rows.push({ index: i, mask: [mask.width, mask.height], bitmap: !!mask.bitmap, scores })
      } finally { mask.bitmap?.close() }
    }
  } finally { model.close() }
  return rows
}

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined })
try {
  const context = await browser.newContext({ serviceWorkers: 'block' })
  await context.route('**/*', async route => {
    const url = route.request().url()
    if (!url.startsWith(home)) return route.abort()
    const name = url.slice(home.length).split(/[?#]/)[0]
    if (!name) return route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' })
    if (/^fixture\/\d+$/.test(name)) return route.fulfill({ path: files[Number(name.slice(8))] })
    const path = resolve(root, name)
    if (!path.startsWith(root + sep)) return route.abort()
    if (name === 'background-effects.js') {
      const body = await readFile(path, 'utf8') + '\nexport { makeCompositor, startWorkerModel, blurStrength }\n'
      return route.fulfill({ contentType: 'text/javascript', body })
    }
    await route.fulfill({ path })
  })
  const page = await context.newPage()
  await page.goto(home)
  const rows = await page.evaluate(measure, { backend, count: pairs.length })
  const average = {}
  for (const name of Object.keys(rows[0].scores)) {
    const mean = key => rows.reduce((sum, row) => sum + row.scores[name][key], 0) / rows.length
    average[name] = { mean: mean('mean'), edge: mean('edge') }
  }
  console.log(JSON.stringify({ browser: browser.version(), backend, count: rows.length,
    units: { alpha: '0-1', rgb: '0-255' }, average, rows }))
} finally { await browser.close() }
