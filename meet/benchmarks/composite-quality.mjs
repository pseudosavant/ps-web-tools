// Compare complete frames on the same labeled image pairs as bench:quality.
// Set BACKEND=current, webgl or webgpu. Optional OUTPUT_DIR saves a local sheet.
// This intentionally reads pixels after rendering and cannot measure throughput.
import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const root = resolve(process.env.MEETING_ROOT || fileURLToPath(new URL('../', import.meta.url)))
const home = 'http://127.0.0.1:4173/meet/'
const backend = process.env.BACKEND || 'current'
const output = process.env.OUTPUT_DIR
const maskWidth = Number(process.env.MASK_WIDTH || 448)
assert.ok(['current', 'webgl', 'webgpu'].includes(backend), 'Unknown BACKEND')
assert.ok([384, 448, 512].includes(maskWidth), 'Expected a supported MASK_WIDTH')
assert.ok(process.env.FIXTURES_ROOT, 'Set FIXTURES_ROOT to the folder with manifest.json and paired images')
const fixtures = resolve(process.env.FIXTURES_ROOT)
const pairs = JSON.parse(await readFile(resolve(fixtures, 'manifest.json'), 'utf8'))
const count = Math.min(pairs.length, Number(process.env.COUNT || pairs.length))
assert.ok(Number.isSafeInteger(count) && count > 0, 'Expected at least one image and alpha pair')
const files = pairs.slice(0, count).flatMap(({ image, alpha }) => [image, alpha]).map(name => {
  const path = resolve(fixtures, name)
  assert.ok(path.startsWith(fixtures + sep), 'Keep fixture files inside FIXTURES_ROOT')
  return path
})

async function measure({ backend, order, maskWidth, save }) {
  const { testCompositor, testModel, testSize } = await import('./background-effects.js')
  const { blurStrength } = await import('./background-settings.js')
  const shape = { w: maskWidth, h: maskWidth / 2 + 32 }
  const signal = new AbortController().signal
  const rows = []
  function canvas(width, height) {
    return Object.assign(document.createElement('canvas'), { width, height, videoWidth: width, videoHeight: height,
      naturalWidth: width, naturalHeight: height })
  }
  async function load(index) {
    const image = new Image()
    image.src = './fixture/' + index
    await image.decode()
    return image
  }
  // A shifted or inverted replacement is visible in green and blue. Red
  // differs by exactly 255 between these two backgrounds, revealing opacity.
  const black = canvas(1, 1)
  black.getContext('2d').fillRect(0, 0, 1, 1)
  const color = canvas(480, 320)
  const paint = color.getContext('2d')
  const gradient = paint.createLinearGradient(0, 0, color.width, color.height)
  gradient.addColorStop(0, '#ff1890')
  gradient.addColorStop(1, '#ffdc40')
  paint.fillStyle = gradient
  paint.fillRect(0, 0, color.width, color.height)
  const limits = { height: 720, mobile: false }
  const modes = { blur: null, replace: color, black }
  const columns = ['Input', 'Label', 'Estimated opacity', 'Replacement', 'Low target', 'Low', 'Medium', 'Very high']
  const sheet = save && canvas(240 * columns.length, 32 + 170 * Math.min(12, order.length)).getContext('2d')
  if (sheet) {
    sheet.fillStyle = '#102032'
    sheet.fillRect(0, 0, sheet.canvas.width, sheet.canvas.height)
    sheet.fillStyle = 'white'
    sheet.font = 'bold 15px sans-serif'
    columns.forEach((name, i) => sheet.fillText(name, 240 * i + 12, 22))
  }

  // Use the same 12 px edge neighborhood as bench:quality. Score deep interior
  // and exterior separately to expose foreground softening or uncovered areas.
  function regions(alpha, w, h) {
    const stride = w + 1
    const sums = new Uint32Array(stride * (h + 1))
    for (let y = 0; y < h; y++) {
      let row = 0
      for (let x = 0; x < w; x++) {
        if (alpha[y * w + x] >= 0.5) row++
        sums[(y + 1) * stride + x + 1] = row + sums[y * stride + x + 1]
      }
    }
    return Uint8Array.from(alpha, (a, i) => {
      const x = i % w, y = Math.floor(i / w)
      const l = Math.max(0, x - 12), r = Math.min(w, x + 13)
      const t = Math.max(0, y - 12), b = Math.min(h, y + 13)
      const area = sums[b * stride + r] - sums[b * stride + l] - sums[t * stride + r] + sums[t * stride + l]
      if (area > 0 && area < (r - l) * (b - t)) return 1
      return a >= 0.98 ? 2 : a <= 0.02 ? 3 : 0
    })
  }

  const current = backend === 'current'
  const model = current && await testModel('longpipe-webgl', signal, 30_000)
  const workers = {}
  try {
    for (const index of order) {
      const [photo, label] = await Promise.all([load(index * 2), load(index * 2 + 1)])
      const { width: w, height: h } = testSize(photo.naturalWidth, photo.naturalHeight, limits.height)
      const portrait = w < h
      const mask = portrait ? [shape.h, shape.w] : [shape.w, shape.h]
      if (!current && !workers.blur) {
        const { startCompositeWorker } = await import('./longpipe-effects.js')
        for (const [name, image] of Object.entries(modes)) {
          workers[name] = await startCompositeWorker({ backend, mode: image ? 'replace' : 'blur', image,
            width: mask[0], height: mask[1], signal })
        }
      }
      const input = canvas(w, h)
      input.getContext('2d').drawImage(photo, 0, 0, w, h)
      const ctx = canvas(w, h).getContext('2d', { willReadFrequently: true })
      function pixels(image) {
        ctx.globalCompositeOperation = 'copy'
        ctx.drawImage(image, 0, 0, w, h)
        return ctx.getImageData(0, 0, w, h)
      }
      function preview(column, image) {
        if (!sheet || index >= 12) return
        ctx.putImageData(image, 0, 0)
        const scale = Math.min(234 / w, 164 / h)
        sheet.drawImage(ctx.canvas, 240 * column + 120 - w * scale / 2,
          32 + 170 * index + 85 - h * scale / 2, w * scale, h * scale)
      }
      const source = pixels(input)
      const truth = pixels(label)
      const alpha = Float32Array.from({ length: w * h }, (_, i) => truth.data[4 * i] / 255)
      const region = regions(alpha, w, h)
      preview(0, source)
      preview(1, truth)
      function error(reference, actual, opacity = false) {
        const sum = [0, 0, 0, 0], size = [0, 0, 0, 0]
        // Background contrast relative to the unprocessed picture. A ratio near
        // one indicates little blur. Compare against the same reference ratio.
        let before = 0, after = 0, target = 0
        for (let i = 0; i < region.length; i++) {
          const group = region[i]
          const p = i * 4
          if (actual[p + 3] !== 255) throw Error('Non-opaque output')
          const delta = opacity ? Math.abs(reference[p] - actual[p]) / 255 :
            (Math.abs(reference[p] - actual[p]) + Math.abs(reference[p + 1] - actual[p + 1]) +
            Math.abs(reference[p + 2] - actual[p + 2])) / 3
          sum[0] += delta
          size[0]++
          if (group) { sum[group] += delta; size[group]++ }
          if (!opacity && group === 3 && i % w >= 4 && region[i - 4] === 3) {
            before += Math.abs(source.data[p + 1] - source.data[p - 15])
            target += Math.abs(reference[p + 1] - reference[p - 15])
            after += Math.abs(actual[p + 1] - actual[p - 15])
          }
        }
        const avg = i => size[i] ? sum[i] / size[i] : null
        return { mean: avg(0), edge: avg(1), foreground: avg(2), background: avg(3),
          ...(!opacity && before ? { detail: after / before, targetDetail: target / before } : {}) }
      }

      // Independent target at full resolution. Canvas blurs premultiplied RGB
      // and coverage. Reading unpremultiplied RGB normalizes the weighted blur.
      const layer = canvas(w, h).getContext('2d')
      const weighted = new ImageData(source.data.slice(), w, h)
      for (let i = 0; i < alpha.length; i++) weighted.data[4 * i + 3] = 255 * (1 - alpha[i]) ** 2
      layer.putImageData(weighted, 0, 0)
      function reference(strength) {
        ctx.globalCompositeOperation = 'copy'
        if (strength) {
          const sigma = Math.max(2, Math.round(Math.min(w, h) / 96)) * 4 * strength
          ctx.filter = 'blur(' + sigma + 'px)'
          ctx.drawImage(layer.canvas, 0, 0)
          ctx.filter = 'none'
        } else {
          const scale = Math.max(w / color.width, h / color.height)
          const dw = color.width * scale, dh = color.height * scale
          ctx.drawImage(color, (w - dw) / 2, (h - dh) / 2, dw, dh)
        }
        const result = ctx.getImageData(0, 0, w, h)
        const rgb = result.data
        for (let i = 0; i < alpha.length; i++) {
          const p = i * 4
          const a = rgb[p + 3] ? alpha[i] : 1
          for (let k = p; k < p + 3; k++) rgb[k] = source.data[k] * a + rgb[k] * (1 - a)
          rgb[p + 3] = 255
        }
        return result
      }
      const blur = testCompositor('blur', null, limits)
      const matte = current && await model.segment(blur.capture(input, 'longpipe-webgl', true, shape), 20_000)
      async function render(name, strength) {
        if (current) {
          const effect = name === 'blur' ? blur : testCompositor('replace', modes[name], limits)
          effect.capture(input, 'longpipe-webgl', true, shape)
          effect.render(matte, strength)
          return pixels(effect.canvas)
        }
        const frame = await workers[name].render(input, strength)
        try {
          if (frame.width !== w || frame.height !== h) throw Error('Unexpected frame size')
          return pixels(frame)
        } finally { frame.close() }
      }
      try {
        if (current && (!matte.bitmap || matte.width !== mask[0] || matte.height !== mask[1])) {
          throw Error('Expected the baseline Longpipe bitmap path at the requested size')
        }
        const scores = {}
        const replace = await render('replace', 1)
        const opacity = await render('black', 1)
        for (let i = 0; i < opacity.data.length; i += 4) {
          const a = 255 - (replace.data[i] - opacity.data[i])
          opacity.data[i] = opacity.data[i + 1] = opacity.data[i + 2] = a
        }
        scores.alpha = error(truth.data, opacity.data, true)
        scores.replace = error(reference().data, replace.data)
        preview(2, opacity)
        preview(3, replace)
        for (const [level, strength] of Object.entries(blurStrength)) {
          const target = reference(strength)
          const actual = await render('blur', strength)
          scores[level] = error(target.data, actual.data)
          if (level === 'low') { preview(4, target); preview(5, actual) }
          if (level === 'medium') preview(6, actual)
          if (level === 'very-high') preview(7, actual)
        }
        rows.push({ index, w, h, mask, scores })
      } finally { if (current) matte.bitmap?.close() }
    }
  } finally {
    if (current) model.close()
    for (const worker of Object.values(workers)) worker.close()
  }
  rows.sort((a, b) => a.index - b.index)
  return { rows, sheet: save && sheet.canvas.toDataURL('image/jpeg', 0.94).split(',')[1] }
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
      const body = await readFile(path, 'utf8') +
        '\nexport { makeCompositor as testCompositor, startWorkerModel as testModel, outputSize as testSize }\n'
      return route.fulfill({ contentType: 'text/javascript', body })
    }
    await route.fulfill({ path })
  })
  const page = await context.newPage()
  await page.goto(home)
  // Keep shader recompilation on orientation changes out of the common case.
  const portrait = i => Number(pairs[i].width < pairs[i].height)
  const order = Array.from({ length: count }, (_, i) => i).sort((a, b) => portrait(a) - portrait(b))
  const { rows, sheet } = await page.evaluate(measure, { order, backend, maskWidth, save: !!output })
  if (output) {
    await mkdir(output, { recursive: true })
    await writeFile(resolve(output, backend + '-' + maskWidth + '.jpg'), Buffer.from(sheet, 'base64'))
  }
  const average = {}
  for (const [name, stats] of Object.entries(rows[0].scores)) {
    average[name] = {}
    for (const key of Object.keys(stats)) {
      const values = rows.map(row => row.scores[name][key]).filter(Number.isFinite)
      average[name][key] = values.length ? values.reduce((a, b) => a + b) / values.length : null
    }
  }
  console.log(JSON.stringify({ browser: browser.version(), backend, count, maskWidth,
    units: { alpha: '0-1', rgb: '0-255', detail: '4px horizontal green contrast / input contrast' }, average, rows }))
} finally { await browser.close() }
