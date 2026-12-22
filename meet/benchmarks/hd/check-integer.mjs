// Load real production modules in Edge without a camera, server or network.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const root = fileURLToPath(new URL('../../',import.meta.url))
const url = 'http://127.0.0.1:4173/meet/'
const browser = await chromium.launch({executablePath:process.env.CHROME_PATH || undefined})
try {
  const page=await browser.newPage({serviceWorkers:'block'})
  await page.route('**/*',route=>{
    const target=route.request().url()
    if(target===url) return route.fulfill({contentType:'text/html',body:'<!doctype html>'})
    const path=resolve(root,target.slice(url.length))
    if(!target.startsWith(url)||!path.startsWith(resolve(root)+sep)||!/[.](js|bin)$/.test(path)) return route.abort()
    return route.fulfill({path})
  })
  await page.goto(url)
  const supported=await page.evaluate(async()=>{
    const gpu=navigator.gpu
    const adapter=await gpu?.requestAdapter()
    return !!(adapter && !adapter.info?.isFallbackAdapter && globalThis.Float16Array &&
      adapter.features.has('shader-f16') && gpu.wgslLanguageFeatures?.has('packed_4x8_integer_dot_product'))
  })
  if(!supported) throw Error('This hardware check requires WebGPU with FP16 and packed integer dot products')
  for(const [width,height,mode,learned] of [[448,256,'blur',true],[288,512,'replace',true],
    [512,288,'blur',true],[256,448,'replace',true],[384,224,'blur',true],[448,256,'blur',false]]) {
    const row=await page.evaluate(async({width,height,mode,learned})=>{
      const lib=await import('./vendor/background-effects/longpipe/model.js')
      const {createGpuEffect}=await import('./longpipe-webgpu.js')
      const bytes=await (await fetch('./vendor/background-effects/longpipe/model_small.f16.bin')).arrayBuffer()
      const weights=lib.loadWeightsFromBinary(bytes)
      const canvas=new OffscreenCanvas(width*2,height*2)
      const ctx=canvas.getContext('2d',{willReadFrequently:true})
      const stripe=ctx.createLinearGradient(0,0,canvas.width,canvas.height)
      stripe.addColorStop(0,'#092855')
      stripe.addColorStop(1,'#ffd57c')
      ctx.fillStyle=stripe
      ctx.fillRect(0,0,canvas.width,canvas.height)
      const background=await createImageBitmap(canvas)
      const effect=await createGpuEffect({lib,config:lib.TIER_CONFIG.small,weights,width,height,mode,background,learned})
      try {
        for(let i=0;i<3;i++) {
          if(i===2) effect.resetHistory()
          const frame=await createImageBitmap(canvas)
          try {
            const output=await effect.render(frame,.15)
            ctx.drawImage(output,0,0)
            output.close()
          } finally {frame.close()}
        }
        await effect.sync()
        const pixel=x=>ctx.getImageData(x,x,1,1).data
        return {width,height,mode,learned,integer:effect.integer,range:pixel(height)[0]-pixel(3)[0]}
      } finally {effect.close();background.close()}
    },{width,height,mode,learned})
    console.log(row)
    assert.equal(row.integer,learned && Math.max(width,height)>=448)
    assert.ok(row.range>20)
  }
  // Simulate a driver that accepts pipeline creation but rejects the first
  // dispatch. The failed bitmap must never be returned to the caller.
  const source = await readFile(resolve(root,'longpipe-webgpu.js'),'utf8')
  const paths = []
  page.on('console', event => {
    if (event.text().startsWith('dispatch:')) paths.push(event.text())
  })
  for (const failBoth of [false,true]) {
    paths.length = 0
    const urlPattern = '**/longpipe-webgpu.js'
    const body = source.replace('await gpu.sync()', `await gpu.sync()
        console.log('dispatch:' + (integer ? 'int' : 'float'))
        if (integer || ${failBoth}) throw Error('Rejected first dispatch')`)
    assert.notEqual(source,body)
    await page.route(urlPattern,route=>route.fulfill({body,contentType:'application/javascript'}))
    const result = await page.evaluate(async()=>{
      const {startCompositeWorker} = await import('./longpipe-effects.js')
      const worker = await startCompositeWorker({backend:'webgpu',mode:'replace',width:448,height:256,
        learned:true,signal:new AbortController().signal})
      try {
        const canvas = document.createElement('canvas')
        canvas.width = 448
        canvas.height = 256
        const ctx = canvas.getContext('2d')
        ctx.fillStyle = '#e00000'
        ctx.fillRect(0,0,448,256)
        const output = await worker.render(canvas,.15,12000)
        ctx.drawImage(output,0,0)
        output.close()
        return ctx.getImageData(0,0,1,1).data[2] > 10 ? 'protected' : 'raw'
      } catch (err) { return err.message }
      finally { worker.close() }
    })
    assert.deepEqual(paths,['dispatch:int','dispatch:float'])
    assert.equal(result,failBoth ? 'Rejected first dispatch' : 'protected')
    console.log(result)
    await page.unroute(urlPattern)
  }
} finally { await browser.close() }
