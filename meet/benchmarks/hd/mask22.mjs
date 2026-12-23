// Camera-free WebGPU edge experiments. Route fixture reads to local files.
// The browser sees only samples from the two manifests and bundled modules.
import assert from 'node:assert/strict'
import {createRequire} from 'node:module'
import {readFile,writeFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {execFileSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {createServer} from 'node:http'
import {change} from './profile18.mjs'
import {alternatives} from './mask22-shaders.mjs'

const {HD,LAB,CHROME_PATH,PLAYWRIGHT_PATH}=process.env
const [mode,grid='1280',tag=mode]=process.argv.slice(2)
const size=Number(grid)
assert.ok([1024,1280].includes(size))
assert.match(tag,/^\w+$/)
const root=fileURLToPath(new URL('../../',import.meta.url))
const release='44825d35a1cd1b2cc01ccb70a5c45e91517c9497'
const source=file=>execFileSync('git',['show',release+':meet/'+file],{cwd:root,encoding:'utf8'})
const files=new Map()
function section(file,first,last){
  const src=source('benchmarks/hd/'+file+'.js')
  assert.ok(src.indexOf(first)>=0 && src.indexOf(last)>src.indexOf(first))
  return src.slice(src.indexOf(first),src.indexOf(last))
}
files.set('score.js','const round=n=>+n.toFixed(5)\n'+section('video','const fields','function decode')+
  section('score','export function classify','const decode')+
  section('video','export function metrics','export async function measure'))
for(const part of ['kernel','integer','packed','xl','history-wg','detail']){
  const file='longpipe-'+part+'.js'
  files.set(file,source(file))
}
const sampling=mode==='sample'
const scenes=[111,115,139,154,156]
const frames=[]
for(const split of ['hard','holdout']){
  const dir=resolve(HD,'round18',split)
  const rows=JSON.parse(await readFile(resolve(dir,'manifest.json')))
  for(const {frame,image,alpha,fps,videoId} of rows){
    if((sampling||mode==='dev')&&!scenes.includes(videoId))continue
    if(mode==='test'&&scenes.includes(videoId))continue
    assert.equal(image,'v'+videoId+'-'+String(frame).padStart(2,'0')+'.png')
    assert.equal(alpha,image.replace('.png','-alpha.png'))
    frames.push({frame,fps,videoId,dir,image,alpha})
  }
}
const study23=process.env.STUDY23==='1' && !sampling
const alt=alternatives(mode)
if(study23){
  const {gate}=await import('./mask22-shaders.mjs')
  alt.splice(1,1,gate('fast',.8,.25,.21,.83,.22,'ends'),gate('wide',1,.25,.17,.83,.29,'ends'))
  for(const trial of alt.slice(1))trial.source=trial.source.replace('smoothstep(.0125, .075,','smoothstep(.0125, .100,')
}
let body=source('longpipe-webgpu.js')
const swap=(a,b)=>{body=change(body,a,b)}
swap('async render(frame, strength = 0.15)','async render(frame, strength = 0.15, timestamp)')
swap('const now = performance.now()', 'const now = timestamp')
swap('@binding(3) var back: texture_2d<f32>', '@binding(7) var back: texture_2d<f32>')
swap('@binding(4) var earlier: texture_2d<f32>', '@binding(3) var earlier: texture_2d<f32>')
swap('@binding(5) var<uniform> recent: f32', '@binding(4) var<uniform> recent: f32')
// Keep the ordinary mask model, history and guided upsampling. Replace only
// the final RGB output with the compared opacity values. No temporal feedback.
swap('      ${background}',sampling?`
      let diff = textureSampleLevel(mask, linear, uv, 0.) - textureSampleLevel(earlier, linear, uv, 0.);
      let d = abs(diff.gba);
      if (recent <= 0.) {return vec4f(refined,128./255.,0.,1.);}
      let change = max(d.x,max(d.y,d.z));
      return vec4f(refined, (clamp(diff.r,-.5,.5)*254.+128.)/255., change*4., 1.);`:
  '      return vec4f('+(study23?'':'a, ')+alt.map(k=>k.name+'(uv,refined)').join(', ')+', 1.);')
if(!sampling)swap('    ${adjustMotion ? motion : \'\'}','    ${adjustMotion ? motion : \'\'}\n'+alt.map(k=>k.source).join('\n'))
files.set('longpipe-webgpu.js',body)
const {chromium}=createRequire(import.meta.url)(PLAYWRIGHT_PATH||'playwright')
const browser=await chromium.launch({executablePath:CHROME_PATH})
// Avoid a base64 round trip for each 1080p input through the test driver.
const prefix='/'+randomUUID()+'/meet/'
const server=createServer(async(req,res)=>{
  const key=req.url.slice(prefix.length)
  const match=/^(image|alpha)\/(\d+)$/.exec(key)
  const f=match&&frames[match[2]]
  if(req.method!=='GET'||!req.url.startsWith(prefix)||!f){res.writeHead(404).end();return}
  try{
    const bytes=await readFile(resolve(f.dir,f[match[1]]))
    res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'no-store','Content-Length':bytes.length})
    res.end(bytes)
  }catch{res.writeHead(500).end()}
})
try {
  await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok))
  const home='http://127.0.0.1:'+server.address().port+prefix
  const page=await browser.newPage({serviceWorkers:'block'})
  page.on('console',m=>console.log(m.text()))
  await page.route('**/*',async route=>{
    const u=route.request().url()
    if(!u.startsWith(home))return route.abort()
    const key=u.slice(home.length)
    if(!key)return route.fulfill({contentType:'text/html',body:'<!doctype html>'})
    if(files.has(key))return route.fulfill({contentType:'text/javascript',body:files.get(key)})
    if(/^vendor\/background-effects\/longpipe\/([\w-]+\.js|model_xl\.packed\.bin)$/.test(key))
      return route.fulfill({path:resolve(root,key)})
    const match=/^(image|alpha)\/(\d+)$/.exec(key)
    if(!match||!frames[match[2]])return route.abort()
    return route.continue()
  })
  if(sampling)await page.exposeFunction('samples',async(id,data)=>{
    assert.ok(scenes.includes(id))
    await writeFile(resolve(LAB,'points'+size+'-'+id+'.bin'),Buffer.from(data,'base64'),{flag:'wx'})
  })
  await page.goto(home)
  const rows=await page.evaluate(replay,{sampling,size,frames:frames.map(({frame,fps,videoId})=>({frame,fps,videoId}))})
  assert.equal(rows.length*48,frames.length)
  if(!sampling)await writeFile(resolve(LAB,tag+size+'.json'),JSON.stringify({size,mode,labels:[...(study23?[]:['Hold30']),...alt.map(k=>k.name)],rows}),{flag:'wx'})
}finally{server.close();await browser.close()}

async function replay({frames,size,sampling}){
  const lib=await import('./vendor/background-effects/longpipe/model.js')
  const {unpackWeights}=await import('./longpipe-packed.js')
  const {classify,metrics}=await import('./score.js')
  const {createGpuEffect}=await import('./longpipe-webgpu.js')
  const weights=unpackWeights(await (await fetch('./vendor/background-effects/longpipe/model_xl.packed.bin')).arrayBuffer())
  const effect=await createGpuEffect({lib,weights,width:size,height:size===1280?768:640,mode:'replace',learned:true,config:lib.TIER_CONFIG.xl}).catch(e=>{throw Error(e.message)})
  if(!effect.integer)throw Error('Packed inference required')
  const ctx=new OffscreenCanvas(1920,1080).getContext('2d',{willReadFrequently:true,alpha:false})
  const load=i=>Promise.all(['image','alpha'].map(async k=>{
    const pic=new Image()
    pic.src='./'+k+'/'+i
    await pic.decode()
    return pic
  }))
  let pending=load(0),data,count,prior,stats
  const t=performance.now(),results=[]
  try{
    for(const [i,{frame,fps,videoId}] of frames.entries()){
      if(!frame) {
        effect.resetHistory()
        stats=[0,1,2].map(()=>metrics(videoId,true,true))
        if(sampling)data=new Uint8Array(36e6)
        count=0
        prior=null
      }
      const [img,alpha]=await pending
      if(i+1<frames.length)pending=load(i+1)
      ctx.drawImage(img,0,0)
      const src=new VideoFrame(ctx.canvas,{timestamp:Math.round(frame*1e6/fps)})
      const task=effect.render(src,.15,frame*1000/fps)
      ctx.drawImage(alpha,0,0)
      const y=ctx.getImageData(0,0,1920,1080).data
      const r=classify(y,1920,1080,18)
      const out=await task
      src.close()
      ctx.drawImage(out,0,0)
      out.close()
      const m=ctx.getImageData(0,0,1920,1080).data
      if(!sampling)for(const [j,test] of stats.entries())test.add(m.subarray(j),y,r)
      else{
        if(prior){
          const {m:b,y:l,r:q}=prior
          for(let p=frame%19;p<r.length;p+=19){
            const t=4*p
            if((m[t]===0||m[t]===255)&&(b[t]===0||b[t]===255))continue
            data[count++]=m[t]
            data[count++]=m[t+1]
            data[count++]=m[t+2]
            data[count++]=y[t]
            data[count++]=b[t]
            data[count++]=b[t+1]
            data[count++]=b[t+2]
            data[count++]=l[t]
            data[count++]=(r[p]===1?1:0)+(q[p]===1?2:0)
          }
        }
        prior={m,y,r}
      }
      if(frame===47){
        if(sampling){
          if(count>data.length)throw Error('Sample limit')
          const text=[]
          for(let j=0;j<count;j+=16384)text.push(String.fromCharCode(...data.subarray(j,Math.min(j+16384,count))))
          await window.samples(videoId,btoa(text.join('')))
          results.push(count)
        }else results.push(stats.map(s=>s.end()))
        console.log('clip',videoId,Math.round((performance.now()-t)/1000),'s',sampling?count:results.at(-1).map(x=>x.motion).join('/'))
      }
    }
    await effect.sync()
    return results
  }catch(e){throw Error(e.message)}finally{effect.close()}
}
