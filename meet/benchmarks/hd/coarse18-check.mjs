// Match the CPU training approximation against the actual packed first
// stage. All input buffers stay inside this local, intercepted browser tab.
import {createRequire} from 'node:module'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import assert from 'node:assert/strict'
import {baseline18} from './kernel18.mjs'
import {coarseKernel18} from './coarse18.mjs'

const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright')
const hd=resolve(process.env.HD)
const match=resolve(hd,'round18/encoder/match')
const model=fileURLToPath(new URL('../../vendor/background-effects/longpipe/',import.meta.url))
const at='http://127.0.0.1:4173/'
const shapes=JSON.parse(await readFile(resolve(match,'manifest.json'),'utf8'))
assert.ok(shapes.length===16 && shapes.every(([w,h])=>[512*288,576*320].includes(w*h)))
const kernel=coarseKernel18(await baseline18())
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH||undefined})
try{
  const page=await browser.newPage({serviceWorkers:'block'})
  await page.route('**/*',async route=>{
    const url=route.request().url()
    if(!url.startsWith(at))return route.abort()
    const key=url.slice(at.length)
    if(!key)return route.fulfill({contentType:'text/html',body:'<!doctype html>'})
    if(key==='kernel.js')return route.fulfill({contentType:'application/javascript',body:kernel})
    if(key==='scale.bin')return route.fulfill({path:resolve(hd,'round16/encoder/scale.bin')})
    if(/^\d{1,2}\.bin$/.test(key) && parseInt(key,10)<shapes.length)
      return route.fulfill({path:resolve(match,key)})
    if(/^(?:[\w-]+\.js|model_hd\.f16\.bin)$/.test(key))
      return route.fulfill({path:resolve(model,key)})
    return route.abort()
  })
  await page.goto(at)
  const rows=await page.evaluate(async shapes=>{
    const lib=await import('./model.js')
    const {installIntegerKernels}=await import('./kernel.js')
    const load=async name=>(await fetch(name)).arrayBuffer()
    const weights=lib.loadWeightsFromBinary(await load('scale.bin'))
    const values=new Uint16Array(await load('model_hd.f16.bin'))
    const {bottleneck,decoder}=weights.base
    let offset=0
    for(const layer of [bottleneck,...decoder.blocks.flatMap(x=>[x.conv1,x.conv2]),
                        decoder.finalUpsample,weights.wrapper.expandFeat,weights.wrapper.upCombine]){
      for(const k of ['weights','bias']){
        layer[k]=values.subarray(offset,offset+layer[k].length)
        offset+=layer[k].length
      }
    }
    if(offset!==values.length)throw Error('Incomplete HD weights')
    const cfg=lib.TIER_CONFIG.small
    const adapter=await navigator.gpu.requestAdapter()
    if(!adapter || adapter.isFallbackAdapter || adapter.info?.isFallbackAdapter)throw Error('Hardware WebGPU required')
    const device=await adapter.requestDevice({requiredFeatures:['shader-f16']})
    const failures=[]
    device.addEventListener('uncapturederror',e=>failures.push(e.error.message))
    try{
      const results=[],graphs=new Map()
      for(const [i,[w,h]] of shapes.entries()){
        device.pushErrorScope('validation')
        const shape=w+'x'+h
        if(!graphs.has(shape)){
          const gpu=await lib.WebGPUBackend.create({device,canvas:new OffscreenCanvas(w,h),dtype:'f16'})
          if(!installIntegerKernels(gpu))throw Error('Missing packed graph')
          const input=gpu.tensor(h,w,4)
          const graph=new lib.TierModel(gpu,input,weights.base,weights.wrapper,cfg.wrapper,cfg.base)
          graphs.set(shape,{gpu,input,graph})
        }
        const {gpu,input,graph}=graphs.get(shape)
        const raw=new Float16Array(await load(i+'.bin'))
        const n=w*h
        if(raw.length!==6*n)throw Error('Incorrect parity input')
        device.queue.writeBuffer(input.buffer,0,raw.subarray(0,4*n))
        graph.run()
        const y=await gpu.readback(graph.output)
        let approx=0,plain=0,max=0
        for(let p=0;p<n;p++){
          const diff=Math.abs(y[4*p]-raw[4*n+p])
          approx+=diff
          max=Math.max(max,diff)
          plain+=Math.abs(y[4*p]-raw[5*n+p])
        }
        const error=await device.popErrorScope()
        if(error || failures.length)throw Error(error?.message??failures.join(','))
        if(!Number.isFinite(approx+plain))throw Error('Invalid parity result')
        results.push({index:i,w,h,approx:100*approx/n,plain:100*plain/n,max:100*max})
      }
      return results
    } finally {device.destroy()}
  },shapes)
  const mean=k=>rows.reduce((sum,v)=>sum+v[k],0)/rows.length
  console.log(JSON.stringify({approx:mean('approx'),plain:mean('plain'),rows}))
}finally{await browser.close()}
