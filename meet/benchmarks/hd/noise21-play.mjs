// Replay the same 1080p30 fake input into two private local endpoints.
import assert from 'node:assert/strict'
import { main } from './receiver19.mjs'
import { noiseProfiles21 } from './noise21-filter.js'
import { pinned, inject21 } from './noise21-activation.mjs'

import {switchRenderer,switchPeer} from './noise21-switch.mjs'

const variant=process.argv[2] || 'stock'
const paired=['pairedAB','pairedBA'].includes(variant)
assert.ok(paired || noiseProfiles21.includes(variant))
const modules=['detail','effects','history','history-wg','integer','kernel','network',
  'packed','selection','support','webgl','webgpu','worker','xl']
const files=new Map()
for(const file of [...modules.map(s=>'longpipe-'+s+'.js'),'background-settings.js',
  'background-effects.js','background-models.js','benchmarks/hd/receiver19.js','video-quality.js']) {
  files.set(file,pinned(file))
}
if(paired){
  assert.equal(process.env.WINDOWS19,'1')
  files.set('longpipe-webgpu.js',switchRenderer())
  files.set('benchmarks/hd/receiver19.js',switchPeer(variant==='pairedBA'))
} else for(const api of ['webgl','webgpu']) files.set('longpipe-'+api+'.js',inject21(api,variant,96))
if(process.env.AUTO21==='1') {
  assert.equal(process.env.RECEIVER19,'adaptive')
  const file='benchmarks/hd/receiver19.js'
  const before=files.get(file)
  const after=before.replace("detail:source==='small'?'auto':'xl-webgpu'","detail:'auto'")
    .replace('return {visible,valid:visible','return {automatic:true,visible,valid:visible')
  assert.notEqual(before,after)
  files.set(file,after)
}
await main(process.env,'--local',files,variant)
