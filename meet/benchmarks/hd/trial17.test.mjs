import assert from 'node:assert/strict'
import test from 'node:test'
import {readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {join} from 'node:path'
import {gate17} from './gate17.js'
import {liveCorrection17,settings17,override17} from './trial17.mjs'
import {dualRenderer} from './trial16.mjs'
import {videoExperiment} from './experiments.mjs'
import {metrics} from './video.js'

const root=fileURLToPath(new URL('../../',import.meta.url))
const read=file=>readFile(join(root,file),'utf8')
test('label changes separate lost foreground from residual foreground without counting overshoot',()=>{
  const rgba=values=>Uint8Array.from(values.flatMap(v=>[v,0,0,255]))
  const m=metrics(1,true,true)
  const regions=Uint8Array.from([1,1,1,1,1,2,3])
  const prev=rgba([0,255,0,255,128,255,0])
  m.add(prev,prev,regions)
  m.add(rgba([125,60,220,5,122,255,0]),rgba([255,0,180,60,128,255,0]),regions)
  const s=m.end()
  assert.equal(s.motionPixels,4)
  assert.equal(s.entering,2)
  assert.equal(s.leaving,2)
  assert.equal(s.lagIn,130)
  assert.equal(s.lagOut,60)
  assert.equal(s.motion,27.9412)
  const still=metrics(2,true,true)
  still.add(prev,prev,regions)
  still.add(prev,prev,regions)
  assert.equal(still.end().motion,null)
})

test('gate fit is bounded and validates every learned coefficient',()=>{
  const fit={rows:Array.from({length:8},()=>Array(14).fill(1)),bias:0}
  const glsl=gate17(fit)
  assert.match(glsl,/mix\(a,b,w\)/)
  assert.match(glsl,/support17\(2\./)
  assert.doesNotMatch(glsl,/support17\(8\./)
  assert.throws(()=>gate17(fit,{trust:1.01}))
  fit.rows[7][10]=NaN
  assert.throws(()=>gate17(fit))
  assert.throws(()=>gate17({rows:[],bias:0}))
})

test('spatial correction uses the current camera and a one-channel risk map after temporal fusion',async()=>{
  const live=await read('longpipe-webgl.js')
  const dual=dualRenderer(live,{period:4,shape:[1280,768]})
  const src=liveCorrection17(dual,{local:'mockShader',map:'mockMap',level:false})
  assert.ok(src.includes('a=local17(p,rgb,a,textureLod(guide,p,0.).r)'))
  assert.ok(src.indexOf('matte=dual.run')<src.indexOf('matte=correction.refresh'))
  assert.ok(src.indexOf('matte=correction.refresh')<src.indexOf('const backdrop = blur'))
  assert.ok(src.includes('finish.draw(null, source, matte, backdrop, correction.map)'))
  const stage=liveCorrection17(live,{local:'mockShader',map:'mockMap',level:true})
  assert.ok(!stage.includes('a=local17('))
  assert.ok(stage.includes('correction.refresh(source,matte)'))
})

test('single-channel mask trials change the WebGPU producer and consumer together',async()=>{
  for(const mode of ['alpha16','alpha32']){
    const opts=await settings17('shipped+'+mode,'.')
    const trial=new Map()
    await override17(trial,opts,root)
    assert.ok(trial.get('longpipe-integer.js').includes('c: 1, buffer: storage('))
    const wg=trial.get('longpipe-history-wg.js')
    assert.ok(!wg.includes('alpha[index].r')&&!wg.includes('alpha[i].r'))
  }
  await assert.rejects(settings17('alpha16','.'))
  await assert.rejects(settings17('k4+int17','.'))
  await assert.rejects(settings17('wg8','.'))
  assert.deepEqual(videoExperiment('v512_small_streamHold').shape,[512,288])
  assert.equal(videoExperiment('v512_deep_streamHold'),undefined)
})
