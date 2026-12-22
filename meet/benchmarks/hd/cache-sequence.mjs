// Prepare raw pre-history alpha for the recurrent training split only.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve, sep } from 'node:path'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { readCheckpoint } from './checkpoints.mjs'
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const root = fileURLToPath(new URL('../../',import.meta.url))
const anchors = process.env.ANCHORS17 === '1'
const folder = anchors ? resolve(process.env.LAB,'anchors') : resolve(process.env.SEQUENCE_ROOT)
const rows = []
if (anchors) {
  // Generate only the periodic XL references on the two private non-test splits.
  await mkdir(folder,{recursive:true})
  for(const domain of ['vrm','cam']) for(const split of ['training','validation']) {
    const directory=resolve(process.env.HD,'round15/joint',domain,split)
    const seen=new Map()
    for(const row of JSON.parse(await readFile(resolve(directory,'manifest.json'),'utf8'))) {
      assert.equal(row.split,split)
      const offset=seen.get(row.scene) ?? 0
      seen.set(row.scene,offset+1)
      if (offset%4===0) rows.push({...row,directory})
    }
  }
  assert.equal(rows.length,114)
} else rows.push(...JSON.parse(await readFile(resolve(folder,'manifest.json'),'utf8')))
const video = process.env.VIDEO_TRAIN === '1'
const origin = 'http://127.0.0.1:4173/meet/'
const files = new Map()
for (const row of rows) {
  const id = row.sourceRow
  const subject = Math.floor(id/8)
  assert.ok(Number.isInteger(id))
  if (anchors) {
    assert.ok(id>=100000 && row.width===640 && row.height===384)
  } else if (video) {
    assert.ok(id >= 100000 && ['training','validation'].includes(row.split))
    assert.ok(row.width === 640 && row.height === 384 && row.videoFrame === row.frame+44)
  } else assert.ok((subject>=500 && subject<660) || (subject>=70 && subject<90))
  const directory=anchors ? row.directory : folder
  const path = resolve(directory,row.image)
  assert.ok(path.startsWith(directory+sep) && !files.has('picture/'+id))
  files.set('picture/'+id,path)
}
const browser = await chromium.launch({executablePath:process.env.CHROME_PATH || undefined})
try {
  const page = await browser.newPage({ serviceWorkers:'block' })
  let count = 0
  await page.route('**/*', async route=>{
    const url = route.request().url()
    if (!url.startsWith(origin)) return route.abort()
    const item = url.slice(origin.length)
    if (route.request().method()==='POST' && /^alpha\/\d+$/.test(item)) {
      const id = Number(item.slice(6))
      const bytes = route.request().postDataBuffer()
      assert.ok(files.has('picture/'+id) && bytes.length===640*384)
      await writeFile(resolve(folder,id+'.bin'),bytes)
      if (++count%100===0 || count===1) console.log('Predictions',count,new Date().toISOString())
      return route.fulfill({status:204})
    }
    if (!item) return route.fulfill({contentType:'text/html',body:'<!doctype html>'})
    if (files.has(item)) return route.fulfill({path:files.get(item)})
    const path = resolve(root,item)
    if (!path.startsWith(root) || !/\.(js|bin)$/.test(path)) return route.abort()
    return route.fulfill({path})
  })
  await page.goto(origin)
  await page.evaluate(async ({ids,params,anchors})=>{
    const lib=await import('./vendor/background-effects/longpipe/model.js')
    const {createGpuEffect}=await import('./benchmarks/hd/renderer.js')
    const {createTemporalMatte}=await import('./background-models.js')
    const weights=anchors ? await (await import('./benchmarks/hd/dual16.js')).anchorWeights()
      : lib.loadWeightsFromBinary(await (await fetch('./vendor/background-effects/longpipe/model_small.f16.bin')).arrayBuffer())
    function apply(base,source) {
      for(const [k,v] of Object.entries(source)) {
        if(base[k] instanceof Uint16Array) base[k].set(v)
        else apply(base[k],v)
      }
    }
    if(!anchors) apply(weights,params)
    let gl,mask
    const width=anchors ? 1280 : 640, height=anchors ? 768 : 384
    const effect=createGpuEffect({mode:'blur',width,height,lib,weights,config:anchors ? lib.TIER_CONFIG.xl : lib.TIER_CONFIG.small,
      createTemporalMatte(gpu,rgb,a) {
        gl=gpu.gl
        mask=a.texture
        return createTemporalMatte(gpu,rgb,a)
      }, options:{mask:true,xl:anchors,fused:!anchors,specialize:!anchors}})
    const fbo=gl.createFramebuffer()
    const pixels=new Float32Array(width*height*4)
    const out=new Uint8ClampedArray(640*384)
    const load=async id=>createImageBitmap(await (await fetch('picture/'+id)).blob())
    try {
      let next=load(ids[0])
      for(const [i,id] of ids.entries()) {
        const frame=await next
        if(i+1<ids.length) next=load(ids[i+1])
        if(frame.width!==640||frame.height!==384) throw Error('Wrong training frame size')
        effect.render(frame,.15,i*1000/30).close()
        frame.close()
        gl.bindFramebuffer(gl.FRAMEBUFFER,fbo)
        gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,mask,0)
        gl.readPixels(0,0,width,height,gl.RGBA,gl.FLOAT,pixels)
        if(gl.getError()!==gl.NO_ERROR) throw Error('Could not read raw mask')
        for(let p=0;p<out.length;p++) {
          if(!anchors) out[p]=pixels[4*p]*255
          else {
            const j=8*((p%640)+Math.floor(p/640)*width)
            out[p]=(pixels[j]+pixels[j+4]+pixels[j+4*width]+pixels[j+4*width+4])*(255/4)
          }
        }
        if(!(await fetch('alpha/'+id,{method:'POST',body:out})).ok) throw Error('Cache write failed')
      }
    } finally { effect.close() }
  },{ids:rows.map(r=>r.sourceRow),anchors,params:anchors ? null : await readCheckpoint('deep')})
  assert.equal(count,rows.length)
  console.log('Cached', count)
} finally {await browser.close()}
