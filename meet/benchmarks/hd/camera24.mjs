// Exercise the shipped worker on an artificial tonal ramp. Record timings
// after startup, independently of image readback. No device permissions.
import { createRequire } from 'node:module'
import assert from 'node:assert/strict'
import { resolve, sep } from 'node:path'
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const home = 'http://127.0.0.1:4173/meet/'
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH })
try {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  const errors = []
  let models = 0
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  await page.route('**/*', route => {
    const url = route.request().url()
    if (url === home) return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' })
    const path = resolve(url.slice(home.length))
    if (!url.startsWith(home) || !path.startsWith(resolve('.') + sep)) return route.abort()
    if (url.includes('vendor/background-effects/')) models++
    return route.fulfill({ path })
  })
  await page.goto(home)
  for (const mode of ['off', 'blur', 'replace']) for (const backend of ['webgl', 'webgpu']) {
    for (const h of [720, 1080]) {
      const trials = mode === 'off' ? ['contrast', 'balance', 'grain', 'all'] : ['base', 'all']
      for (const trial of trials) {
        const row = await page.evaluate(async ({ h, mode, backend, trial }) => {
          const { startCompositeWorker } = await import('./longpipe-effects.js')
          const w = h * 16 / 9
          const signal = new AbortController().signal
          const surface = new OffscreenCanvas(w, h)
          const ctx = surface.getContext('2d', { alpha: false })
          for (let i = 0; i < 64; i++) {
            const x = Math.round(35 + i * 123 / 63)
            ctx.fillStyle = trial === 'balance' ? 'rgb(' + [x*1.1,x,x*.9] + ')' : 'rgb(' + [x,x,x] + ')'
            ctx.fillRect(i * w/64, 0, w/64, h)
          }
          const worker = await startCompositeWorker({ backend, mode, signal, width: 448, height: 256,
            measure: true, benchmark: true, learned: true, denoise: ['all','grain'].includes(trial),
            autoContrast: ['contrast','all'].includes(trial), whiteBalance: ['balance','all'].includes(trial) })
          try {
            const bitmap = await worker.render(surface, .15)
            const dest = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently:true })
            dest.drawImage(bitmap,0,0)
            bitmap.close()
            const read = col => [...dest.getImageData(col, h/2, 1, 1).data.slice(0,3)]
            const black = read(4), white = read(w-4)
            const elapsed = []
            for (let batch = 0; batch < 12; batch++) {
              for (let j = 0; j < 6; j++) {
                const frame = new VideoFrame(surface, { timestamp: (batch*6+j)*33333 })
                const out = await worker.render(frame, .15, 5000, j === 5, { width:w, height:h })
                out.close()
              }
              if (batch >= 2) elapsed.push(worker.gpuMs/6)
            }
            elapsed.sort((a,b) => a-b)
            return { h, backend, mode, trial, black, white, ms: +((elapsed[4]+elapsed[5])/2).toFixed(3) }
          } finally { worker.close() }
        }, { h, mode, backend, trial })
        console.log(JSON.stringify(row))
        if (mode === 'off') {
          assert.equal(models, 0)
          if (trial === 'balance') assert.ok(Math.max(...row.white) - Math.min(...row.white) <= 10)
          else if (trial === 'grain') assert.ok(row.black[0] === 35 && row.white[0] === 158)
          else assert.ok(row.black[0] > 4 && row.black[0] < 18 && row.white[0] > 236)
        }
        assert.deepEqual(errors, [])
      }
    }
  }
} finally { await browser.close() }
