// Run from meet/. Optional TEST_CAMERA supplies local 1080p30 I420 Y4M.
// Only aggregates leave the browser. The test page cannot contact other sites.
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { readFileSync, openSync, readSync, closeSync } from 'node:fs'
import assert from 'node:assert/strict'
import { kernel27 } from './kernel27.mjs'
import { variants } from './grain27-trials.mjs'
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const env = process.env
const backends = (env.API27 || 'webgpu,webgl').split(',')
const modes = (env.CASES27 || 'off,old,release').split(',')
const count = Number(env.FRAMES27 || 16)
const sets = (env.SETS27 || '0,1,2,4,7').split(',').map(Number)
const verify = process.argv.includes('--verify')
const real = !verify && env.REAL27 === '1'
const height = Number(env.HEIGHT27||1080)
assert.ok([720,1080].includes(height))
const width = height*16/9
const origin = 'http://127.0.0.1:4173/meet/'
const assets = new Map()
function add(name, file) {
  assets.set(name, readFileSync(file, 'utf8'))
}
for (const f of ['longpipe-kernel','longpipe-detail','longpipe-network','longpipe-webgpu','longpipe-webgl','longpipe-noise']) {
  add(f+'.js',f+'.js')
  if(!verify) assets.set('old/'+f+'.js',execFileSync('git',['show','d8b8004:meet/'+f+'.js'],{encoding:'utf8'}))
}
// The first implementation is a frozen reference for the temporal,
// kernel and resize experiments. Only release reads the current source.
if (env.TASK27==='scale' || modes.some(m=>m==='spatial' || m==='temporal' || m.startsWith('kernel-'))) {
  for(const file of ['longpipe-webgpu.js','longpipe-noise.js']) {
    assets.set('temporal/'+file,execFileSync('git',['show','2158ad4:meet/'+file],{encoding:'utf8'}))
  }
}
if(env.TASK27==='scale') {
  const { scale27 } = await import('./scale27.mjs')
  add('scale.js','benchmarks/hd/scale27-check.js')
  for(const mode of ['linear','loads']) assets.set(mode+'/longpipe-webgpu.js',scale27(assets.get('temporal/longpipe-webgpu.js'),mode))
}
if(env.TASK27==='view') {
  assert.ok(!real && modes[0]==='off')
  const demo=readFileSync('benchmarks/hd/noise21-demo.js','utf8')
  assets.set('scene.js',demo.slice(demo.indexOf('const W='),demo.indexOf('// The repeated tile')).replace('function drawing()', 'export function drawing()'))
  add('view.js','benchmarks/hd/grain27-view.js')
}
add('rtc.js','benchmarks/hd/grain27-rtc.js')
add('camera-encoding.js','camera-encoding.js')
add('batch.js','benchmarks/hd/grain27-batch.js')
for (const mode of modes) {
  if (['off','old','score','release','spatial','temporal'].includes(mode)) continue
  const trial = mode.startsWith('kernel-') ? kernel27(mode, name=>assets.get('temporal/'+name)) :
    variants(mode, name=>assets.get('old/'+name))
  for (const [file, text] of Object.entries(trial)) assets.set(mode+'/'+file,text)
}
// GPU timestamps are queried after each batch. They exclude presentation,
// readback, media handling and any work outside these render passes.
function measure27(assets, profile) {
  assets.set('clock.js',profile.replace("if(!gpu.inference)", "if(!gpu.composite)"))
  for(const [name,src] of assets) {
    if(!name.endsWith('longpipe-webgpu.js')) continue
    const body=src.replace("requiredFeatures: half ? ['shader-f16'] : []",
      "requiredFeatures: ['timestamp-query',...(half?['shader-f16']:[])]")
      .replace('const jobs = []','const trace=timestamp18(device)\n  const jobs = []')
      .replace('const pass = encoder.beginRenderPass({',`const pass = encoder.beginRenderPass({
        timestampWrites:trace.pass(program===convert?'convert':program===probe?'sample':'composite'),`)
      .replace('resetHistory() {','timing:trace.collect, resetHistory() {')
    if(!body.includes('timing:trace.collect') || !body.includes('timestampWrites:trace'))
      throw Error('Invalid timestamp site')
    assets.set(name,"import {timestamp18} from '/meet/clock.js'\n"+body)
  }
}
if(env.TASK27==='timing') measure27(assets,readFileSync('benchmarks/hd/profile18.js','utf8'))
function y4m(file) {
  const fd = openSync(file,'r')
  const bytes = Buffer.alloc(512)
  const offsets = []
  const length = width*height*3/2
  let pos = 0
  for (;;) {
    if (!readSync(fd,bytes,0,bytes.length,pos)) break
    const end = bytes.indexOf(10)
    assert.ok(end>0)
    const tag = bytes.toString('ascii',0,end)
    if (!pos) assert.ok(['YUV4MPEG2','W'+width,'H'+height,'C420'].every(t=>tag.includes(t)))
    else {
      assert.ok(tag.startsWith('FRAME'))
      offsets.push(pos+end+1)
      pos += length
    }
    pos += end+1
  }
  return {
    close:()=>closeSync(fd),
    get(i) {
      const frame = Buffer.alloc(length)
      assert.equal(readSync(fd,frame,0,length,offsets[i%offsets.length]),length)
      return frame
    }
  }
}
const source = real && y4m(env.TEST_CAMERA)
const matching = real && env.KIND27 === 'matched' && y4m(env.NOISY27)
const browser = await chromium.launch({executablePath:env.CHROME_PATH,args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']})
try {
  const page = await browser.newPage({serviceWorkers:'block'})
  page.on('console',m=>{if(m.type()==='error')console.error(m.text().slice(0,450))})
  await page.route('**/*', route => {
    const url = route.request().url()
    if (url===origin) return route.fulfill({contentType:'text/html',body:'<!doctype html>'})
    if (!url.startsWith(origin)) return route.abort()
    const key = url.slice(origin.length)
    if (source && /^i420\/[0-9]+$/.test(key))
      return route.fulfill({contentType:'application/octet-stream',body:source.get(Number(key.slice(5)))})
    if (matching && /^matched\/[0-9]+$/.test(key))
      return route.fulfill({contentType:'application/octet-stream',body:matching.get(Number(key.slice(8)))})
    const body = assets.get(key) ?? (key.includes('/') ? assets.get('old/'+key.split('/').pop()) : null)
    return body ? route.fulfill({contentType:'application/javascript',body}) : route.abort()
  })
  if (env.TASK27==='rtc') await page.context().grantPermissions(['camera'],{origin:new URL(origin).origin})
  await page.goto(origin)
  const rows = []
  if (verify) {
    for (const api of backends) {
      const result=await page.evaluate(async api=>{
        try { return await (await import('./batch.js')).checkGrain(api) }
        catch(e) { throw Error(e.message+' '+(e.stack||'')) }
      },api)
      rows.push(result)
    }
  } else for (const api of backends) for (const amount of sets) {
    const opts = {api, amount, modes, count, real, height, start:Number(env.START27||0), stride:Number(env.STRIDE27||1),
      gain:Number(env.GAIN27||1), kind:env.KIND27||'uniform', task:env.TASK27||'quality',recovery:env.RECOVER27==='1',duration:Number(env.MS27||4000),rate:Number(env.RATE27||3500000)}
    const result = await page.evaluate(async o=>{
      try {
        if(o.task==='scale') return await (await import('./scale.js')).scaled(o.real,o.count)
        if(o.task==='view') return await (await import('./view.js')).sheet(o)
        return await (await import('./batch.js')).batch(o)
      }
      catch (e) { throw new Error(e.message+' '+(e.stack || '')) }
    },opts)
    if (opts.task==='view') await page.locator('main').screenshot({path:env.SHEET27+'-'+api+'-'+amount+'.png'})
    rows.push(...result)
    console.error(api,amount,'complete')
  }
  console.log(JSON.stringify({browser:browser.version(),rows}))
} finally {
  source && source.close()
  matching && matching.close()
  await browser.close()
}
