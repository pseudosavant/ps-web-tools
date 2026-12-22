// Render packed XL and Clear19 together. Only derived planes are saved, privately.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { wgShaders18, wgStage18 } from './wgstage18.mjs'

const { HD, PLAYWRIGHT_PATH, CHROME_PATH } = process.env
const root = fileURLToPath(new URL('../../', import.meta.url))
const lab = resolve(HD, 'round20motion')
const smoke = process.argv.includes('--smoke')
const size = process.argv.includes('--small') ? 1024 : 1280
const read = async f => JSON.parse(await readFile(resolve(HD,f), 'utf8'))
const commit = 'f3abffed20c513c570af28539133ef1f08070de4'
const source = name => execFileSync('git', ['show',commit+':meet/'+name], {cwd:root, encoding:'utf8'})
const correction = wgShaders18(await read('round18/uncertain/hybrid.json'),
  await read('round19/staged/clear19.json'), {scale:1, half:true, drive:'coherent18'})
let body = source('longpipe-webgpu.js')
function swap(from, to) {
  assert.equal(body.split(from).length,2,from)
  body = body.replace(from,()=>to)
}
// This version binds two additional blur strengths. Neither is used on this mask path.
swap('acrossGroups = masks.map(mask => resources(', 'acrossGroups = masks.map(mask=>resources(')
body = wgStage18(body, correction)
swap('async render(frame, strength = 0.15)', 'async render(frame, strength = 0.15, timestamp)')
swap('const now = performance.now()', 'const now = timestamp')
swap('finishGroups = shown18.map(mask => resources(finish, camera, sampler, mask, ...(scene ? [scene] : [])))',
  'finishGroups = shown18.map((lift,i) => resources(finish, camera, sampler, masks[i], lift, masks[1-i]))')
const guide = body.match(/fn guided\([^]*?return clamp\(acc\.x \/ acc\.y, 0\., 1\.\);\s*}/)[0]
swap('    ${detailWGSL}', '    ${detailWGSL}\n    @group(0) @binding(4) var prior20: texture_2d<f32>;\n    '+
     guide.replace('guided(', 'adjusted(').replaceAll('mask','back'))
swap('let a = guided(uv, color);\n      ${background}', `let a = refineDetail(uv, color, guided(uv, color));
      let b = adjusted(uv, color);
      let delta = abs(textureSampleLevel(mask,linear,uv,0.).gba-textureSampleLevel(prior20,linear,uv,0.).gba);
      let c = min(1.,12.*max(delta.x,max(delta.y,delta.z)));
      return vec4f(a,b,c,1.);`)
const paths = new Map([['longpipe-webgpu.js',body]])
for (const name of ['kernel','xl','integer','detail','packed','history-wg']) {
  const file='longpipe-'+name+'.js'
  paths.set(file,source(file))
}
const files = []
for(const split of ['hard','holdout']) {
  const dir = 'round18/'+split
  const rows = await read(dir+'/manifest.json')
  assert.equal(rows.length,48*(split==='hard'?1:11))
  for (const frame of rows) {
    assert.ok(/^v\d+-\d\d\.png$/.test(frame.image))
    assert.ok(frame.width===1920 && frame.height===1080 && frame.frame>=0 && frame.frame<48)
    if (!smoke || frame.frame<3 && frame.scene===1) files.push({...frame,dir})
  }
}
const out = resolve(lab,(smoke ? 'check' : 'mask')+size)
await mkdir(out,{recursive:true})
const { chromium } = createRequire(import.meta.url)(PLAYWRIGHT_PATH || 'playwright')
const browser = await chromium.launch({executablePath:CHROME_PATH || undefined})
let count = 0
try {
  const home = 'http://127.0.0.1:4173/meet/'
  const page = await browser.newPage({serviceWorkers:'block'})
  page.on('console',msg=>console.log(msg.text()))
  await page.route('**/*',async route=>{
    const req = route.request()
    if(!req.url().startsWith(home))return route.abort()
    const item = req.url().slice(home.length)
    if(!item)return route.fulfill({contentType:'text/html',body:'<!doctype html>'})
    if(paths.has(item))return route.fulfill({contentType:'text/javascript',body:paths.get(item)})
    if(/^vendor\/background-effects\/longpipe\/([\w-]+\.js|model_xl\.packed\.bin)$/.test(item))
      return route.fulfill({path:resolve(root,item)})
    if(/^input\/\d+$/.test(item)){
      const {dir,image}=files[Number(item.slice(6))]
      return route.fulfill({path:resolve(HD,dir,image)})
    }
    if(req.method()==='POST' && item==='outputs/'+count) {
      const payload = req.postDataBuffer()
      assert.equal(payload.readUInt32BE(),0x89504e47)
      await writeFile(resolve(out,files[count].image),payload,{flag:smoke?'w':'wx'})
      count++
      return route.fulfill({body:'ok'})
    }
    return route.abort()
  })
  await page.goto(home)
  await page.evaluate(async ({files,size})=>{
    const lib = await import('./vendor/background-effects/longpipe/model.js')
    const {unpackWeights} = await import('./longpipe-packed.js')
    const {createGpuEffect} = await import('./longpipe-webgpu.js')
    const weights=unpackWeights(await (await fetch('./vendor/background-effects/longpipe/model_xl.packed.bin')).arrayBuffer())
    const effect=await createGpuEffect({lib,weights,width:size,height:size===1280?768:640,mode:'replace',learned:true,config:lib.TIER_CONFIG.xl})
    if (!effect.integer) throw Error('Expected packed XL')
    const input=new OffscreenCanvas(1920,1080).getContext('2d',{willReadFrequently:true,alpha:false})
    const output=new OffscreenCanvas(1920,1080).getContext('2d',{willReadFrequently:true,alpha:false})
    const load=async i=>{
      const img = new Image()
      img.src='./input/'+i
      await img.decode()
      return img
    }
    let next=load(0)
    try {
      const start=performance.now()
      for(const [i,{frame,fps}] of files.entries()) {
        if(frame===0)effect.resetHistory()
        const img=await next
        if(i+1<files.length)next=load(i+1)
        input.drawImage(img,0,0)
        const src=new VideoFrame(input.canvas,{timestamp:Math.round(frame*1e6/fps)})
        const image=await effect.render(src,.15,frame*1000/fps)
        src.close()
        output.drawImage(image,0,0)
        image.close()
        const resp=await fetch('./outputs/'+i,{method:'POST',body:await output.canvas.convertToBlob()})
        if(!resp.ok)throw Error('Output failed')
        if((i+1)%24===0)console.log(i+1,Math.round((performance.now()-start)/1000))
      }
      await effect.sync()
    } finally {effect.close()}
  },{files:files.map(({frame,fps})=>({frame,fps})),size})
  assert.equal(count, files.length)
  console.log(browser.version(),size,count)
} finally {await browser.close()}
