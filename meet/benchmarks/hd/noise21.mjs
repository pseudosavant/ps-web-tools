// Isolated browser tests for the full compositor and the optional XL graph.
// Run from meet. No server, model download, user media or camera access.
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
import { pinned, inject21 } from './noise21-activation.mjs'
import { noiseProfiles21 } from './noise21-filter.js'

const { chromium }=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const home='http://127.0.0.1:4173/meet/'
const smoke=process.argv.includes('--smoke')
const xl=process.argv.includes('--xl')
const cpu=process.argv.includes('--cpu')
const qualityOnly=process.argv.includes('--quality')
const portrait=process.argv.includes('--portrait')
const modes=process.argv.includes('--replace')?['replace']:['blur']
const heights=process.env.HEIGHT21?[Number(process.env.HEIGHT21)]:smoke?[720]:[720,1080]
const apis=process.env.API21?[process.env.API21]:xl?['webgpu']:['webgpu','webgl']
const variants=process.env.PROFILES21?.split(',')||(
  xl || cpu ? ['stock','derivative'] : noiseProfiles21)
const count=Number(process.env.N21 || 96)
const sigma=Number(process.env.GRAIN23||5.5)
const wide=process.env.RAMP23==='1'
assert.ok([3.5,5.5].includes(sigma))
const scene=xl?Number(process.env.SCENE21 || 111):0
assert.ok(!xl || [111,112,114,115,127,137,139,141,144,154,156].includes(scene))
assert.ok(heights.every(v=>[540,720,1080].includes(v)))
assert.ok(apis.every(v=>['webgl','webgpu'].includes(v)))
const candidates = ['prior24','soft24','light24','range24','slope24','joint24',
  'baseline25','near25','far25','square25','edge25','compact25','mix25','chroma25','cross25','focus25',
  'guard25','weighted25','narrow25','luma25','guide25','lean25','ridge25','plane25','strong25',
  'green25','greenFar25','lowCost25','curve25','curveFar25','hue25','guardFar25','lightGreen25']
assert.ok(variants[0]==='stock' && variants.every(v=>noiseProfiles21.includes(v) || candidates.includes(v)))
assert.ok(!xl || process.env.HD)
assert.ok(!cpu || !qualityOnly)

async function prepare({height,api,variants,xl,mode,portrait,grid,scene,sigma}) {
  const lib=await import('./vendor/background-effects/longpipe/model.js')
  const {createTemporalMatte}=await import('./background-models.js')
  const {blurStrength}=await import('./background-settings.js')
  const width=height*16/9
  const [w,h]=portrait?[height,width]:[width,height]
  const src=new OffscreenCanvas(w,h).getContext('2d',{alpha:false})
  class TierModel {
    constructor(gpu,{w,h}) {
      const data=new Float32Array(w*h*4)
      for(let y=0;y<h;y++) for(let x=0;x<w;x++) {
        data[4*(x+w*y)]=x<w*.65 ? 1 : x<w*.72 ? .47 : 0
      }
      this.output=gpu.tensor(h,w,4,data)
    }
    run(){}
  }
  const clips=[]
  const t=({448:256,512:288,640:384,1024:640})[grid]
  const background=new OffscreenCanvas(128,128)
  const back=background.getContext('2d')
  back.fillStyle='#5e287c'
  back.fillRect(0,0,128,128)
  const layer=background.transferToImageBitmap()
  const settings={mode,background:mode==='replace'?layer:null,width:portrait?t:grid,height:portrait?grid:t,
    lib:{...lib,TierModel},config:{},weights:{},createTemporalMatte}
  if(xl) {
    const {unpackWeights}=await import('./longpipe-packed.js')
    const weights=unpackWeights(await(await fetch('./vendor/background-effects/longpipe/model_xl.packed.bin')).arrayBuffer())
    Object.assign(settings,{config:lib.TIER_CONFIG.xl,weights,learned:true,lib})
    for(let i=0;i<4;i++) clips.push(await createImageBitmap(await(await fetch('./v'+scene+'-0'+i+'.png')).blob()))
  }
  const effects=[], frames=[]
  for(const name of variants) {
    const {createGpuEffect}=await import('./'+name+'/longpipe-'+api+'.js')
    effects.push(await createGpuEffect(settings))
  }
  const tw=258,th=194
  const tile=new OffscreenCanvas(tw,th).getContext('2d')
  const image=tile.createImageData(tw,th)
  const noise=new Float32Array(tw*th*3/4)
  function chart(n,kind) {
    if(xl) {
      const clip=clips[n%clips.length]
      const scale=Math.max(w/clip.width,h/clip.height)
      src.drawImage(clip,(w-clip.width*scale)/2,(h-clip.height*scale)/2,clip.width*scale,clip.height*scale)
      if(kind==='clean') return
    }
    let seed=2150+n
    const uniform=()=>((seed=Math.imul(1664525,seed)+1013904223>>>0)/4294967296)-.5
    const variate=()=>2*(uniform()+uniform()+uniform())
    for(let i=0;i<noise.length;i++) noise[i]=sigma*variate()
    for(let y=0;y<th;y++) for(let x=0;x<tw;x++) {
      const i=y*tw+x
      const flat=128
      const value=xl?128:y<64?flat:y<128?128+10*Math.cos(x*2)+32*Math.sin(x*.12):
        80+(x<55+5*n?(y<160?18:110):0)
      const common=sigma*variate()
      const k=((y>>1)*(tw/2)+(x>>1))*3
      for(let c=0;c<3;c++){
        const shift=kind==='clean'?0:common+noise[k+c]
        image.data[4*i+c]=value+shift*(xl?8:1)
      }
      image.data[4*i+3]=xl?32:255
    }
    tile.putImageData(image,0,0)
    const pattern=src.createPattern(tile.canvas,'repeat')
    src.fillStyle=pattern
    src.fillRect(0,0,w,h)
  }
  const strength=blurStrength.low
  const dst=new OffscreenCanvas(tw*2,th).getContext('2d',{willReadFrequently:true})
  async function read(effect,frame) {
    const out=await effect.render(frame,strength)
    try {
      await effect.sync()
      if(out.width!==w || out.height!==h) throw Error('Incorrect output size')
      dst.drawImage(out,0,0,tw,th,0,0,tw,th)
      dst.drawImage(out,w-tw,0,tw,th,tw,0,tw,th)
      dst.drawImage(out,Math.floor(w*.685)-10,0,20,th,tw,0,20,th)
      return dst.getImageData(0,0,tw*2,th).data
    } finally {out.close()}
  }
  window.quality=async(kind,count)=>{
    const rows=variants.map(name=>({name,kind,flat:0,texture:0,soft:0,hard:0,
      color:0,jitter:0,contrast:0,modified:0,fractional:0,background:0}))
    // Make existing blur history deterministic across all readbacks.
    const previous=[]
    let tick=0
    Object.defineProperty(performance,'now',{configurable:true,value:()=>tick})
    try {
      for(let n=0;n<count;n++) {
        tick+=1000/30
        chart(n,kind)
        const frame=await createImageBitmap(src.canvas)
        let reference
        for(const [j,effect] of effects.entries()) {
          if(n===0) effect.resetHistory()
          const data=await read(effect,frame)
          reference??=data
          const s=rows[j]
          if(n>=2) for(let y=5;y<th-5;y+=2)for(let x=6;x<tw-6;x+=2) {
            const i=(y*2*tw+x)*4
            const name=y<59?'flat':y<69?null:y<123?'texture':y<133?null:
              Math.abs(x-55-5*n)>16?null:y<155?'soft':y<165?null:'hard'
            const value=name==='flat'?128:name==='texture'?128+10*Math.cos(x*2)+32*Math.sin(x*.12):
              80+(x<55+5*n?(y<160?18:110):0)
            for(let c=0;c<3;c++) {
              const k=i+c
              if(data[k]!==reference[k])s.modified++
              if(data[k+tw*4]!==reference[k+tw*4]) {
                if(x<20)s.fractional++
                else if(x>tw-w*.20)s.background++
              }
              if(!name) continue
              const err=data[k]-value
              s[name]+=err*err
              s[name+'N']=(s[name+'N']??0)+1
              if(name==='flat'){
                const y=.2126*data[i]+.7152*data[i+1]+.0722*data[i+2]
                s.color+=(data[k]-y)**2
                s.jitter+=(data[k]-previous[j][k])**2
              }
              if(name==='texture')s.contrast+=.2*(data[k]-128-32*Math.sin(x*.12))*Math.cos(x*2)
            }
          }
          previous[j]=data
        }
        frame.close()
      }
      for(const s of rows){
        s.contrast/=s.textureN
        s.color=Math.sqrt(s.color/s.flatN)
        s.jitter=Math.sqrt(s.jitter/s.flatN)
        for(const key of ['flat','texture','hard','soft']){
          s[key]=Math.sqrt(s[key]/s[key+'N'])
          delete s[key+'N']
          if(!Number.isFinite(s[key]))throw Error('No samples')
        }
        if(s.fractional>0)throw Error(s.name+' changed a fractional pixel')
        if(s.background>0)throw Error(s.name+' changed the background')
        if((kind==='clean'||height<720) && s.modified) throw Error(s.name+' changed clean or low-res foreground')
        if(kind==='noise'&&height>=720&&s.name!=='stock'&&s.modified===0) throw Error(s.name+' never activated')
        if(kind==='noise'&&sigma===5.5&&height>=720&&s.name==='axisGuard') {
          const samples=(count-2)*(th-10)/2*(tw-12)/2*3
          if(s.modified<samples*.8) throw Error('Missed saturated foreground pixels')
        }
      }
      return rows
    } finally {delete performance.now}
  }
  window.setInput=async kind=>{
    for(const f of frames) f.close()
    frames.length=0
    for(let n=0;n<4;n++) {
      chart(n,kind)
      frames.push(await createImageBitmap(src.canvas))
    }
    for(const effect of effects) effect.resetHistory()
  }
  // Compare identical model inputs after resetting optional blur history.
  // Modified pixels count only. No camera pictures leave this test page.
  window.coverage=async()=>{
    const stats=variants.map(()=>({pixels:0,changed:0,peak:0}))
    const dest=new OffscreenCanvas(w,h).getContext('2d',{willReadFrequently:true})
    for(const frame of frames){
      let base
      for(const [index,effect] of effects.entries()){
        effect.resetHistory()
        const out=await effect.render(frame,strength)
        await effect.sync()
        dest.drawImage(out,0,0)
        out.close()
        const rgb=dest.getImageData(0,0,w,h).data
        base??=rgb
        const row=stats[index]
        for(let p=0;p<rgb.length;p+=4){
          const diff=Math.max(Math.abs(rgb[p]-base[p]),Math.abs(rgb[p+1]-base[p+1]),Math.abs(rgb[p+2]-base[p+2]))
          row.pixels++
          if(diff>0) row.changed++
          row.peak=Math.max(row.peak,diff)
        }
      }
    }
    return stats
  }
  window.batch=async([index,length])=>{
    const effect=effects[index]
    const start=performance.now()
    for(let i=0;i<length;i++)(await effect.render(frames[i%frames.length],strength)).close()
    await effect.sync()
    return (performance.now()-start)/length
  }
  window.closeTrial=()=>{
    for(const obj of [...frames,...clips,...effects,layer]) obj.close()
  }
}

const browser=await chromium.launch({executablePath:process.env.CHROME_PATH})
const sampleCPU=cpu?await browser.newBrowserCDPSession():null
async function capture() {
  if(!cpu) return 0
  const {processInfo}=await sampleCPU.send('SystemInfo.getProcessInfo')
  return processInfo.reduce((sum,p)=>sum+p.cpuTime,0)
}
try {
  const assets=new Map()
  for(const name of variants)for(const api of apis){
    let shader=inject21(api,candidates.includes(name)?'axisGuard':name,count)
    if (candidates.includes(name)) {
      const { noiseTrial } = await import('./noise24.mjs')
      shader = noiseTrial(api,name,shader)
    }
    if(wide && name==='axisGuard'){
      const next=shader.replace(/smoothstep\(\.18,\s*\.52,\s*total\//,'smoothstep(.14,.60,total/')
      assert.notEqual(next,shader)
      shader=next
    }
    assets.set(name+'/longpipe-'+api+'.js',shader)
  }
  for(const height of heights)for(const api of apis)for(const mode of modes) {
    const page=await browser.newPage({serviceWorkers:'block'})
    page.on('console',m=>{if(m.type()==='error')console.error(m.text())})
    await page.route('**/*',route=>{
      const url=route.request().url()
      if(url===home)return route.fulfill({contentType:'text/html',body:'<!doctype html>'})
      if(!url.startsWith(home))return route.abort()
      const key=url.slice(home.length)
      const js=body=>route.fulfill({contentType:'application/javascript',body})
      if(assets.has(key))return js(assets.get(key))
      const base=key.slice(key.lastIndexOf('/')+1)
      if(/^(?:longpipe-[\w-]+|background-[\w-]+|mobile)\.js$/.test(base))return js(pinned(base))
      if(/^vendor\/background-effects\/longpipe\/[\w.-]+\.(?:js|bin)$/.test(key))return route.fulfill({path:key})
      if(xl && /^v\d{3}-0[0123]\.png$/.test(key) && key.startsWith('v'+scene+'-'))return route.fulfill({path:resolve(process.env.HD,'round18/holdout',key)})
      return route.abort()
    })
    await page.goto(home)
    const grid=Number(process.env.GRID21 || (xl || height===1080?1024:448))
    assert.ok([448,512,640,1024].includes(grid))
    const meta={api,height,xl,grid,mode,portrait,count,scene,sigma,wide,browser:browser.version()}
    await page.evaluate(prepare,{api,height,xl,grid,mode,portrait,variants,scene,sigma})
    for(const kind of ['clean','noise']){
      let rows=xl || cpu ? variants.map(name=>({name,kind})):
        await page.evaluate(([kind,n])=>window.quality(kind,n),[kind,smoke?5:24])
      if(!qualityOnly) {
        await page.evaluate(kind=>window.setInput(kind),kind)
        if(xl && !cpu) {
          const coverage=await page.evaluate(()=>window.coverage())
          for(const [j,entry] of coverage.entries())Object.assign(rows[j],entry)
        }
        const order=variants.map((_,i)=>i)
        const length=Number(process.env.BATCH21 || (smoke?3:cpu?80:8))
        assert.ok(Number.isInteger(length) && length>=2 && length<=120)
        for(const row of rows)Object.assign(row,{length,elapsed:[],cpu:[]})
        for(let n=-2;n<(smoke?2:cpu?8:12);n++) {
          if(n%2===0)order.push(order.shift())
          order.reverse()
          for(const index of order) {
            const start=await capture()
            const ms=await page.evaluate(args=>window.batch(args),[index,length])
            const end=await capture()
            if(n>=0) {
              rows[index].elapsed.push(ms)
              if(cpu)rows[index].cpu.push((end-start)*1000/length)
            }
          }
        }
      }
      for(const row of rows) console.log(JSON.stringify({...meta,...row},(k,v)=>typeof v==='number'?Math.round(v*1e5)/1e5:v))
    }
    await page.evaluate(()=>window.closeTrial())
    await page.close()
  }
} finally {await browser.close()}
