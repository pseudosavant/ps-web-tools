// Pinned XL shaders, compiled in memory. Check every variant against the
// unmodified graph before measuring. Only numerical results leave Edge.
import {decoder20} from './decoder20.mjs'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright')
const baseline='f3abffed20c513c570af28539133ef1f08070de4'
const names=['stock','alpha','wider','narrow','tall','paired','dense','packed','halftile']
const smoke=process.argv.includes('--smoke')
const modules=new Map()
const old=file=>execFileSync('git',['show',baseline+':meet/'+file],{encoding:'utf8'})
for (const file of ['longpipe-xl.js','longpipe-integer.js','longpipe-detail.js',
  'longpipe-history-wg.js','longpipe-webgpu.js','longpipe-kernel.js']) {
  const src=old(file)
  for(const variant of names) {
    const body=decoder20(src,file,variant)
    modules.set(variant+'/'+file,body)
  }
}
const home='http://127.0.0.1:4173/meet/'
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH})
try {
  const page=await browser.newPage({serviceWorkers:'block'})
  page.on('console',m=>{ if(m.type()==='error'||m.type()==='log')console.log(m.text()) })
  await page.route('**/*', route=>{
    const url=route.request().url()
    const key=url.slice(home.length)
    if(url===home)return route.fulfill({body:'<!doctype html>',contentType:'text/html'})
    if(!url.startsWith(home))return route.abort()
    if(modules.has(key)) return route.fulfill({body:modules.get(key),contentType:'text/javascript'})
    if(/^v111-0[0-3]\.png$/.test(key))return route.fulfill({path:resolve(process.env.HD,'round18/holdout',key)})
    if(/^(longpipe-packed\.js|vendor\/background-effects\/longpipe\/[\w.-]+\.(js|bin))$/.test(key))
      return route.fulfill({path:resolve(key)})
    return route.abort()
  })
  await page.goto(home)
  for(const [width,height] of [[1024,640],[1280,768]]) {
    await page.evaluate(async({width,height,names,smoke})=>{
      const lib=await import('./vendor/background-effects/longpipe/model.js')
      const {unpackWeights}=await import('./longpipe-packed.js')
      const weights=unpackWeights(await (await fetch('./vendor/background-effects/longpipe/model_xl.packed.bin')).arrayBuffer())
      const ctx=new OffscreenCanvas(1920,1080).getContext('2d',{willReadFrequently:true})
      const frames=[]
      for(let i=0;i<4;i++) {
        const b=await createImageBitmap(await (await fetch('./v111-0'+i+'.png')).blob())
        ctx.drawImage(b,0,0,1920,1080)
        b.close()
        frames.push(ctx.canvas.transferToImageBitmap())
      }
      async function prepare(name) {
        const code=await import('./'+name+'/longpipe-webgpu.js')
        let alpha
        class TierModel extends lib.TierModel {
          constructor(gpu,...args) {
            super(gpu,...args)
            alpha=()=>gpu.readback(this.output)
          }
        }
        const effect=await code.createGpuEffect({width,height,config:lib.TIER_CONFIG.xl,learned:true,weights,mode:'blur',lib:{...lib,TierModel}})
        return {effect,alpha}
      }
      const now=performance.now.bind(performance)
      let stamp=0
      Object.defineProperty(performance,'now',{configurable:true,value:()=>stamp})
      const batch=smoke?2:6
      async function run({effect}) {
        const start=now()
        for(let i=0;i<batch;i++) {
          stamp+=33
          const out=await effect.render(frames[i%4],.15)
          out.close()
        }
        await effect.sync()
        const elapsed = now()-start
        if (!(elapsed>0)) throw Error('Invalid measurement clock')
        return +(elapsed/batch).toFixed(4)
      }
      async function read({effect,alpha},f) {
        stamp+=33
        const out=await effect.render(f,.15)
        ctx.drawImage(out,0,0)
        out.close()
        await effect.sync()
        const data=await alpha()
        const step=data.length/(width*height)
        if(![1,4].includes(step))throw Error('alpha dimensions')
        return {data,step,rgb:ctx.getImageData(0,0,1920,1080).data}
      }
      const ref=await prepare('stock')
      try {
        const gold=[]
        for(const f of frames) gold.push(await read(ref,f))
        for(const name of names.slice(1)) {
          const test=await prepare(name)
          let diff=0,changed=0,max=0,mae=0
          const samples=[]
          try {
            for(let i=0;i<frames.length;i++) {
              const b=await read(test,frames[i]),a=gold[i]
              for(let p=0;p<width*height;p++) {
                const delta=Math.abs(a.data[p*a.step]-b.data[p*b.step])
                if(!Number.isFinite(delta)) throw Error('Invalid opacity')
                if(delta)diff++
                max=Math.max(max,delta)
                mae+=delta
              }
              for(let k=0;k<a.rgb.length;k++) if(a.rgb[k]!==b.rgb[k])changed++
            }
            if(name!=='halftile' && (diff||changed))throw Error(name+' unexpected difference '+diff+' '+changed)
            for(let i=-2;i<(smoke?2:10);i++) {
              const pair=i%2?[test,ref]:[ref,test]
              const times=[await run(pair[0]),await run(pair[1])]
              if(i>=0)samples.push(i%2?times.reverse():times)
            }
            const median=values=>{
              const a=values.toSorted((a,b)=>a-b)
              return +((a[a.length/2-1]+a[a.length/2])/2).toFixed(4)
            }
            console.log(JSON.stringify({width,height,name,diff,changed,max,mae:mae/(4*width*height),samples,
              stock:median(samples.map(p=>p[0])),trial:median(samples.map(p=>p[1])),
              wins:samples.filter(p=>p[0]>p[1]).length}))
          } finally {test.effect.close()}
        }
      } finally {
        ref.effect.close()
        for(const f of frames) f.close()
        delete performance.now
      }
    },{width,height,names,smoke})
  }
} finally {await browser.close()}
