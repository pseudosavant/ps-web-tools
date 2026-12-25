// Run inside meet/ with the STUDY20 fixtures. No camera, server or external requests.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {resolve} from 'node:path'
import {open,readFile} from 'node:fs/promises'
import {trial21} from './trials21.mjs'
const {chromium}=createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH||'playwright')
const [mode='compare',dims='1024',...cases]=process.argv.slice(2)
const stages=['layers','profile'].includes(mode)
assert.ok(stages||['compare','quality'].includes(mode))
const options={
  study33:process.env.STUDY33==='1',fallback33:process.env.FALLBACK33==='1',grain33:process.env.GRAIN33==='1',
  names:['stock',...cases],mode,stages,resample:cases.includes('resize'),
  rounds:Number(process.env.ROUNDS||16),
  batch:mode==='layers'?1:Number(process.env.BATCH||6),
  level:process.env.LEVEL||'low',
  frameCount:Number(process.env.NFRAMES||4),
  first:Number(process.env.FIRST27||0),
  screen:Number(process.env.OUTPUT_HEIGHT||1080),
  portrait:process.env.PORTRAIT==='1',
  scenes:(process.env.SCENES21||'111').split(',').map(Number),
  labels:process.env.LABELS21==='1',gl:process.env.GL21==='1',warm:process.env.WARM21==='1',video:process.env.VIDEO21==='1',yuv:process.env.YUV21==='1'
}
assert.ok(options.scenes.every(n=>Number.isInteger(n)&&n>=1)&&options.frameCount>=1&&Number.isInteger(options.first)&&options.first>=0&&options.first+options.frameCount<=48)
options.scale34=process.env.STUDY34==='1'&&options.yuv&&options.screen===720&&!options.resample
if(options.first)assert.ok(options.labels&&!options.yuv)
if(options.fallback33)assert.ok(options.study33&&mode==='compare'&&dims==='448'&&!options.labels&&!options.gl)
if(options.study33)assert.ok(!options.gl&&cases.every(name=>name==='release'||(name==='packed34'&&process.env.STUDY34==='1')))
const shapes={384:224,448:256,512:288,640:384,1024:640,1280:768}
const root='http://127.0.0.1:4173/meet/'
const assets=new Map()
if(options.grain33)assets.set('longpipe-noise.js',await readFile('longpipe-noise.js','utf8'))
if(options.yuv){
  assert.ok(!options.portrait&&!options.labels&&options.screen===(options.resample||options.scale34?720:1080)&&options.scenes.length===1)
  if(options.resample)assert.deepEqual(cases,['resize'])
  const file=await open(process.env.TEST_CAMERA,'r')
  try{
    const header=Buffer.alloc(512)
    await file.read(header,0,512,0)
    const line=header.toString('ascii').split('\n')[0]
    assert.match(line,/^YUV4MPEG2 W1920 H1080 F30:1 Ip .* C420/)
    const size=1920*1080*3/2
    for(let i=0;i<options.frameCount;i++){
      const a=Buffer.alloc(size+6)
      assert.equal((await file.read(a,0,a.length,line.length+1+a.length*i)).bytesRead,a.length)
      assert.equal(a.toString('ascii',0,6),'FRAME\n')
      assets.set('sample'+i+'.raw',a.subarray(6))
    }
  }finally{await file.close()}
}
if(options.gl){
  const {prepareGL21}=await import('./gl21.mjs')
  assets.set('prep.js','export '+prepareGL21.toString())
}
for(const [i,name] of options.names.entries()) {
  for(const [file,source] of trial21(name,stages?mode:''))assets.set(i+'/'+file,source)
}
const browser=await chromium.launch({executablePath:process.env.CHROME_PATH})
try {
  const page=await browser.newPage({serviceWorkers:'block'})
  page.on('console',m=>{if(m.type()==='error')console.error(m.text())})
  await page.route('**/*',route=>{
    const url=route.request().url()
    if(url===root)return route.fulfill({body:'<!doctype html>',contentType:'text/html'})
    if(!url.startsWith(root))return route.abort()
    const file=url.slice(root.length)
    if(assets.has(file))return route.fulfill({body:assets.get(file),contentType:file.endsWith('.raw')?'application/octet-stream':'text/javascript'})
    if(/^v\d+-\d\d(-alpha)?\.png$/.test(file)) return route.fulfill({
      path:resolve(process.env.HD,'round18',file.startsWith('v13-')?'hard':'holdout',file)
    })
    if(/^(benchmarks\/hd\/profile18\.js|background-settings\.js|vendor\/background-effects\/longpipe\/[\w.-]+\.(js|bin))$/.test(file))
      return route.fulfill({path:resolve(file)})
    return route.abort()
  })
  await page.goto(root)
  if(options.gl)assert.ok(!stages)
  for(const w of dims.split(',').map(Number)){
    assert.ok(shapes[w])
    for(const name of (stages ? options.names : cases)){
      const row=await page.evaluate(compare,{...options,w,h:shapes[w],name})
      console.log(JSON.stringify({browser:browser.version(),...row}))
    }
  }
}finally{await browser.close()}

async function compare({names,w,h,name,mode,stages,rounds,batch,level,screen,frameCount,first,portrait,scenes,labels,gl,warm,video,yuv,resample,study33,fallback33,grain33,scale34}){
  const {timestamp18}=await import('./benchmarks/hd/profile18.js')
  const lib=await import('./vendor/background-effects/longpipe/model.js')
  const {unpackWeights}=await import('./0/longpipe-packed.js')
  const {blurStrength}=await import('./background-settings.js')
  const xl=w>=1024
  const config=xl?lib.TIER_CONFIG.xl:lib.TIER_CONFIG.small
  const binary=async file=>await (await fetch('./vendor/background-effects/longpipe/'+file)).arrayBuffer()
  const weights=xl?unpackWeights(await binary('model_xl.packed.bin')):lib.loadWeightsFromBinary(await binary('model_small.f16.bin'))
  if(w===640) {
    const data=await binary('model_hd.f16.bin')
    const {bottleneck,decoder}=weights.base
    let off=0
    for(const layer of [bottleneck,...decoder.blocks.flatMap(b=>[b.conv1,b.conv2]),decoder.finalUpsample,weights.wrapper.expandFeat,weights.wrapper.upCombine]){
      for(const k of ['weights','bias']){
        layer[k]=new Uint16Array(data,off,layer[k].length)
        off+=layer[k].byteLength
      }
    }
    if(off!==data.byteLength)throw Error('HD size')
  }
  const [W,H]=portrait?[screen,screen*16/9]:[screen*16/9,screen]
  const [width,height]=portrait?[h,w]:[w,h]
  const ctx=new OffscreenCanvas(W,H).getContext('2d',{willReadFrequently:true})
  const input=[],truth=[]
  const mask=labels&&new OffscreenCanvas(width,height).getContext('2d',{willReadFrequently:true})
  for(const scene of scenes)for(let i=0;i<frameCount;i++){
    if(yuv){
      const bytes=await (await fetch('./sample'+i+'.raw')).arrayBuffer()
      input.push(new VideoFrame(bytes,{format:'I420',codedWidth:1920,codedHeight:1080,timestamp:i*33333}))
      continue
    }
    const stem='./v'+scene+'-'+String(first+i).padStart(2,'0')
    const b=await createImageBitmap(await (await fetch(stem+'.png')).blob())
    if(labels){
      const alpha=await createImageBitmap(await (await fetch(stem+'-alpha.png')).blob())
      // Match the camera crop in both orientations before fitting the mask.
      const scale = Math.max(W/alpha.width,H/alpha.height)
      const sw=W/scale, sh=H/scale
      mask.drawImage(alpha,(alpha.width-sw)/2,(alpha.height-sh)/2,sw,sh,0,0,width,height)
      truth.push(mask.getImageData(0,0,width,height).data)
      alpha.close()
    }
    const scale=Math.max(W/b.width,H/b.height)
    ctx.drawImage(b,(W-scale*b.width)/2,(H-scale*b.height)/2,b.width*scale,b.height*scale)
    b.close()
    input.push(video?new VideoFrame(ctx.canvas,{timestamp:i*33333}):ctx.canvas.transferToImageBitmap())
  }
  const background=level==='replace'?await createImageBitmap(input[0]):null
  const strength=blurStrength[level]??0
  // Keep both renderers on the same non-neutral color correction. The
  // separate loopback tests include actual automatic exposure sampling.
  const meter=study33?{due:()=>false}:undefined
  const levels=study33?new Float32Array([1.07,1.18,1.14,-.05]):undefined
  const noise=grain33?(await import('./longpipe-noise.js')).noiseWGSL:undefined
  const allocations=[]
  globalThis.meter21=device=>{
    const meter=timestamp18(device)
    const allocate=device.createBuffer.bind(device)
    device.createBuffer=descriptor=>{
      allocations.push(descriptor.size)
      return allocate(descriptor)
    }
    return meter
  }
  async function prepare(id) {
    if(gl) {
      const renderer=await import('./'+id+'/longpipe-webgl.js')
      const {createCameraHistory}=await import('./'+id+'/longpipe-history.js')
      const {prepareGL21}=await import('./prep.js')
      return prepareGL21(lib,renderer,{width,height,mode:background?'replace':'blur',background,weights,config},createCameraHistory,warm)
    }
    const renderer=await import('./'+id+'/longpipe-webgpu.js')
    let alpha
    class TierModel extends lib.TierModel {
      constructor(gpu,...args) {
        super(gpu,...args)
        alpha=()=>gpu.readback(this.output)
      }
    }
    const lower=fallback33&&id===0
    const size=lower?{width:portrait?224:384,height:portrait?384:224}:{width,height}
    const effect=await renderer.createGpuEffect({...size,meter,noise,learned:true,mode:background?'replace':'blur',background,weights,config,lib:{...lib,TierModel}})
    if(lower&&effect.integer)throw Error('Expected floating point control')
    if(!lower&&!effect.integer&&(w!==384||names[id].includes('tiny')))throw Error('No integer model '+id)
    if(resample||scale34){
      if(!yuv)throw Error('The resize comparison needs YUV21=1')
      const render=effect.render.bind(effect)
      const size={width:W,height:H}
      // STUDY34 uses the production worker resize on both sides. Only
      // the older resize experiment changes the camera import itself.
      if(id===0||scale34){
        const worker=new OffscreenCanvas(W,H).getContext('2d',{alpha:false})
        effect.render=(frame,strength,_,levels)=>{
          worker.drawImage(frame,0,0,W,H)
          return render(worker.canvas,strength,size,levels)
        }
      }else effect.render=(frame,strength)=>render(frame,strength,size)
    }
    if(effect.alpha27){
      if(!labels||mode!=='quality') throw Error('Mask readback is only for labeled quality runs')
      alpha=()=>effect.alpha27()
    }
    return {effect,alpha,stored:!!effect.alpha27}
  }
  const now=performance.now.bind(performance)
  const report={mode,width,height,W,H,name,level,rounds,batch,scenes,first,video,yuv,resample}
  if(scale34)report.scale34=true
  if(study33)Object.assign(report,{study33,grain33,fallback33})
  const test=await prepare(names.indexOf(name))
  let ref
  let clock=0
  // Mock timestamps only in the paired quality and throughput comparisons
  // so readback never changes history rejection. Time batches independently.
  if(!stages)Object.defineProperty(performance,'now',{configurable:true,value:()=>clock})
  async function run(item,n) {
    const start=now()
    for(let f=0;f<batch;f++) {
      clock+=1000/30
      const out=await item.effect.render(input[(n*batch+f)%input.length],strength,undefined,levels)
      out.close()
    }
    await item.effect.sync()
    return +((now()-start)/batch).toFixed(4)
  }
  async function read({effect,alpha},frame) {
    clock+=1000/30
    const out=await effect.render(frame,strength,undefined,levels)
    if(out.width!==W||out.height!==H)throw Error('Wrong output')
    ctx.drawImage(out,0,0)
    out.close()
    await effect.sync()
    // Different grid sizes have no one-to-one raw pixels. masks33.mjs
    // compares their final opacity at the same display resolution.
    if(fallback33)return {rgb:ctx.getImageData(0,0,W,H).data}
    const data=await alpha()
    const step=data.length/(width*height)
    if(![1,4].includes(step))throw Error('Invalid mask dimensions')
    return {data,step,rgb:ctx.getImageData(0,0,W,H).data}
  }
  const med=a=>{
    a=a.toSorted((x,y)=>x-y)
    return +((a[Math.floor((a.length-1)/2)]+a[Math.floor(a.length/2)])/2).toFixed(4)
  }
  try {
    if(stages) {
      const samples=[]
      for(let n=0;n<rounds+4;n++){
        const ms=await run(test,n)
        const meter=await test.effect.gauges()
        if(n>=4)samples.push({ms,...meter})
      }
      const summary=key=>Object.fromEntries(Object.keys(samples[0][key]).map(k=>[k,med(samples.map(s=>s[key][k]/batch))]))
      return {...report,ms:med(samples.map(s=>s.ms)),cpu:summary('cpu'),gpu:summary('gpu'),
        bufferBytes:allocations.reduce((x,y)=>x+y,0),samples}
    }
    ref=await prepare(0)
    if(gl)Object.assign(report,{gl,warm,refGL:ref.stats,trialGL:test.stats})
    let diff=0,changed=0,mae=0,err=0,peak=0,max=0,outlier=0
    let errorA=0,errorB=0,motionA=0,motionB=0,motion=0,previous
    let lostA=0,lostB=0,revealedA=0,revealedB=0,edgeA=0,edgeB=0,edges=0
    const clips=[]
    for(const [f,img] of input.entries()) {
      if (first && f%frameCount===0) {
        ref.effect.resetHistory()
        test.effect.resetHistory()
      }
      if(labels && f%frameCount===0) clips.push({scene:scenes[f/frameCount],a:0,b:0,ma:0,mb:0,m:0})
      const a=await read(ref,img),b=await read(test,img)
      if(labels){
        for(let i=0;i<w*h;i++){
          const x=truth[f][4*i]/255
          const ae=Math.abs(a.data[i*a.step]-x),be=Math.abs(b.data[i*b.step]-x)
          errorA+=ae
          errorB+=be
          const clip=clips.at(-1)
          clip.a+=ae
          clip.b+=be
          if(x>.05&&x<.95){edgeA+=ae;edgeB+=be;edges++}
          if(x>.9&&ae>.5) lostA++
          if(x>.9&&be>.5) lostB++
          if(x<.1&&ae>.5) revealedA++
          if(x<.1&&be>.5) revealedB++
          if(f%frameCount&&Math.abs(x-previous[4*i]/255)>.1){
            motion++
            motionA+=ae
            motionB+=be
            clip.ma+=ae
            clip.mb+=be
            clip.m++
          }
        }
        previous=truth[f]
      }
      if(!fallback33)for(let i=0;i<w*h;i++){
        const d=Math.abs(a.data[i*a.step]-b.data[i*b.step])
        if(!Number.isFinite(d))throw Error('Invalid mask')
        if(d)diff++
        mae+=d
        max=Math.max(max,d)
      }
      for(let i=0;i<a.rgb.length;i++){
        const delta=Math.abs(a.rgb[i]-b.rgb[i])
        if(delta)changed++
        if(delta>2)outlier++
        err+=delta
        peak=Math.max(peak,delta)
      }
    }
    const quality={changed,peak,rgb:err/(input.length*W*H*3),outlier,frameCount}
    if(!fallback33)Object.assign(quality,{diff,max,alpha:mae/(input.length*w*h)})
    if(labels)quality.labels={errorA,errorB,motionA,motionB,motion,pixels:w*h*input.length,
      stored:!!ref.stored,edgeA,edgeB,edges,lostA,lostB,revealedA,revealedB,clips}
    if(mode==='quality')return {...report,...quality}
    const pairs=[]
    for(let n=0;n<rounds+2;n++){
      const seq=n%2?[test,ref]:[ref,test]
      const times=[await run(seq[0],n),await run(seq[1],n)]
      if(n>=2)pairs.push(n%2?times.reverse():times)
    }
    return {...report,...quality,stock:med(pairs.map(p=>p[0])),trial:med(pairs.map(p=>p[1])),
      saved:med(pairs.map(([a,b])=>100*(1-b/a))),wins:pairs.filter(([a,b])=>a>b).length,pairs}
  }finally{
    ref?.effect.close()
    test.effect.close()
    background?.close()
    for(const img of input)img.close()
    delete performance.now
  }
}
