// Reuse the same isolated local camera, peer, playback counters and sizing
// as the previous run. Serve archived modules only inside this test browser.
import { execFileSync } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { main } from './receiver19.mjs'
import assert from 'node:assert/strict'

const baseline = 'f3abffed20c513c570af28539133ef1f08070de4'
const variants = ['reference','stock','cadence','light','raw','automatic','automaticGL','packed']
const variant = process.argv[2] || 'packed'
assert.ok(variants.includes(variant))
const files = new Map()
const change = async (file,a,b) => {
  const body = files.get(file) ?? await readFile(file,'utf8')
  assert.equal(body.split(a).length,2,a)
  files.set(file,body.replace(a,()=>b))
}
const sender = 'benchmarks/hd/receiver19.js'
// Archive both generations so the pacing and packed layouts are stable.
const release20 = 'b671fbf8d15fb011d8e19e71c3b28ec542d59d89'
if (variant !== 'raw') {
  for (const file of ['longpipe-webgpu.js','longpipe-webgl.js','longpipe-xl.js','longpipe-integer.js',
    'longpipe-history-wg.js','longpipe-kernel.js','longpipe-selection.js','background-effects.js','background-models.js',
    'longpipe-network.js','longpipe-worker.js','longpipe-effects.js']) {
    files.set(file,execFileSync('git',['show',(variant==='stock'?baseline:release20)+':meet/'+file],{encoding:'utf8'}))
  }
}
// The early release trials used the old output layout with the new
// compositor. The packed trials include the final single-channel decoder.
if (['reference','cadence','light'].includes(variant)) {
  const file = 'longpipe-xl.js'
  files.set(file,execFileSync('git',['show',baseline+':meet/'+file],{encoding:'utf8'}))
}
if (variant==='cadence') {
  await change('background-effects.js','now - lastFrameAt < frameInterval - 3) continue',
    'now - lastFrameAt < frameInterval * .75) continue')
  await change('background-effects.js','Math.min(now, lastFrameAt + frameInterval)',
    'Math.min(now + frameInterval / 4, lastFrameAt + frameInterval)')
}
if (variant==='light') {
  // Reduce just the visible preview. No model, receiver or encoding change.
  await change(sender, 'preview.width = 480','preview.width = 160')
}
if (variant.startsWith('automatic')) {
  assert.equal(process.env.RECEIVER19,'adaptive')
  await change(sender,"detail:source==='small'?'auto':'xl-webgpu'","detail:'auto'")
  const fixed=variant==='automaticGL'?"'webgl'":'undefined'
  await change(sender,"renderer:'webgpu',strictRenderer:true","renderer:"+fixed)
  await change(sender,"effect.backend !== 'longpipe-webgpu'","!['longpipe-webgpu','longpipe-webgl'].includes(effect.backend)")
}
if (variant==='raw') assert.equal(process.env.RECEIVER19,'raw')
await main(process.env,'--local',files,variant)
