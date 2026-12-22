// Compute pre-quantization tensor sensitivity on private portrait inputs.
// Never include input pixels or per-example features in the published data.
import { createRequire } from 'node:module'
import { readFile,writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
const { DISTILL_ROOT, INT_OUT, PLAYWRIGHT_PATH, CHROME_PATH } = process.env
const root = new URL('../../', import.meta.url)
const home = 'http://127.0.0.1:4173/'
const dir=resolve(DISTILL_ROOT,'training')
const files=JSON.parse(await readFile(resolve(dir,'manifest.json'),'utf8'))
const images=Array.from({length:+process.env.COUNT||8},(_,i)=>files[(i*17+3)%files.length].image)
const { chromium }=createRequire(import.meta.url)(PLAYWRIGHT_PATH || 'playwright')
const browser=await chromium.launch({executablePath:CHROME_PATH || undefined})
try {
  const page=await browser.newPage({serviceWorkers:'block'})
  page.on('console',msg=>console.log(msg.text()))
  await page.route('**/*',async route=>{
    const url=route.request().url()
    if(url===home)return route.fulfill({contentType:'text/html',body:'<!doctype html>'})
    const path=url.slice(home.length)
    if(!url.startsWith(home)) return route.abort()
    if(images.includes(path)) return route.fulfill({body:await readFile(resolve(dir,path))})
    if(!/^(?:vendor\/background-effects\/longpipe|benchmarks\/hd)\/[\w.-]+\.(?:js|bin)$/.test(path)) return route.abort()
    return route.fulfill({body:await readFile(new URL(path,root)),contentType:path.endsWith('.js')?'text/javascript':'application/octet-stream'})
  })
  await page.goto(home)
  const data=await page.evaluate(async images=>{
    const lib=await import('./vendor/background-effects/longpipe/model.js')
    const {tuneBackend,quantizeRows}=await import('./benchmarks/hd/int-network.js')
    const weights=lib.loadWeightsFromBinary(await (await fetch('./vendor/background-effects/longpipe/model_small.f16.bin')).arrayBuffer())
    const adapter=await navigator.gpu.requestAdapter()
    const device=await adapter.requestDevice({requiredFeatures:['shader-f16']})
    const width=448,height=256
    const gpu=await lib.WebGPUBackend.create({device,canvas:new OffscreenCanvas(width,height),dtype:'f16'})
    const input=gpu.tensor(height,width,4)
    const inspect=[],active=new Set()
    const layers=tuneBackend(gpu,{mode:'int',inspect,active})
    const {wrapper,base}=lib.TIER_CONFIG.small
    const model=new lib.TierModel(gpu,input,weights.base,weights.wrapper,wrapper,base)
    const ctx=new OffscreenCanvas(width,height).getContext('2d',{willReadFrequently:true})
    const stats=layers.map(({c})=>({count:0,mean:new Float64Array(c),rms:new Float64Array(c),rounded:new Float64Array(c),delta:0}))
    for(const file of images){
      const image=await createImageBitmap(await(await fetch(file)).blob())
      ctx.drawImage(image,0,0,width,height)
      image.close()
      const values=Float16Array.from(ctx.getImageData(0,0,width,height).data,b=>b/255)
      device.queue.writeBuffer(input.buffer,0,values)
      active.clear()
      model.run()
      const ref=await gpu.readback(model.output)
      const tensors=await Promise.all(inspect.map(({x})=>gpu.readback(x)))
      for(const {index,c,o,relu} of layers){
        const data=tensors[index], t=stats[index]
        for(let p=0;p<data.length;p+=c){
          let scale=6/255
          if(relu){
            let peak=.00001
            for(let k=0;k<c;k++)peak=Math.max(peak,Math.abs(data[p+k]))
            scale=peak/127
          }
          for(let k=0;k<c;k++){
            const x=data[p+k]
            t.mean[k]+=x
            t.rms[k]+=x*x
            const a=x/scale
            t.rounded[k]+=scale*(a-Math.floor(a)===.5?2*Math.round(a/2):Math.round(a))
          }
          t.count++
        }
        active.clear()
        active.add(index)
        model.run()
        const alt=await gpu.readback(model.output)
        let diff=0
        for(let p=0;p<alt.length;p+=4)diff+=Math.abs(alt[p]-ref[p])
        t.delta+=diff/(width*height*images.length)
      }
      console.log('Completed',images.indexOf(file)+1)
    }
    const results=layers.map(({index,c,o,n,relu})=>{
      const layer=inspect[index].layer
      const t=stats[index]
      const w=layer.weights
      const full=new Float16Array(w.buffer,w.byteOffset,w.length)
      const {packed,scales}=quantizeRows(layer)
      const bias=[]
      for(let j=0;j<o;j++){
        let delta=0
        for(let k=0;k<c;k++){
          const base=(j>>2)*4*c
          const weight=full[base+k*4+(j&3)]
          const q=packed[base+(k>>2)*16+(j&3)*4+(k&3)]*scales[j]
          delta+=weight*t.mean[k]-q*t.rounded[k]
        }
        bias.push(+(delta/t.count).toPrecision(6))
      }
      return {index,c,o,n,relu,macs:c*o*n,delta:t.delta,bias}
    })
    device.destroy()
    return results
  },images)
  for(const {index,c,o,macs,delta} of data)console.log(index,c,o,macs,delta.toPrecision(3))
  if(INT_OUT)await writeFile(INT_OUT,JSON.stringify(data))
} finally {await browser.close()}
