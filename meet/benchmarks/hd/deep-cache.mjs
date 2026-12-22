// Export Longpipe Small encoder taps for local decoder training.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import { loadWeightsFromBinary } from '../../vendor/background-effects/longpipe/model.js'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const root = fileURLToPath(new URL('../../', import.meta.url))
const origin = 'http://127.0.0.1:4173/meet/'
const { DISTILL_ROOT, DEEP, CHROME_PATH } = process.env
assert.ok(DISTILL_ROOT && DEEP, 'Set DISTILL_ROOT and DEEP')
const wide = Number(process.env.DEEP_WIDTH || 640)
const narrow = ({448:256,512:288,640:384})[wide]
assert.ok(narrow, 'Use DEEP_WIDTH 448, 512 or 640')
await mkdir(DEEP, { recursive:true })
await writeFile(resolve(DEEP,'shape.json'), JSON.stringify([wide,narrow]))
const small = await readFile(resolve(root,'vendor/background-effects/longpipe/model_small.f16.bin'))
const { base, wrapper } = loadWeightsFromBinary(small.buffer.slice(small.byteOffset,small.byteOffset+small.byteLength))
const { bottleneck, decoder:{blocks,finalUpsample} } = base
const { expandFeat, upCombine } = wrapper
const params = { base:{ bottleneck, decoder:{blocks,finalUpsample} }, wrapper:{expandFeat,upCombine} }
await writeFile(resolve(DEEP,'initial.json'), JSON.stringify(params,(_,v)=>ArrayBuffer.isView(v)?[...v]:v))
const browser = await chromium.launch({ executablePath:CHROME_PATH || undefined })
const seen = new Set()
try {
  for (const split of ['validation','training']) {
    const dir = resolve(DISTILL_ROOT,split)
    const rows = JSON.parse(await readFile(resolve(dir,'manifest.json'),'utf8'))
    const files = new Map()
    for (const {sourceRow:id,image} of rows) {
      assert.ok(Number.isInteger(id) && id >= 70)
      assert.ok(!seen.has(id), 'Choose disjoint source rows for the two caches')
      seen.add(id)
      const path = resolve(dir,image)
      assert.ok(path.startsWith(dir+sep))
      files.set('picture/'+id,path)
    }
    const page = await browser.newPage({serviceWorkers:'block'})
    let done = 0
    await page.route('**/*',async route => {
      const url = route.request().url()
      if (!url.startsWith(origin)) return route.abort()
      const item = url.slice(origin.length)
      if (route.request().method() === 'POST' && /^taps\/\d+$/.test(item)) {
        const id = Number(item.split('/')[1])
        const data = route.request().postDataBuffer()
        // Three encoder skips, plus five reference stages for the parity check.
        const expected = wide*narrow*2*(24/64 + 40/256 + 112/1024 + (wide === 640 ? 0 : 6) +
          (id === 70 ? 128/1024 + 128/256 + 64/64 : 0))
        assert.ok(files.has('picture/'+id) && data.length === expected)
        await writeFile(resolve(DEEP,id+'.bin'),data)
        if (++done % 10 === 0 || done === 1) console.log(split,done,data.length,new Date().toISOString())
        return route.fulfill({status:204})
      }
      if (!item) return route.fulfill({contentType:'text/html',body:'<!doctype html>'})
      if (files.has(item)) return route.fulfill({path:files.get(item)})
      const path = resolve(root,item)
      if (!path.startsWith(root) || !/\.(js|bin)$/.test(path)) return route.abort()
      return route.fulfill({path})
    })
    await page.goto(origin)
    rows.sort((a,b)=>Number(a.width<a.height)-Number(b.width<b.height))
    await page.evaluate(async ({rows,wide,narrow}) => {
      const lib = await import('./vendor/background-effects/longpipe/model.js')
      const { createGpuEffect } = await import('./benchmarks/hd/renderer.js')
      const { outputSize } = await import('./background-effects.js')
      const { createTemporalMatte } = await import('./background-models.js')
      const weights = lib.loadWeightsFromBinary(await (await fetch('./vendor/background-effects/longpipe/model_small.f16.bin')).arrayBuffer())
      let renderer, portrait, core, gl, fbo
      const config = { ...lib.TIER_CONFIG.small, base:class extends lib.TIER_CONFIG.small.base {
        constructor(...args) { super(...args); core=this }
      } }
      function extract(id) {
        const taps = [...core.encoderTaps]
        if (id === 70) taps.push(core.bottleneck.output,core.dec0.concatConvOp.output,core.dec0.output,core.dec1.concatConvOp.output,core.dec1.output)
        const features = wide === 640 ? null : new Float16Array(renderer.trainingFeatures())
        const buffer = new Float16Array(taps.reduce((n,t)=>n+t.h*t.w*t.c,features?.length || 0))
        let offset = 0
        gl.bindFramebuffer(gl.FRAMEBUFFER,fbo)
        for (const t of taps) {
          const data = new Float32Array(t.h*t.w*t.c)
          gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,t.texture,0)
          gl.readPixels(0,0,t.w*t.c/4,t.h,gl.RGBA,gl.FLOAT,data)
          if (gl.getError() !== gl.NO_ERROR) throw Error('Encoder tap read failed')
          buffer.set(data,offset)
          offset += data.length
        }
        if (features) buffer.set(features,offset)
        return buffer.buffer
      }
      try {
        for (const {sourceRow:id} of rows) {
          const photo = new Image()
          photo.src = 'picture/'+id
          await photo.decode()
          const {width:w,height:h} = outputSize(photo.width,photo.height,720)
          if (portrait !== (w<h)) {
            portrait = w<h
            renderer?.close()
            const width = portrait ? narrow : wide, height = portrait ? wide : narrow
            const surface = new OffscreenCanvas(width,height)
            renderer = createGpuEffect({lib,config,weights,createTemporalMatte,width,height,
              mode:'blur',options:{mask:true,surface}})
            gl = surface.getContext('webgl2')
            fbo = gl.createFramebuffer()
          }
          const input = new OffscreenCanvas(w,h)
          input.getContext('2d',{alpha:false}).drawImage(photo,0,0,w,h)
          const frame = new VideoFrame(input,{timestamp:0})
          try {
            renderer.reset()
            renderer.render(frame,.15)
          } finally { frame.close() }
          const result = await fetch('taps/'+id,{method:'POST',body:extract(id)})
          if (!result.ok) throw Error('Failed to save encoder features')
        }
      } finally { renderer?.close() }
    },{rows,wide,narrow})
    await page.close()
    assert.equal(done,rows.length)
  }
} finally { await browser.close() }
