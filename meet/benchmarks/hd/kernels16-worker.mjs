// Run the protected WebGPU worker with an in-memory variant. Reject
// fallback so we never report float timings as an integer result.
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve, sep } from 'node:path'
import { variant, beta15Integer } from './kernels16.mjs'

const env=process.env
const {chromium}=createRequire(import.meta.url)(env.PLAYWRIGHT_PATH||'playwright')
const root=fileURLToPath(new URL('../../',import.meta.url))
const url='http://127.0.0.1:4173/meet/'
const browser=await chromium.launch({executablePath:env.CHROME_PATH||undefined})
const text=name=>readFile(resolve(root,name),'utf8')
try {
  const context=await browser.newContext({serviceWorkers:'block'})
  const source=beta15Integer()
  const base=await text('longpipe-worker.js')
  assert.ok(base.includes('settings.width = width') && base.includes('if (!changed || !effect.integer) throw error'))
  const worker=base.replace('settings.width = width',
    "if(!effect.integer) throw Error('Unexpected fallback'); settings.width = width")
    .replace('if (!changed || !effect.integer) throw error','throw error')
  const burst=(await text('benchmarks/hd/burst15.js')).replace("backend:'webgl'","backend:'webgpu'")
  let body
  await context.route('**/*',route=>{
    const target=route.request().url()
    if(target===url)return route.fulfill({body:'<!doctype html>',contentType:'text/html'})
    const key=target.slice(url.length)
    const path=resolve(root,key)
    if(!target.startsWith(url)||!path.startsWith(resolve(root)+sep))return route.abort()
    if(key==='fixture/burst')return route.fulfill({path:resolve(env.HD,'round15/data/hd/camera-6-00.png')})
    const override=new Map([['longpipe-worker.js',worker],['longpipe-integer.js',body],['benchmarks/hd/burst15.js',burst]]).get(key)
    if(override)return route.fulfill({body:override,contentType:'text/javascript'})
    return /[.](js|bin)$/.test(path)?route.fulfill({path}):route.abort()
  })
  const cases=(env.MODES||'int,compact').split(',')
  const calibration=cases.some(name=>/correct|half/.test(name)) &&
    JSON.parse(await readFile(resolve(env.HD,'time/int-moments.json'),'utf8'))
  for(const [w,h] of [[448,256],[512,288]]) for(let round=0;round<2;round++){
    for(const name of round?cases.toReversed():cases){
      body=variant(source,name,calibration)
      const page=await context.newPage()
      try {
        await page.goto(url)
        const result=await page.evaluate(async args=>(await import('./benchmarks/hd/burst15.js')).measure(args),
          {config:{backend:'webgpu',fixedSize:{w,h}},ms:1050})
        console.log(JSON.stringify({name,w,h,round,...result}))
      } finally {await page.close()}
    }
  }
}finally{await browser.close()}
