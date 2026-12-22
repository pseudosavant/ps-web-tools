// Browser comparison of complete segmentation networks. A local training or
// validation image is optional. Timings exclude transfers and postprocessing.
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'

const { PLAYWRIGHT_PATH, CHROME_PATH, INT_IMAGE } = process.env
const { chromium } = createRequire(import.meta.url)(PLAYWRIGHT_PATH || 'playwright')
const root = new URL('../../', import.meta.url)
const home = 'http://127.0.0.1:4173/'
const browser = await chromium.launch({ executablePath: CHROME_PATH || undefined })
try {
  const page = await browser.newPage({ serviceWorkers:'block' })
  page.on('console', msg => console.log(msg.text()))
  await page.route('**/*', async route => {
    const url = route.request().url()
    if (url === home) return route.fulfill({contentType:'text/html',body:'<!doctype html>'})
    if (url === home+'chart' && INT_IMAGE) return route.fulfill({body:await readFile(INT_IMAGE)})
    const path = url.slice(home.length)
    if (!url.startsWith(home) || !/^(?:vendor\/background-effects\/longpipe|benchmarks\/hd)\/[\w.-]+\.(?:js|bin)$/.test(path)) return route.abort()
    return route.fulfill({ body:await readFile(fileURLToPath(new URL(path, root))),
      contentType:path.endsWith('.js') ? 'text/javascript' : 'application/octet-stream' })
  })
  await page.goto(home)
  await page.evaluate(async ({ image, modes, width, height, rounds, batch, calibration }) => {
    const lib = await import('./vendor/background-effects/longpipe/model.js')
    const { tuneBackend } = await import('./benchmarks/hd/int-network.js')
    const { tuneHead } = await import('./benchmarks/hd/int-head.js')
    const buf = await (await fetch('./vendor/background-effects/longpipe/model_small.f16.bin')).arrayBuffer()
    const weights = lib.loadWeightsFromBinary(buf)
    const config = lib.TIER_CONFIG.small
    const adapter = await navigator.gpu.requestAdapter()
    const half = adapter.features.has('shader-f16')
    const device = await adapter.requestDevice({requiredFeatures:half?['shader-f16']:[]})
    const dtype = half ? 'f16' : 'f32'
    const errors = []
    device.addEventListener('uncapturederror', e=>{errors.push(e.error.message);console.log(e.error.message)})
    const values = new Float32Array(width*height*4)
    if (image) {
      const src = await createImageBitmap(await (await fetch('./chart')).blob())
      const ctx = new OffscreenCanvas(width,height).getContext('2d')
      ctx.drawImage(src,0,0,width,height)
      const { data } = ctx.getImageData(0,0,width,height)
      for (let i=0;i<data.length;i++) values[i]=data[i]/255
      src.close()
    } else {
      for(let i=0;i<values.length;i++) values[i] = i%4===3 ? 1 : .5 + .4*Math.sin(i*.002)
    }
    const trials=[]
    let reference
    for (const name of new Set(['stock',...modes])) {
      const [mode, blocks, corrected, head] = name.split(':')
      const start = performance.now()
      device.pushErrorScope('validation')
      const gpu=await lib.WebGPUBackend.create({ device, canvas:new OffscreenCanvas(width,height),dtype })
      const input=gpu.tensor(height,width,4,values)
      if(corrected && !calibration) throw Error('Set INT_OUT to the calibration JSON')
      const layers=tuneBackend(gpu,{mode,blocks:+blocks,calibration:corrected ? calibration : null})
      if(head)tuneHead(gpu,{spatialPasses:head!=='up',precise:head==='precise'})
      const model=new lib.TierModel(gpu,input,weights.base,weights.wrapper,config.wrapper,config.base)
      model.run()
      const issue=await device.popErrorScope()
      if (issue) throw Error(issue.message)
      const y=await gpu.readback(model.output)
      reference ??= y
      let mae=0,max=0,mean=0
      for(let i=0;i<y.length;i+=4) {
        const d=Math.abs(reference[i]-y[i])
        max=Math.max(max,d)
        mae+=d
        mean+=y[i]
      }
      mae/=width*height
      mean/=width*height
      if (!Number.isFinite(mean) || (mode==='float' && mae>.002)) throw Error('Invalid output '+name+' '+mae)
      console.log(JSON.stringify({name,dtype,width,height,mae,max,mean,layers:layers.length,
        q:layers.filter(l=>l.integer).length, initMs:performance.now()-start}))
      if (modes.includes(name)) trials.push({name,gpu,model,times:[]})
    }
    for(let r=-1;r<rounds;r++) {
      for (const {model,gpu,times} of trials) {
        const start=performance.now()
        for(let i=0;i<batch;i++) model.run()
        await gpu.sync()
        if(r>=0) times.push((performance.now()-start)/batch)
      }
      trials.push(trials.shift())
    }
    for(const {name,times} of trials) {
      const sorted=[...times].sort((a,b)=>a-b)
      const median=(sorted[Math.floor((rounds-1)/2)]+sorted[Math.floor(rounds/2)])/2
      console.log(JSON.stringify({name,times:times.map(v=>+v.toFixed(3)),median}))
    }
    if(errors.length) throw Error(errors.join('\n'))
    device.destroy()
  }, { image:!!INT_IMAGE, modes:(process.env.MODES||'stock,float,int,late').split(','),
    width:+process.env.WIDTH||448, height:+process.env.HEIGHT||256,
    rounds:+process.env.ROUNDS||5,batch:+process.env.BATCH||8,
    calibration:process.env.INT_OUT && JSON.parse(await readFile(process.env.INT_OUT,'utf8')) })
} finally { await browser.close() }
