// Timings measure the complete WebGPU graph. Upload and label scoring
// occur outside the timing loop. No network or camera capture.
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
import { resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { variant, beta15Integer } from './kernels16.mjs'
import assert from 'node:assert/strict'

const env=process.env
const { chromium }=createRequire(import.meta.url)(env.PLAYWRIGHT_PATH || 'playwright')
const root=fileURLToPath(new URL('../../',import.meta.url))
const url='http://127.0.0.1:4173/'
const modes=(env.MODES || 'fp16,int,coarse,compact,tile,cache').split(',')
assert.equal(new Set(modes).size,modes.length)
for(const key of ['WIDTH','HEIGHT','COUNT','ROUNDS','BATCH']) {
  if(env[key])assert.ok(Number.isSafeInteger(+env[key]) && +env[key]>0,key)
}
const dir=resolve(env.HD,env.SPLIT || 'distill/validation')
const frames=JSON.parse(await readFile(resolve(dir,env.SPLIT==='.'?'clips15.json':'manifest.json'),'utf8')).filter(x=>x.frame===undefined || x.frame===0 || x.frame===7).slice(0,+(env.COUNT || 4))
const sources=new Map()
assert.ok(frames.length>0)
for(const [i,f] of frames.entries()) for(const key of ['image','alpha']) {
  const path=resolve(dir,f[key])
  assert.ok(path.startsWith(dir+sep))
  sources.set(key+i,{body:await readFile(path)})
}
const original=beta15Integer()
const calibration=modes.some(m=>/correct|half/.test(m)) &&
  JSON.parse(await readFile(resolve(env.HD,'time/int-moments.json'),'utf8'))
for(const name of modes) if(!['stock','fp16'].includes(name))
  sources.set('kernel/'+name,{body:variant(original,name,calibration),contentType:'text/javascript'})
const browser=await chromium.launch({executablePath:env.CHROME_PATH || undefined})
try {
  const page=await browser.newPage({serviceWorkers:'block'})
  page.on('console',m=>console.log(m.text()))
  await page.route('**/*',async route=>{
    const u=route.request().url()
    if(u===url) return route.fulfill({body:'<!doctype html>',contentType:'text/html'})
    if(!u.startsWith(url))return route.abort()
    const path=u.slice(url.length)
    if(sources.has(path))return route.fulfill(sources.get(path))
    if(!/^(vendor\/background-effects\/longpipe|benchmarks\/hd)\/[\w.-]+\.(js|bin)$/.test(path))return route.abort()
    return route.fulfill({path:resolve(root,path)})
  })
  await page.goto(url)
  await page.evaluate(async ({modes,width:w,height:h,count,rounds,batch,hd})=>{
    const lib=await import('./vendor/background-effects/longpipe/model.js')
    const {tuneBackend}=await import('./benchmarks/hd/int-network.js')
    const {tuneHead}=await import('./benchmarks/hd/int-head.js')
    const weights=lib.loadWeightsFromBinary(await (await fetch('./vendor/background-effects/longpipe/model_small.f16.bin')).arrayBuffer())
    if(hd){
      const values=new Uint16Array(await (await fetch('./vendor/background-effects/longpipe/model_hd.f16.bin')).arrayBuffer())
      const {bottleneck,decoder}=weights.base
      let n=0
      for(const layer of [bottleneck,...decoder.blocks.flatMap(x=>[x.conv1,x.conv2]),decoder.finalUpsample,weights.wrapper.expandFeat,weights.wrapper.upCombine]){
        for(const key of ['weights','bias']) {
          layer[key]=values.subarray(n,n+layer[key].length)
          n+=layer[key].length
        }
      }
      if(n!==values.length) throw Error('HD weights')
    }
    const adapter=await navigator.gpu.requestAdapter()
    if(!adapter || adapter.info?.isFallbackAdapter || adapter.isFallbackAdapter) throw Error('Hardware WebGPU required')
    const device=await adapter.requestDevice({requiredFeatures:['shader-f16']})
    const errors=[]
    device.addEventListener('uncapturederror',e=>{errors.push(e.error.message);console.error(e.error.message)})
    const ctx=new OffscreenCanvas(w,h).getContext('2d',{willReadFrequently:true})
    async function pixels(path){
      const im=await createImageBitmap(await (await fetch(path)).blob())
      ctx.drawImage(im,0,0,w,h)
      im.close()
      return ctx.getImageData(0,0,w,h).data
    }
    const inputs=[]
    for(let i=0;i<count;i++) inputs.push([Float16Array.from(await pixels('image'+i),v=>v/255),await pixels('alpha'+i)])
    const cfg=lib.TIER_CONFIG.small
    const ref=[],baseline=[],compact=[],trials=[]
    for(const name of new Set(['stock',...modes])){
      device.pushErrorScope('validation')
      const gpu=await lib.WebGPUBackend.create({device,canvas:new OffscreenCanvas(w,h),dtype:'f16'})
      const input=gpu.tensor(h,w,4)
      if(name==='fp16'){
        tuneBackend(gpu,{mode:'fusedFloat'})
        tuneHead(gpu,{spatialPasses:true,precise:true})
      } else if(name!=='stock'){
        if(!(await import('./kernel/'+name)).installIntegerKernels(gpu)) throw Error('Unsupported device')
      }
      const expand=[]
      const build=gpu.ops.DepthwiseConv2d
      gpu.ops.DepthwiseConv2d=(x,...args)=>{
        if(x.bytes) expand.push(x.buffer.size)
        return build(x,...args)
      }
      const model=new lib.TierModel(gpu,input,weights.base,weights.wrapper,cfg.wrapper,cfg.base)
      let error=0,delta=0,max=0,missing=0,excess=0,fg=0,bg=0
      let absChange=0,peakChange=0,edgeError=0,edgeCount=0
      for(const [i,[x,a]] of inputs.entries()){
        device.queue.writeBuffer(input.buffer,0,x)
        model.run()
        const y=await gpu.readback(model.output)
        ref[i]??=y
        if(name==='int')baseline[i]=y
        if(name==='compact')compact[i]=y
        const exact=['compact+link','compact+pair','compact+stripe'].includes(name)
        for(let j=0;j<a.length;j+=4) {
          if(exact && compact[i] && y[j]!==compact[i][j]) throw Error('Mismatch at '+name+' '+i+' '+j)
          const d=Math.abs(y[j]-ref[i][j])
          error+=Math.abs(y[j]-a[j]/255)
          if(baseline[i]){
            const change=Math.abs(y[j]-baseline[i][j])
            absChange+=change
            peakChange=Math.max(peakChange,change)
          }
          if((a[j]>4 && a[j]<251) || (j/4%w>0 && Math.abs(a[j]-a[j-4])>=64) ||
              (j>=w*4 && Math.abs(a[j]-a[j-w*4])>=64)){
            edgeError+=Math.abs(y[j]-a[j]/255)
            edgeCount++
          }
          delta+=d
          max=Math.max(max,d)
          if(a[j]>250){missing+=1-y[j];fg++}
          if(a[j]<5){excess+=y[j];bg++}
        }
      }
      const issue=await device.popErrorScope()
      if(issue) throw Error(issue.message)
      if(!Number.isFinite(delta+error))throw Error('Invalid output')
      const n=w*h*count
      console.log(JSON.stringify({name,w,h,count,hd,mae:error*100/n,delta:delta*100/n,max,missing:100*missing/fg,excess:100*excess/bg,
        edge:edgeCount?100*edgeError/edgeCount:undefined,
        ...(baseline.length?{intDelta:absChange*100/n,intMax:peakChange}:{}),
        compressed:expand.length,bytes:expand.reduce((a,b)=>a+b,0)}))
      if(modes.includes(name))trials.push({name,gpu,model,times:[]})
    }
    for(let r=-1;r<rounds;r++){
      const order=r%2?[...trials].reverse():trials
      for(const {model,gpu,times} of order){
        const start=performance.now()
        for(let i=0;i<batch;i++)model.run()
        await gpu.sync()
        if(r>=0)times.push(+((performance.now()-start)/batch).toFixed(4))
      }
    }
    for(const {name,times} of trials)console.log(JSON.stringify({name,times,batch}))
    if(errors.length)throw Error(errors.join('\n'))
    device.destroy()
  },{modes,width:+env.WIDTH||448,height:+env.HEIGHT||256,rounds:+env.ROUNDS||4,batch:+env.BATCH||6,count:frames.length,hd:env.HD16==='1'})
} finally {await browser.close()}
