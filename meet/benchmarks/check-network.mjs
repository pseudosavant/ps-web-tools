// Compare the production graph with the untouched vendor graph in one
// WebGL context. A deterministic chart keeps this check camera-free.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const root = fileURLToPath(new URL('../', import.meta.url))
const home = 'http://127.0.0.1:4173/meet/'
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined })
try {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  await page.route('**/*', async route => {
    const url = route.request().url()
    if (url === home) return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' })
    const path = resolve(root, url.slice(home.length))
    if (!url.startsWith(home) || !path.startsWith(resolve(root) + sep) || !/\.(?:js|bin)$/.test(path)) return route.abort()
    if (url === home + 'longpipe-webgl.js') {
      const body = (await readFile(path,'utf8')) + '\nexport {pass, target}'
      return route.fulfill({contentType:'application/javascript',body})
    }
    await route.fulfill({ path })
  })
  await page.goto(home)
  for (const [width,height] of [[448,256],[640,384],[384,640],[1024,640],[1280,768]]) {
    const row = await page.evaluate(async ({width,height}) => {
      const { pass, target } = await import('./longpipe-webgl.js')
      const { createNetwork } = await import('./longpipe-network.js')
      const lib = await import('./vendor/background-effects/longpipe/model.js')
      const xl = width >= 1024
      const file = xl ? 'model_xl.packed.bin' : 'model_small.f16.bin'
      const response = await fetch('./vendor/background-effects/longpipe/' + file)
      if (!response.ok) throw Error('Missing model ' + file)
      const bytes = await response.arrayBuffer()
      const weights = xl ? (await import('./longpipe-packed.js')).unpackWeights(bytes) : lib.loadWeightsFromBinary(bytes)
      const config = xl ? lib.TIER_CONFIG.xl : lib.TIER_CONFIG.small
      const canvas = new OffscreenCanvas(width,height)
      const gpu = lib.WebGLBackend.create({ canvas, dtype:'f16' })
      const { gl } = gpu
      try {
        const sampler = gl.createSampler()
        gl.samplerParameteri(sampler,gl.TEXTURE_MIN_FILTER,gl.LINEAR)
        gl.samplerParameteri(sampler,gl.TEXTURE_MAG_FILTER,gl.LINEAR)
        gl.samplerParameteri(sampler,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE)
        gl.samplerParameteri(sampler,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE)
        const source = new Float32Array(width * height * 4)
        for (let y=0; y<height; y++) for (let x=0; x<width; x++) {
          const u = x/width, v = y/height
          const face = ((u-.5)/.11)**2 + ((v-.28)/.24)**2 < 1
          const shirt = ((u-.5)/.31)**2 + ((v-1)/.52)**2 < 1
          source.set(face ? [.84,.61,.44,1] : shirt ? [.2,.21,.3,1] : [u,v,.64,1], 4 * (y*width+x))
        }
        const input = gpu.tensor(height,width,4,source)
        const stock = new lib.TierModel(gpu,input,weights.base,weights.wrapper,config.wrapper,config.base)
        const model = createNetwork(gpu,input,weights,config,lib,pass,target,sampler)
        if (model.steps.at(-1).program) throw Error('Fusion was rejected')
        async function read(graph) {
          graph.run()
          const data = await gpu.readback(graph.output)
          // WebGLBackend has already expanded its FP16 readback to floats.
          if (gl.getError() !== gl.NO_ERROR || !(data instanceof Float32Array) || data.length !== source.length) {
            throw Error('Invalid output')
          }
          for (let i=0; i<data.length; i+=4) {
            if (!(data[i]>=0 && data[i]<=1)) throw Error('Invalid mask opacity')
          }
          return data
        }
        const reference = await read(stock)
        function compare(actual) {
          let total = 0, max = 0
          for (let i=0; i<actual.length; i+=4) {
            const error = Math.abs(reference[i]-actual[i])
            total += error
            max = Math.max(max,error)
          }
          return { mean:total / (width*height), max }
        }
        const fused = compare(await read(model))
        const result = {width,height,fused}
        if (model.optimize) {
          const start = performance.now()
          while (model.optimize() && performance.now()-start < 20000) {
            await new Promise(resolve => setTimeout(resolve,5))
          }
          if (model.optimize()) throw Error('Shader specialization timed out')
          result.specialized = compare(await read(model))
        }
        return result
      } finally { gpu.destroy() }
    }, { width,height })
    console.log(JSON.stringify(row))
    for (const error of [row.fused, row.specialized].filter(Boolean)) {
      assert.ok(error.mean < .001 && error.max < .02)
    }
  }
} finally { await browser.close() }
