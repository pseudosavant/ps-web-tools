// Local-only training cache. The final test set is never read by this tool.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import { loadWeightsFromBinary } from '../../vendor/background-effects/longpipe/model.js'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const root = fileURLToPath(new URL('../../', import.meta.url))
const origin = 'http://127.0.0.1:4173/meet/'
const { DISTILL_ROOT, XL_WEIGHTS, CHROME_PATH } = process.env
const features = process.env.FEATURES === '1'
assert.ok(DISTILL_ROOT && XL_WEIGHTS, 'Set DISTILL_ROOT and XL_WEIGHTS')
if (features) {
  const small = await readFile(resolve(root,'vendor/background-effects/longpipe/model_small.f16.bin'))
  const { wrapper } = loadWeightsFromBinary(small.buffer.slice(small.byteOffset,small.byteOffset+small.byteLength))
  const initial = { expandFeat:wrapper.expandFeat, upCombine:wrapper.upCombine }
  await writeFile(resolve(DISTILL_ROOT,'initial.json'),JSON.stringify(initial,
    (_,value) => ArrayBuffer.isView(value) ? [...value] : value))
}
const xl = await readFile(XL_WEIGHTS)
assert.equal(createHash('sha256').update(xl).digest('hex'), '4f25cb0c267d8966329ea7882afd42a64856786d5de1a276b67eb20f42043fe4')
const browser = await chromium.launch({ executablePath: CHROME_PATH || undefined })
try {
  for (const split of features ? ['validation','training'] : ['training','validation']) {
    const dir = resolve(DISTILL_ROOT,split)
    const cache = resolve(dir,features ? 'features' : 'cache')
    await mkdir(cache,{ recursive:true })
    const rows = JSON.parse(await readFile(resolve(dir,'manifest.json'),'utf8'))
    const files = new Map([['fixture/xl.bin',resolve(XL_WEIGHTS)]])
    for (const row of rows) {
      assert.ok(Number.isInteger(row.sourceRow) && row.sourceRow >= 70)
      for (const type of ['image','alpha']) {
        const key = 'training/' + row.sourceRow + '/' + type
        const path = resolve(dir,row[type])
        assert.ok(!files.has(key) && path.startsWith(dir+sep))
        files.set(key,path)
      }
    }
    const page = await browser.newPage({ serviceWorkers:'block' })
    page.on('console',m=>{ if (m.type() === 'error') console.error(m.text().slice(0,300)) })
    let done = 0
    await page.route('**/*',async route => {
      const url = route.request().url()
      if (!url.startsWith(origin)) return route.abort()
      const item = url.slice(origin.length)
      if (features && route.request().method() === 'POST' && /^decoder\/\d+$/.test(item)) {
        const id = Number(item.split('/')[1])
        const data = route.request().postDataBuffer()
        assert.ok(rows.some(row => row.sourceRow === id) && data.length === 640*384*6*2)
        await writeFile(resolve(cache,id+'.bin'),data)
        if (++done % 10 === 0 || done === 1) console.log(split,done,rows.length,new Date().toISOString())
        return route.fulfill({ status:204 })
      }
      if (!item) return route.fulfill({ contentType:'text/html',body:'<!doctype html>' })
      if (files.has(item)) return route.fulfill({ path:files.get(item) })
      const path = resolve(root,item)
      if (!path.startsWith(root) || !/\.(js|bin)$/.test(path)) return route.abort()
      return route.fulfill({ path })
    })
    await page.exposeFunction('saveTrainingPair',async (id,data) => {
      assert.ok(rows.some(row => row.sourceRow === id))
      for (const kind of ['mask','target']) {
        assert.ok(data[kind].startsWith('data:image/png;base64,'))
        const filename = id + (kind === 'target' ? '-target' : '') + '.png'
        await writeFile(resolve(cache,filename),Buffer.from(data[kind].split(',')[1],'base64'))
      }
      if (++done % 10 === 0 || done === 1) console.log(split,done,rows.length,new Date().toISOString())
    })
    await page.goto(origin)
    rows.sort((a,b)=> Number(a.width<a.height)-Number(b.width<b.height))
    if (features) await page.evaluate(async rows => {
      const lib = await import('./vendor/background-effects/longpipe/model.js')
      const { createGpuEffect } = await import('./benchmarks/hd/renderer.js')
      const { outputSize } = await import('./background-effects.js')
      const { createTemporalMatte } = await import('./background-models.js')
      const weights = lib.loadWeightsFromBinary(await (await fetch('./vendor/background-effects/longpipe/model_small.f16.bin')).arrayBuffer())
      let renderer, portrait
      try {
        for (const {sourceRow:id} of rows) {
          const photo = new Image()
          photo.src = 'training/'+id+'/image'
          await photo.decode()
          const { width:w,height:h } = outputSize(photo.width,photo.height,720)
          if (portrait !== (w<h)) {
            portrait = w<h
            renderer?.close()
            renderer = createGpuEffect({
              lib, config:lib.TIER_CONFIG.small, weights, createTemporalMatte,
              width: portrait ? 384 : 640, height: portrait ? 640 : 384,
              mode:'blur', options:{mask:true}
            })
          }
          const input = new OffscreenCanvas(w,h)
          input.getContext('2d',{alpha:false}).drawImage(photo,0,0,w,h)
          const frame = new VideoFrame(input,{timestamp:0})
          renderer.reset()
          renderer.render(frame,.15).close()
          frame.close()
          // Playwright intercepts this local URL and saves the binary data.
          const result = await fetch('decoder/'+id,{method:'POST',body:renderer.trainingFeatures()})
          if (!result.ok) throw Error('Failed to save decoder features')
        }
      } finally { renderer?.close() }
    },rows)
    else await page.evaluate(async rows => {
      const { createLabWorker } = await import('./benchmarks/hd/client.js')
      const { outputSize } = await import('./background-effects.js')
      const candidates = [{},{ shape:[640,384] },{ xl:true }]
      const workers = candidates.map(()=>createLabWorker())
      function surface(w,h) {
        const canvas = document.createElement('canvas')
        canvas.width = w
        canvas.height = h
        return canvas.getContext('2d',{alpha:false,willReadFrequently:true})
      }
      let portrait
      try {
        for (const {sourceRow:id} of rows) {
          const photo = new Image(), label = new Image()
          photo.src = 'training/'+id+'/image'
          label.src = 'training/'+id+'/alpha'
          await Promise.all([photo.decode(),label.decode()])
          const { width:w, height:h } = outputSize(photo.width,photo.height,720)
          if (portrait !== (w<h)) {
            portrait = w<h
            for (const [i,worker] of workers.entries()) {
              await worker.init({ ...candidates[i], mask:true, learned:true },portrait)
            }
          }
          const ctx = surface(w,h)
          ctx.drawImage(label,0,0,w,h)
          const target = ctx.canvas.toDataURL()
          ctx.drawImage(photo,0,0,w,h)
          const scratch = surface(w,h)
          const packed = scratch.createImageData(w,h)
          for (const [i,worker] of workers.entries()) {
            const input = new VideoFrame(ctx.canvas,{timestamp:0})
            const { output } = await worker.render(input,0,{reset:true})
            scratch.drawImage(output,0,0)
            output.close()
            const pixels = scratch.getImageData(0,0,w,h).data
            for (let p=0;p<pixels.length;p+=4) {
              packed.data[p+i] = pixels[p]
              packed.data[p+3] = 255
            }
          }
          scratch.putImageData(packed,0,0)
          await window.saveTrainingPair(id,{ mask:scratch.canvas.toDataURL(),target })
        }
      } finally { for (const worker of workers) worker.close() }
    },rows)
    await page.close()
    assert.equal(done,rows.length)
  }
} finally { await browser.close() }
