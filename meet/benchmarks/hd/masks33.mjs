// Read final opacity at the same camera pixels for different model grids.
// Browser requests stay on the intercepted lab origin. No camera or relay.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { change } from './profile18.mjs'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const scenes = [111,112,114,115,127,137,139,141,144,154,156,13]
const frames = Number(process.env.NFRAMES || 12)
const first = Number(process.env.FIRST27 || 0)
const portrait = process.env.PORTRAIT === '1'
assert.ok(Number.isInteger(first) && first >= 0 && Number.isInteger(frames) && frames > 1 && frames+first <= 48)
const modules = new Map()
for (const name of ['webgpu','history-wg','detail','integer','kernel']) {
  const file = 'longpipe-'+name+'.js'
  let source = execFileSync('git', ['show','f6e5c66:meet/'+file],{encoding:'utf8'})
  if (name === 'webgpu') {
    // For replacement without grain there are no opacity shortcuts in this
    // revision. Read the same guided and refined opacity used to blend pixels.
    source = change(source, "return vec4f(mix(bg, ${correct('color')}, a), 1.);",
      'return vec4f(vec3f(a) + 0. * bg, 1.);')
  }
  modules.set(file, source)
}

const browser = await chromium.launch({ executablePath:process.env.CHROME_PATH })
try {
  const page = await browser.newPage({ serviceWorkers:'block' })
  const root = 'http://127.0.0.1:4173/meet/'
  page.on('console', m=>{ if(m.type()==='error')console.error(m.text()) })
  await page.route('**/*', route=>{
    const url = route.request().url()
    if (url === root) return route.fulfill({body:'<!doctype html>',contentType:'text/html'})
    if (!url.startsWith(root)) return route.abort()
    const path = url.slice(root.length)
    if (modules.has(path)) return route.fulfill({body:modules.get(path),contentType:'text/javascript'})
    if (/^vendor\/background-effects\/longpipe\/[\w.-]+\.(js|bin)$/.test(path)) return route.fulfill({path:resolve(path)})
    if (/^v\d+-\d\d(-alpha)?\.png$/.test(path)) return route.fulfill({
      path:resolve(process.env.HD,'round18',path.startsWith('v13-') ? 'hard':'holdout',path)
    })
    return route.abort()
  })
  await page.goto(root)
  const result = await page.evaluate(compare,{scenes,frames,first,portrait})
  console.log(JSON.stringify({browser:browser.version(),frames,first,portrait,...result}))
} finally { await browser.close() }

async function compare({scenes,frames,first,portrait}) {
  const [w,h] = portrait ? [720,1280] : [1280,720]
  const lib = await import('./vendor/background-effects/longpipe/model.js')
  const {createGpuEffect} = await import('./longpipe-webgpu.js')
  const binary = await (await fetch('./vendor/background-effects/longpipe/model_small.f16.bin')).arrayBuffer()
  const weights = lib.loadWeightsFromBinary(binary)
  const ctx = new OffscreenCanvas(w,h).getContext('2d',{willReadFrequently:true})
  const background = ctx.canvas.transferToImageBitmap()
  const effects = []
  for (const [long,short] of [[384,224],[448,256]]) {
    const effect = await createGpuEffect({
      mode:'replace', background, width:portrait?short:long, height:portrait?long:short,
      learned:true, lib, weights, config:lib.TIER_CONFIG.small
    })
    if (effect.integer !== (long===448)) throw Error('Unexpected renderer')
    effects.push(effect)
  }
  async function draw(file) {
    const source = await createImageBitmap(await (await fetch(file+'.png')).blob())
    const scale = Math.max(w/source.width,h/source.height)
    const sw = w/scale, sh = h/scale
    ctx.drawImage(source,(source.width-sw)/2,(source.height-sh)/2,sw,sh,0,0,w,h)
    source.close()
  }
  const counters = () => ({error:0,edgeError:0,motionError:0,lost:0,revealed:0})
  const clips = []
  let clock = 0
  // Equal, consecutive 30 fps timestamps. Exclude readback time from the
  // decision to trust the previous opacity. Reset history between scenes.
  Object.defineProperty(performance,'now',{configurable:true,value:()=>clock})
  try {
    for (const scene of scenes) {
      let previous
      const stats = {scene, pixels:w*h*frames, edges:0, moving:0, before:counters(), after:counters()}
      for (const effect of effects) effect.resetHistory()
      for(let i=first; i<first+frames; i++) {
        clock += 1000/30
        const stem = 'v'+scene+'-'+String(i).padStart(2,'0')
        await draw(stem+'-alpha')
        const truth = ctx.getImageData(0,0,w,h).data
        await draw(stem)
        const frame = ctx.canvas.transferToImageBitmap()
        for (const [id,effect] of effects.entries()) {
          const out = await effect.render(frame)
          ctx.drawImage(out,0,0)
          out.close()
          const result = ctx.getImageData(0,0,w,h).data
          const row = id ? stats.after : stats.before
          for (let p=0;p<truth.length;p+=4) {
            const target = truth[p]
            const error = Math.abs(result[p]-target)
            if (result[p]!==result[p+1] || result[p]!==result[p+2]) throw Error('Expected grayscale output')
            row.error += error
            if (target > 12 && target < 243) {
              if (!id) stats.edges++
              row.edgeError += error
            }
            if (previous && Math.abs(target-previous[p]) > 25) {
              if (!id) stats.moving++
              row.motionError += error
            }
            if (target > 229 && error > 127) row.lost++
            if (target < 26 && error > 127) row.revealed++
          }
        }
        frame.close()
        previous = truth
      }
      clips.push(stats)
    }
    return {w,h,clips}
  } finally {
    delete performance.now
    for (const effect of effects) effect.close()
    background.close()
  }
}
