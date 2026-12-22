// Isolated WebGL timing and image differences with known, fixed mattes.
// Does not request camera access. No fixture data leaves the local process.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve, sep } from 'node:path'
import { beta14WebGL, transform } from './blur15.mjs'
import { blurStrength } from '../../background-settings.js'
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const home='http://127.0.0.1:4173/meet/'
const root=fileURLToPath(new URL('../../',import.meta.url))
// Keep the comparison identical after the actual app adopts a candidate.
const beta14 = name => execFileSync('git',['show','3ae27fb0fd24a894a89354e22ae773b8b7b35761:meet/'+name],
  {encoding:'utf8',cwd:root})
const baseline = beta14WebGL()
const worker = beta14('longpipe-worker.js')
const capture=worker.slice(0,worker.indexOf('// Compile one orientation'))+`
import {createCameraHistory} from './longpipe-history.js'
export async function cameraMask(gl,canvas,width,height) {
 const gpu=lib.WebGLBackend.create({ canvas,dtype:'f16' })
 const weights=await loadModel(false,true)
 const input=gpu.tensor(height,width,4), config=lib.TIER_CONFIG.small
 const model=new lib.TierModel(gpu,input,weights.base,weights.wrapper,config.wrapper,config.base)
 const history=createCameraHistory(gpu,input,model.output)
 return data=>{
   gl.bindTexture(gl.TEXTURE_2D,input.texture)
   gl.texSubImage2D(gl.TEXTURE_2D,0,0,0,width,height,gl.RGBA,gl.FLOAT,data)
   model.run()
   history.reset()
   return history.run()
 }
}`
const names=(process.env.VARIANTS || 'base,quad,quad+flat,exact,skip,solid,static,pyramid,quad+skip+static+pyramid,exact+static+pyramid').split(',')
const levels=(process.env.LEVELS || 'low,medium,very-high').split(',').map(k=>[k,blurStrength[k]])
assert.equal(names[0],'base')
assert.ok(levels.every(([,strength])=>Number.isFinite(strength) && strength>0))
const variants = new Map(names.map(name=>{
  const code=transform(baseline,name)
  const part=code.slice(0,code.indexOf('export function createGpuEffect'))
  const shader=code.slice(code.indexOf('    const finish = pass'),code.indexOf('    const stepUV = resize'))
  if(!shader.includes('uniform vec2 crop'))throw Error('Missing finish')
  return [name,part+`
export function prepare(gl) {
    const blur = backgroundBlur(gl)
${shader}
    return (src,matte,w,h,strength)=>{
      const bg=blur(src,matte,w,h,strength)
      gl.useProgram(finish.program)
      gl.uniform2f(crop,1,1)
      finish.draw(null,src,matte,bg)
    }
  }`]
}))
const assets=new Map()
const images=(process.env.IMAGES || 's1-015,s2-015,s3-015,s4-015').split(',')
if(process.env.FIXTURES_ROOT){
 for(const key of images){
   if(!/^[a-zA-Z0-9-]+$/.test(key))throw Error('Bad fixture name')
   for(const suffix of ['.png','-alpha.png']){
     assets.set(key+suffix,await readFile(resolve(process.env.FIXTURES_ROOT,key+suffix)))
   }
 }
}else images.length=0
const browser = await chromium.launch({ executablePath:process.env.CHROME_PATH || undefined })
try {
 const page=await browser.newPage({serviceWorkers:'block'})
 page.on('console',msg=>{if(msg.type()==='log')console.log(msg.text())})
 const {gpu}=await (await browser.newBrowserCDPSession()).send('SystemInfo.getInfo')
 console.log(JSON.stringify({browser:browser.version(),renderer:gpu.auxAttributes.glRenderer}))
 await page.route('**/*', route=>{
   const url=route.request().url()
   if(!url.startsWith(home))return route.abort()
   const key=url.slice(home.length)
   if(!key)return route.fulfill({contentType:'text/html',body:'<!doctype html>'})
   if(key==='capture')return route.fulfill({contentType:'application/javascript',body:capture})
   if(variants.has(key))return route.fulfill({contentType:'application/javascript',body:variants.get(key)})
   if(assets.has(key))return route.fulfill({contentType:'image/png',body:assets.get(key)})
   const path=resolve(root,key)
   if(path.startsWith(resolve(root)+sep)&&(path.endsWith('.js')||path.endsWith('.bin')))return route.fulfill({path})
   return route.abort()
 })
 await page.goto(home)
 await page.evaluate(async ({names,levels,images,rounds,batch,height,quality,real})=>{
   const width=Math.round(height*16/9), w=640,h=384
   const canvas=new OffscreenCanvas(width,height)
   const gl=canvas.getContext('webgl2',{antialias:false,depth:false,alpha:false,failIfMajorPerformanceCaveat:true})
   if(!gl?.getExtension('EXT_color_buffer_float'))throw Error('WebGL unavailable')
   const predict=real ? await (await import('./capture')).cameraMask(gl,canvas,w,h):null
   const all=[]
   for(const name of names)all.push([name,(await import('./'+name)).prepare(gl)])
   const sampler=gl.createSampler()
   gl.samplerParameteri(sampler,gl.TEXTURE_MIN_FILTER,gl.LINEAR)
   gl.samplerParameteri(sampler,gl.TEXTURE_MAG_FILTER,gl.LINEAR)
   gl.samplerParameteri(sampler,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE)
   gl.samplerParameteri(sampler,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE)
   for(let i=0;i<3;i++)gl.bindSampler(i,sampler)
   const rgb=gl.createTexture(), labelTexture=gl.createTexture()
   let mask
   const c=new OffscreenCanvas(width,height).getContext('2d',{willReadFrequently:true})
   const m=new OffscreenCanvas(w,h).getContext('2d',{willReadFrequently:true})
   const small=()=>m.getImageData(0,0,w,h).data
   async function image(url) {
     const img=new Image()
     img.src=url
     await img.decode()
     return img
   }
   async function load(key) {
     if(key==='chart') {
       c.fillStyle='#020202'
       c.fillRect(0,0,width,height)
       for(let i=0;i<width;i+=4){
         c.fillStyle=i%28===0?'#ffffff':'#ff3070'
         c.fillRect(i,0,2,height)
       }
       c.fillStyle='#2f81ff'
       c.fillRect(width*.5,0,width/2,height)
     }else c.drawImage(await image(key+'.png'),0,0,width,height)
     gl.bindTexture(gl.TEXTURE_2D,rgb)
     gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,c.canvas)
     m.drawImage(c.canvas,0,0,w,h)
     const colors=small()
     if(!predict && key!=='chart')m.drawImage(await image(key+'-alpha.png'),0,0,w,h)
     const label=small(),values=new Float32Array(w*h*4)
     for(let i=0;i<w*h;i++){
       const a=key==='chart'?Math.min(1,Math.max(0,.5+(i%w-w*.5+5*Math.sin(i/w*.4))/12)):label[4*i]/255
       values[4*i]=a
       for(let k=1;k<=3;k++)values[4*i+k]=colors[4*i+k-1]/255
     }
     mask=labelTexture
     if(predict && key!=='chart') {
       for(let i=0;i<w*h;i++){
         for(let k=0;k<3;k++)values[4*i+k]=colors[4*i+k]/255
         values[4*i+3]=1
       }
       for(let i=0;i<3;i++)gl.bindSampler(i,null)
       mask=predict(values)
       for(let i=0;i<3;i++)gl.bindSampler(i,sampler)
     }else{
       gl.bindTexture(gl.TEXTURE_2D,mask)
       gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA16F,w,h,0,gl.RGBA,gl.FLOAT,values)
     }
   }
   const sync=(n=1)=>{
     const data=new Uint8Array(n*4)
     gl.readPixels(0,0,n===1?1:width,n===1?1:height,gl.RGBA,gl.UNSIGNED_BYTE,data)
     const error=gl.getError()
     if(error||gl.isContextLost())throw Error('Readback failure '+error)
     return data
   }
   const render=(fn,strength)=>fn(rgb,mask,width,height,strength)
   const log=r=>console.log(JSON.stringify(r))
   const rnd=x=>+x.toFixed(5)
   await load(images[0] || 'chart')
   for(const [,renderFrame] of all){render(renderFrame,.15);sync()}
   for(let r=0;r<rounds;r++) {
     const idx = images.length ? Math.floor(r/2)%images.length : 0
     if(r%2===0 && images.length)await load(images[idx])
     for(const [level,strength] of levels){
       for(const [name,fn] of r%2 ? all.toReversed() : all){
         render(fn,strength); sync()
         const start=performance.now()
         for(let i=0;i<batch;i++)render(fn,strength)
         sync()
         log({run:r,scene:images[idx],name,level,height,ms:rnd((performance.now()-start)/batch)})
       }
     }
   }
   if(!quality)return
   for(const key of ['chart',...images]) {
     await load(key)
     for(const [level,strength] of levels){
       let ref
       for(const [name,fn] of all){
         render(fn,strength)
         const data=sync(width*height)
         if(!ref){
           if(name!=='base')throw Error('First case must be base')
           if(!data.some((v,i)=>i%4===0 && Math.abs(v-data[0])>5))throw Error('Flat output')
           ref=data
           continue
         }
         let mean=0,max=0,large=0,rmse=0
         for(let i=0;i<data.length;i++){
           const d=Math.abs(data[i]-ref[i])
           mean+=d; max=Math.max(max,d); large+=d>2; rmse+=d*d
         }
         const n=width*height*3
         log({key,name,level,height,mae:rnd(mean/n),max,over2:rnd(large*100/n),rmse:rnd(Math.sqrt(rmse/n))})
       }
     }
   }
 },{names,levels,images,rounds:+(process.env.ROUNDS||4),batch:+(process.env.BATCH||16),height:+(process.env.HEIGHT||1080),quality:process.env.QUALITY!=='0',real:process.env.MASKS==='network'})
} finally { await browser.close() }
