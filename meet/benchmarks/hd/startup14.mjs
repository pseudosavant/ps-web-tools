// Isolate shader and worker startup with a synthetic frame and local assets.
// Both versions use the same routing, browser profile and timing boundaries.
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve, sep } from 'node:path'
import assert from 'node:assert/strict'

const beta = '8530f1468135604dfa87b357135c2353dbf3456d'
const root = fileURLToPath(new URL('../../',import.meta.url))
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const start = 'http://127.0.0.1:4173/meet/'
const files = new Map()
const changed = ['longpipe-worker.js','longpipe-network.js','longpipe-webgpu.js','longpipe-integer.js']
for (const item of changed) {
  files.set('beta/'+item, execFileSync('git',['show',beta+':meet/'+item]))
  files.set(item,await readFile(resolve(root,item)))
}
const runs = Number(process.env.RUNS || 4)
const order = ['webgl448','webgpu448','webgl640']
const builds = ['beta','overlap','candidate']
const args = {executablePath:process.env.CHROME_PATH || undefined}
const browser = await chromium.launch(args)
try {
  for (let round=0;round<runs;round++) {
    for (const shape of round%2 ? order.toReversed() : order) {
      for (const build of round%2 ? builds.toReversed() : builds) {
        const context=await browser.newContext({serviceWorkers:'block'})
        try {
          const page=await context.newPage()
          const backend=shape.slice(0,-3)
          const width=+shape.slice(-3)
          const height=width===640 ? 384 : 256
          const requested = new Set()
          await context.route('**/*',async route=>{
            const url=route.request().url()
            if (!url.startsWith(start)) return route.abort()
            const item=url.slice(start.length)
            if (!item) return route.fulfill({contentType:'text/html',body:'<!doctype html>'})
            const path=resolve(root,item)
            if (!path.startsWith(resolve(root)+sep)||!/[.](js|bin)$/.test(item)) return route.abort()
            const useOld=changed.includes(item) && (build==='beta'||(build==='overlap' && item!=='longpipe-worker.js'))
            const key=(useOld?'beta/':'')+item
            requested.add(item)
            if (!files.has(key)) files.set(key,await readFile(path))
            const contentType=item.endsWith('js')?'application/javascript':'application/octet-stream'
            await route.fulfill({body:files.get(key),contentType})
          })
          await page.goto(start)
          const row=await page.evaluate(async args=>{
            const {startCompositeWorker} = await import('./longpipe-effects.js')
            const canvas=document.createElement('canvas')
            canvas.width=1280
            canvas.height=720
            const ctx=canvas.getContext('2d',{willReadFrequently:true})
            const ramp=ctx.createLinearGradient(0,0,1280,720)
            ramp.addColorStop(0,'#102946')
            ramp.addColorStop(1,'#ffd392')
            ctx.fillStyle=ramp
            ctx.fillRect(0,0,1280,720)
            const t=performance.now()
            const worker=await startCompositeWorker({...args,mode:'blur',learned:true,signal:new AbortController().signal})
            try {
              const ready=performance.now()
              const first=await worker.render(canvas,.15,15000)
              const end=performance.now()
              ctx.drawImage(first,0,0)
              first.close()
              if(ctx.getImageData(1200,690,1,1).data[0]-ctx.getImageData(5,5,1,1).data[0]<50) throw Error('Blank output')
              const round=n=>+n.toFixed(2)
              return {ready:round(ready-t),dispatch:round(end-ready),first:round(end-t)}
            } finally {worker.close()}
          },{width,height,backend})
          if (backend==='webgpu') assert.ok(requested.has('longpipe-integer.js'))
          console.log(JSON.stringify({name:shape,round,build,...row}))
        } finally {await context.close()}
      }
    }
  }
} finally {await browser.close()}
