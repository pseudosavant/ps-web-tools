// Replay three output-only gates at once. No corrected opacity returns to history.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const { HD, PLAYWRIGHT_PATH, CHROME_PATH } = process.env
const quiet=process.argv.includes('--quiet')
const calm=process.argv.includes('--calm')
assert.ok(!quiet || !calm)
const root=fileURLToPath(new URL('../../', import.meta.url))
const compact=process.argv.includes('--compact')
assert.ok(!compact || (calm && !process.argv.includes('--small')))
const size=compact?896:process.argv.includes('--small')?1024:1280
const commit='f3abffed20c513c570af28539133ef1f08070de4'
const source=name=>execFileSync('git',['show',commit+':meet/'+name],{cwd:root,encoding:'utf8'})
let body=source('longpipe-webgpu.js')
function swap(from,to) {
  assert.equal(body.split(from).length,2,from)
  body=body.replace(from,()=>to)
}
swap('async render(frame, strength = 0.15)', 'async render(frame, strength = 0.15, timestamp)')
swap('const now = performance.now()', 'const now = timestamp')
swap('finishGroups = masks.map(mask => resources(finish, camera, sampler, mask, ...(scene ? [scene] : [])))',
  'finishGroups = masks.map((mask,i) => resources(finish, camera, sampler, mask, masks[1-i], {buffer:history}))')
swap('    ${detailWGSL}', '    ${detailWGSL}\n    @group(0) @binding(4) var<uniform> valid20:f32;')
swap('      ${background}', `      if(a<=0. || a>=1. || valid20<=0.) { return vec4f(vec3f(a),1.); }
      let delta = textureSampleLevel(mask,linear,uv,0.)-textureSampleLevel(back,linear,uv,0.);
      let d = abs(delta.gba);
      let w = smoothstep(.0125,.075,max(d.x,max(d.y,d.z)));
      let step20 = w*clamp(delta.r,-.5,.5);
      return vec4f(vec3f(a)+step20*vec3f(.30,.50,.50*smoothstep(.06,.22,abs(delta.r))),1.);`)
if(quiet)swap('return vec4f(vec3f(a)+step20*vec3f(.30,.50,.50*smoothstep(.06,.22,abs(delta.r))),1.);',
  `let steady = (1.-w)*(1.-smoothstep(.1,.4,abs(delta.r)));
      let slow = clamp(delta.r,-.20,.20)*steady;
      return vec4f(a,a+.30*step20,a+.30*step20-.25*slow,1.);`)
if(quiet && size===1280)swap('return vec4f(a,a+.30*step20,a+.30*step20-.25*slow,1.);',
  `let wider = clamp(delta.r,-.25,.25)*(1.-smoothstep(.025,.083333,max(d.x,max(d.y,d.z))))*
            (1.-smoothstep(.188,.502,abs(delta.r)));
      return vec4f(a,a+.30*step20-.45*wider,a+.30*step20-.25*slow,1.);`)
if(calm)swap('return vec4f(vec3f(a)+step20*vec3f(.30,.50,.50*smoothstep(.06,.22,abs(delta.r))),1.);',
  `let level = max(d.x,max(d.y,d.z));
      let colorGate = smoothstep(.04,.16,level);
      let edgeGate = smoothstep(.05,.20,abs(delta.r));
      let trust = vec3f(w*edgeGate,colorGate,colorGate*edgeGate);
      let hold = clamp(delta.r,-.25,.25)*(1.-smoothstep(.188,.502,abs(delta.r)));
      let boost = clamp(delta.r,-.50,.50);
      let update = trust*vec3f(.30,.30,.35)*boost - (1.-trust)*vec3f(.45,.45,.50)*hold;
      return vec4f(vec3f(a)+update,1.);`)
if(compact)swap('return vec4f(vec3f(a)+update,1.);','return vec4f(a,vec2f(a)+update.yz,1.);')
const paths=new Map([['longpipe-webgpu.js',body]])
for(const name of ['kernel','xl','integer','detail','packed','history-wg']){
  const file='longpipe-'+name+'.js'
  paths.set(file,source(file))
}
// Permit the additional grid for this private process only. Keep the smaller
// packaged grid's projection and the original network weights.
if(compact){
  const before=paths.get('longpipe-xl.js')
  const after=before.replace('long === 1024 && short === 640','long === 896 && short === 512')
  assert.notEqual(before,after)
  paths.set('longpipe-xl.js',after)
}
function section(file,first,last){
  const s=source('benchmarks/hd/'+file+'.js')
  return s.slice(s.indexOf(first),s.indexOf(last))
}
paths.set('score20.js','const round=n=>+n.toFixed(4)\n'+section('video','const fields','function decode')+section('score','export function classify','const decode')+section('video','export function metrics','export async function measure'))
const files=[]
for(const split of ['hard','holdout']){
  const dir='round18/'+split
  const rows=JSON.parse(await readFile(resolve(HD,dir,'manifest.json')))
  for(const row of rows){
    assert.ok(/^v\d+-\d\d\.png$/.test(row.image)&&row.alpha===row.image.replace('.png','-alpha.png'))
    files.push({...row,dir})
  }
}
const {chromium}=createRequire(import.meta.url)(PLAYWRIGHT_PATH || 'playwright')
const browser=await chromium.launch({executablePath:CHROME_PATH || undefined})
const prefix='/'+randomUUID()+'/meet/'
const server=createServer(async(req,res)=>{
  const key=req.url.slice(prefix.length)
  const [k,i]=key.split('/')
  if(req.method!=='GET' || !req.url.startsWith(prefix) || !/^(image|alpha)\/\d+$/.test(key) || !files[i]){
    res.writeHead(404).end()
    return
  }
  try{
    const bytes=await readFile(resolve(HD,files[i].dir,files[i][k]))
    res.writeHead(200,{'Content-Type':'image/png','Cache-Control':'no-store','Content-Length':bytes.length})
    res.end(bytes)
  }catch{res.writeHead(500).end()}
})
try {
  await new Promise((ok,fail)=>server.once('error',fail).listen(0,'127.0.0.1',ok))
  const home='http://127.0.0.1:'+server.address().port+prefix
  const page=await browser.newPage({serviceWorkers:'block'})
  page.on('console',msg=>console.log(msg.text()))
  await page.route('**/*',async route=>{
    const url=route.request().url()
    if(!url.startsWith(home))return route.abort()
    const item=url.slice(home.length)
    if(!item)return route.fulfill({contentType:'text/html',body:'<!doctype html>'})
    if(paths.has(item))return route.fulfill({contentType:'text/javascript',body:paths.get(item)})
    if(/^vendor\/background-effects\/longpipe\/([\w-]+\.js|model_xl\.packed\.bin)$/.test(item))
      return route.fulfill({path:resolve(root,item)})
    if(/^(image|alpha)\/\d+$/.test(item)){
      return route.continue()
    }
    return route.abort()
  })
  await page.goto(home)
  const rows=await page.evaluate(async ({files,size})=>{
    const {classify,metrics}=await import('./score20.js')
    const lib=await import('./vendor/background-effects/longpipe/model.js')
    const {unpackWeights}=await import('./longpipe-packed.js')
    const {createGpuEffect}=await import('./longpipe-webgpu.js')
    const weights=unpackWeights(await (await fetch('./vendor/background-effects/longpipe/model_xl.packed.bin')).arrayBuffer())
    const effect=await createGpuEffect({lib,weights,width:size,height:size===1280?768:size===1024?640:512,mode:'replace',learned:true,config:lib.TIER_CONFIG.xl})
    if(!effect.integer)throw Error('Expected packed XL')
    const ctx=new OffscreenCanvas(1920,1080).getContext('2d',{willReadFrequently:true,alpha:false})
    const load=i=>Promise.all(['image','alpha'].map(async k=>{
      const img=new Image()
      img.src='./'+k+'/'+i
      await img.decode()
      return img
    }))
    let next=load(0), stats
    const results=[]
    try {
      const start=performance.now()
      for(const [i,{frame,fps,videoId}] of files.entries()) {
        if(frame===0){
          effect.resetHistory()
          stats=[0,1,2].map(()=>metrics(videoId,true,true))
        }
        const [img,alpha]=await next
        if(i+1<files.length)next=load(i+1)
        ctx.drawImage(img,0,0)
        const src=new VideoFrame(ctx.canvas,{timestamp:Math.round(frame*1e6/fps)})
        const task=effect.render(src,.15,frame*1000/fps)
        ctx.drawImage(alpha,0,0)
        const y=ctx.getImageData(0,0,1920,1080).data
        const region=classify(y,1920,1080,18)
        const image=await task
        src.close()
        ctx.drawImage(image,0,0)
        image.close()
        const mask=ctx.getImageData(0,0,1920,1080).data
        for(const [j,test] of stats.entries())test.add(mask.subarray(j),y,region)
        if(frame===47){
          const line=stats.map(test=>test.end())
          results.push(line)
          console.log(i+1,Math.round((performance.now()-start)/1000),JSON.stringify(line))
        }
      }
      await effect.sync()
    }finally{effect.close()}
    return results
  },{files:files.map(({frame,fps,videoId})=>({frame,fps,videoId})),size})
  assert.equal(rows.length,12)
  await writeFile(resolve(HD,'round20motion',size+(calm?'-calm':quiet?'-quiet':'-gpu')+'.json'),JSON.stringify(rows),{flag:'wx'})
} finally {server.close();await browser.close()}
