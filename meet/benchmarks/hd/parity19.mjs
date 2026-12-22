// Browser output parity only. Keep recordings and readbacks local. Run from
// meet with HD, PLAYWRIGHT_PATH and CHROME_PATH as in STUDY18.md.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { resolve } from 'node:path'
import { xlKernel18 } from './xl18.mjs'

const { HD, CHROME_PATH, PLAYWRIGHT_PATH } = process.env
assert.ok(HD, 'Set HD to the private fixture directory from STUDY18.md')
const { chromium } = createRequire(import.meta.url)(PLAYWRIGHT_PATH || 'playwright')
const root = fileURLToPath(new URL('../../', import.meta.url))
const home = 'http://127.0.0.1:4173/meet/'
const routes = new Map()
// Compare the prototype graph and release graph using the same compositor.
const source = await readFile(resolve(root,'longpipe-webgpu.js'),'utf8')
const renderer = source.replace("import('./longpipe-xl.js')", "import('./longpipe-integer.js')")
assert.notEqual(renderer,source)
for (const long of [1280, 1024]) {
  const flags = 'xlStem18+xlCat18+xlRGB18+' + (long === 1280 ? 'xlFlat18' : 'xlShort18')
  routes.set(long + '/longpipe-webgpu.js', renderer)
  routes.set(long + '/longpipe-integer.js', await xlKernel18(flags))
}
const browser = await chromium.launch({ executablePath: CHROME_PATH || undefined })
try {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  page.on('console', m => console.log(m.text()))
  await page.route('**/*', route => {
    const url = route.request().url()
    if (url === home) return route.fulfill({ body: '<!doctype html>', contentType: 'text/html' })
    if (!url.startsWith(home)) return route.abort()
    const path = url.slice(home.length)
    if (routes.has(path)) return route.fulfill({ body: routes.get(path), contentType: 'text/javascript' })
    if (/^v111-0[0-3]\.png$/.test(path)) return route.fulfill({ path: resolve(HD, 'round18/holdout', path) })
    const asset = path.replace(/^(1280|1024)\//, '')
    if (/^(longpipe-[\w-]+|background-settings)\.js$/.test(asset) ||
        /^vendor\/background-effects\/longpipe\/(model_xl\.packed\.bin|[\w-]+\.js)$/.test(asset)) {
      return route.fulfill({ path: resolve(root, asset) })
    }
    return route.abort()
  })
  await page.goto(home)
  const rows = await page.evaluate(async () => {
    const vendor = await import('./vendor/background-effects/longpipe/model.js')
    const { unpackWeights } = await import('./longpipe-packed.js')
    const { blurStrength } = await import('./background-settings.js')
    const release = await import('./longpipe-webgpu.js')
    const weights = unpackWeights(await (await fetch('./vendor/background-effects/longpipe/model_xl.packed.bin')).arrayBuffer())
    const clips = []
    for (let i = 0; i < 4; i++) clips.push(await createImageBitmap(await (await fetch('./v111-0' + i + '.png')).blob()))

    // Give both independent GPU devices identical 30 fps history gates.
    // Synchronous readbacks between renders would otherwise expire the prior.
    let now = 0
    Object.defineProperty(performance, 'now', { configurable: true, value: () => now })
    async function build(renderer, settings) {
      let mask
      class TierModel extends vendor.TierModel {
        constructor(gpu, ...args) {
          super(gpu, ...args)
          mask = () => gpu.readback(this.output)
        }
      }
      const effect = await renderer.createGpuEffect({ ...settings, weights, lib: { ...vendor, TierModel },
        config: vendor.TIER_CONFIG.xl, learned: true })
      if (!effect.integer || !mask) throw Error('Expected the packed XL graph')
      return { effect, mask }
    }
    const bg = new OffscreenCanvas(320, 200)
    const bgctx = bg.getContext('2d')
    bgctx.fillStyle = '#2571e8'
    bgctx.fillRect(0, 0, 320, 200)
    const background = bg.transferToImageBitmap()
    const results = []
    for (const [width, height] of [[1280, 768], [768, 1280], [1024, 640], [640, 1024]]) {
      const long = Math.max(width, height)
      const reference = await import('./' + long + '/longpipe-webgpu.js')
      const [w, h] = width > height ? [1920, 1080] : [1080, 1920]
      const ctx = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true })
      const frames = clips.map(clip => {
        const s = Math.max(w / clip.width, h / clip.height)
        ctx.drawImage(clip, (w - clip.width*s)/2, (h - clip.height*s)/2, clip.width*s, clip.height*s)
        return ctx.canvas.transferToImageBitmap()
      })
      async function read({ effect, mask }, frame, level) {
        const output = await effect.render(frame, blurStrength[level] ?? 0)
        try {
          await effect.sync()
          if (output.width !== w || output.height !== h) throw Error('Incorrect display size')
          ctx.drawImage(output, 0, 0)
          const alpha = await mask()
          if (alpha.length !== width * height * 4 && alpha.length !== width * height) throw Error('Incorrect mask size')
          return { alpha, pixels: ctx.getImageData(0, 0, w, h).data }
        } finally { output.close() }
      }
      for (const mode of ['blur', 'replace']) {
        const settings = { mode, width, height, background: mode === 'replace' ? background : null }
        const pair = []
        try {
          for (const renderer of [reference, release]) pair.push(await build(renderer, settings))
          for (const level of mode === 'blur' ? ['very-low', 'low', 'very-high'] : ['replace']) {
            for (const { effect } of pair) effect.resetHistory()
            let maskDiff = 0, maxAlpha = 0, changed = 0, maxByte = 0, sum = 0, light = 0
            for (const frame of frames) {
              now += 1000 / 30
              const a = await read(pair[0], frame, level)
              const b = await read(pair[1], frame, level)
              if (a.alpha.length !== 4 * b.alpha.length) throw Error('Expected scalar XL opacity')
              for (let i = 0; i < a.alpha.length; i += 4) {
                const d = Math.abs(a.alpha[i] - b.alpha[i / 4])
                if (!Number.isFinite(d)) throw Error('Invalid opacity')
                if (d) maskDiff++
                maxAlpha = Math.max(maxAlpha, d)
              }
              for (let i = 0; i < a.pixels.length; i++) {
                if (i % 4 === 3) continue
                const d = Math.abs(a.pixels[i] - b.pixels[i])
                if (d) changed++
                maxByte = Math.max(maxByte, d)
                sum += d
                light += b.pixels[i]
              }
            }
            if (!light) throw Error('Blank frames')
            const row = { width, height, w, h, level, frames: frames.length,
              maskDiff, maxAlpha, changed, maxByte, meanByte: sum / (frames.length * w * h * 3) }
            console.log(JSON.stringify(row))
            results.push(row)
          }
        } finally { for (const { effect } of pair) effect.close() }
      }
      for (const frame of frames) frame.close()
    }
    for (const item of [...clips, background]) item.close()
    return results
  })
  assert.equal(rows.length, 16)
  for (const row of rows) {
    assert.equal(row.maskDiff, 0, JSON.stringify(row))
    assert.equal(row.maxByte, 0, JSON.stringify(row))
  }
  console.log('Passed XL parity', browser.version(), rows.reduce((n, row) => n + row.frames, 0), 'frame pairs')
} finally { await browser.close() }
