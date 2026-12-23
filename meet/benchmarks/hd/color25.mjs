// Compare the 0.6.0 renderer and meter against the working tree.
// Local deterministic inputs only. No network, camera access or model files.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const direct = process.env.DIRECT27
const trial = direct ? 'color' : process.env.GRAIN26
const grain = process.argv.includes('--grain') || !!(trial && trial !== 'color')
const probe = process.env.METER26 === '1'
const origin = 'http://127.0.0.1:4173/meet/'
const assets = new Map()
for (const file of ['camera-color.js', 'longpipe-webgpu.js', 'longpipe-kernel.js', 'longpipe-detail.js', 'background-settings.js']) {
  assets.set('prior/' + file, execFileSync('git', ['show', (direct ? 'd8b8004' : trial ? 'a26d427' : 'e71daaf') + ':meet/' + file]))
  assets.set('next/' + file, readFileSync(file))
}
if (direct === 'release') assets.set('lifecycle.js', readFileSync('benchmarks/hd/meter27-check.js'))
if (direct && direct !== 'release') {
  const { directMeter } = await import('./meter27.mjs')
  assets.set('next/longpipe-webgpu.js', directMeter(assets.get('prior/longpipe-webgpu.js').toString(),direct))
}
if (trial && grain) {
  const { candidate } = await import('./grain26.mjs')
  const original = execFileSync('git', ['show', 'a26d427:meet/longpipe-noise.js'], { encoding: 'utf8' })
  assets.set('prior/longpipe-noise.js', original)
  assets.set('next/longpipe-noise.js', trial === 'release' ? readFileSync('longpipe-noise.js') : candidate(original, trial))
} else if (grain) {
  // Try skipping the RGBA intermediate even when the shader samples
  // neighbors. This moves chroma interpolation ahead of RGB conversion.
  const file = 'longpipe-webgpu.js'
  const code = readFileSync(file, 'utf8')
  assets.set('prior/' + file, code)
  assets.set('next/' + file, code.replace('imageOnly && meter && !noise', 'imageOnly && meter')
    .replace(/fast = compile\([\s\S]*?`, format\)/, `fast = compile(composite(false, false, noise, meter, true)
      .replace('camera: texture_2d<f32>', 'camera: texture_external')
      .replaceAll(', 0).rgb', ').rgb')
      .replaceAll('textureSampleLevel(camera, linear,', 'textureSampleBaseClampToEdge(camera, linear,')
      .replaceAll(', 0.).rgb', ').rgb'), format)`)
    .replace('resources(directColor, video, { buffer: color })', 'resources(directColor, video, sampler, { buffer: color })'))
  assets.set('longpipe-noise.js', readFileSync('longpipe-noise.js'))
}
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
try {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  await page.route('**/*', route => {
    const url = route.request().url()
    if (url === origin) return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' })
    const body = assets.get(url.slice(origin.length))
    if (!url.startsWith(origin) || !body) return route.abort()
    return route.fulfill({ contentType: 'application/javascript', body })
  })
  await page.goto(origin)
  const result = await page.evaluate(async ({grain, trial, probe, direct, height}) => {
    const median = a => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)]
    let seed = 12345678
    const random = () => (seed = Math.imul(seed, 1664525) + 1013904223 | 0) >>> 24
    const cases = Array.from({ length: 256 }, (_, n) => {
      const pixels = new Uint8ClampedArray(64 * 36 * 4)
      for (let i = 0; i < pixels.length; i += 4) {
        const y = 35 + (random() >> (n % 3))
        for (let c = 0; c < 3; c++) pixels[i + c] = y + (random() - 128) / (n % 17 + 1)
      }
      return pixels
    })
    const prior = await import('./prior/camera-color.js')
    const next = await import('./next/camera-color.js')
    const scratch = new Uint32Array(256)
    let drift = 0
    for (const item of cases) for (const options of [{ autoContrast: true }, { whiteBalance: true },
      { autoContrast: true, whiteBalance: true }]) {
      const a = prior.estimateColor(item, options)
      const b = next.estimateColor(item, options, scratch)
      for (let i = 0; i < 4; i++) drift = Math.max(drift, Math.abs(a[i] - b[i]))
    }
    const meter = [[], []]
    let sum = 0
    for (let i = -4; i < 20; i++) for (const j of i % 2 ? [1, 0] : [0, 1]) {
      const fn = j ? next.estimateColor : prior.estimateColor
      const t = performance.now()
      for (const item of cases) sum += fn(item, { autoContrast: true, whiteBalance: true }, scratch)[0]
      if (i >= 0) meter[j].push((performance.now() - t) * 1000 / cases.length)
    }
    if (!sum) throw Error('Bad gains')
    const w = height === 720 ? 1280 : 1920, h = height
    const programs = [], samples = [[],[]]
    for (const prefix of ['prior', 'next']) {
      const slot = programs.length
      const noise = grain && (await import(trial ? './' + prefix + '/longpipe-noise.js' : './longpipe-noise.js')).noiseWGSL
      const { createGpuEffect } = await import('./' + prefix + '/longpipe-webgpu.js')
      programs.push(await createGpuEffect({ mode: 'off', width: 448, height: 256, noise,
        meter: { due: () => probe, accept: pixels => samples[slot].push(pixels.slice()) } }))
    }
    const frames = Array.from({ length: 4 }, (_, n) => {
      const data = new Uint8Array(w * h * 1.5)
      for (let i = 0; i < data.length; i++) data[i] = i < w*h ? random() : 64 + (random() >> 1)
      if (grain) for (let i = 0; i < data.length; i++) {
        data[i] = i < w*h ? 40 + (i % w) / 15 + (random() >> 4) : 122 + (random() >> 4)
      }
      return new VideoFrame(data, { format: 'I420', timestamp: n * 33333, codedWidth: w, codedHeight: h })
    })
    const levels = new Float32Array([1.87, 1.83, 1.74, -.19])
    let draws = 0
    let submits = 0
    const submit = GPUQueue.prototype.submit
    GPUQueue.prototype.submit = function (...args) { submits++; return submit.apply(this, args) }
    const begin = GPUCommandEncoder.prototype.beginRenderPass
    GPUCommandEncoder.prototype.beginRenderPass = function (...args) { draws++; return begin.apply(this, args) }
    const checks = []
    const ctx = new OffscreenCanvas(w,h).getContext('2d', { willReadFrequently: true })
    const read = async (program, frame) => {
      const image = await program.render(frame, .15, undefined, levels)
      ctx.drawImage(image, 0, 0)
      image.close()
      return ctx.getImageData(0, 0, w, h).data
    }
    for (const input of frames) {
      draws = 0
      submits = 0
      const a = await read(programs[0], input)
      const before = draws, first = submits
      const b = await read(programs[1], input)
      let different=0, maxProbe=0
      if (probe) {
        await Promise.all(programs.map(p => p.sync()))
        for (let n=0;n<100 && samples.some(list=>list.length<=checks.length);n++) await new Promise(r=>setTimeout(r,2))
        if (samples.some(list=>list.length!==checks.length+1) ||
          (!direct && !samples[0].at(-1).every((v,i)=>v===samples[1].at(-1)[i]))) throw Error('Meter mismatch')
        if (direct) samples[0].at(-1).forEach((v,i)=>{
          const delta=Math.abs(v-samples[1].at(-1)[i])
          if(delta)different++
          maxProbe=Math.max(maxProbe,delta)
        })
      }
      let peak = 0, total = 0
      for (let i = 0; i < a.length; i++) {
        const change = Math.abs(a[i] - b[i])
        peak = Math.max(peak, change)
        total += change
      }
      checks.push({ peak, total, different, maxProbe, before, after: draws - before, submits: [first, submits - first] })
    }
    GPUQueue.prototype.submit = submit
    GPUCommandEncoder.prototype.beginRenderPass = begin
    const times = [[], []]
    for (let i = -4; i < 24; i++) for (const j of i % 2 ? [1,0] : [0,1]) {
      const t = performance.now()
      for (let k = 0; k < 8; k++) (await programs[j].render(frames[k % 4], .15, undefined, levels)).close()
      await programs[j].sync()
      if (i >= 0) times[j].push((performance.now() - t) / 8)
    }
    for (const item of [...programs, ...frames]) item.close()
    return { drift, meterUs: meter.map(median), checks, frameMs: times.map(median),
      wins: times[1].filter((x,i) => x < times[0][i]).length, times }
  }, {grain, trial, probe, direct, height:Number(process.env.HEIGHT27||1080)})
  if (direct === 'release') {
    result.allocations = await page.evaluate(async h => (await import('./lifecycle.js')).lifecycle(h),
      Number(process.env.HEIGHT27||1080))
    assert.ok(result.checks.every(row=>!row.different))
  }
  console.log(JSON.stringify(result))
  assert.ok(result.drift < 1e-6)
  assert.ok(result.checks.every(r => (trial ? trial === 'constant' || r.peak === 0 : grain || r.peak <= 1) &&
    r.after === (probe ? direct ? 2 : 3 : trial && grain ? 2 : 1)))
} finally { await browser.close() }
