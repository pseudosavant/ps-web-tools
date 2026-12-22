import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {temporalPass18,temporalReplay18,temporalShader18} from './temporal18.mjs'
import {liveCorrection17} from './trial17.mjs'
import {wgShaders18} from './wgstage18.mjs'
import {localShader17} from './local17.js'

const dir=fileURLToPath(new URL('../../',import.meta.url))
const text=name=>readFile(new URL('../../'+name,import.meta.url),'utf8')
const shader='benchmarks/hd/correction17.js'
const replay='benchmarks/hd/renderer.js'

function dummy(rings) {
  const layer=(r,c)=>({b:Array(r).fill(.1),w:Array.from({length:r},()=>Array(c).fill(.01))})
  return {rings,stats:8,extra:.28,gate:.04,temporal18:true,layers:[layer(16,4+8*rings),layer(1,16)]}
}

test('temporal probes replace one ring and preserve the learned span',()=>{
  for(const n of [3,4]){
    const fit=dummy(n)
    const glsl=temporalShader18(fit)
    assert.equal(glsl.match(/ring17\(p,/g).length,n-1)
    assert.equal(glsl.match(/span=max\(span,/g).length,n-1)
    assert.equal(glsl.match(/textureLod\(backdrop,/g).length,1)
    assert.equal(glsl.includes('flow2'),n===4)
    assert.ok(glsl.includes('vec4 h0_'+(2*n)+'=vec4(flow0,flow1,'))
    assert.ok(!glsl.includes('NaN')&&!glsl.includes('undefined'))
    delete fit.temporal18
    assert.equal(temporalShader18(fit),localShader17(fit))
  }
  assert.throws(()=>temporalShader18(dummy(2)))
})

test('both renderer paths reuse a previous texture and invalidate on reset or long gaps',async()=>{
  const base=await text(shader)
  const patched=temporalReplay18(shader,base)
  const src=temporalReplay18(replay,await text(replay))
  assert.ok(src.includes('correction.refresh(source,matte,timeMs,reset18)'))
  const module=await import('data:text/javascript;charset=utf-8,'+encodeURIComponent(patched))
  let count=0
  const gl={createTexture:()=>++count,bindTexture(){},texStorage2D(){}}
  const target=(_,texture)=>({texture})
  const seen=[]
  const pass=()=>({draw:(dst,rgb,matte,prior)=>{if(dst.texture===2)seen.push(prior)}})
  const step=module.correction17(gl,pass,target,640,384,{level:true,temporal18:true})
  for(const [time,tex,reset] of [[10,'a'],[43,'b'],[76,'a'],[109,'b',true],[234,'a'],[267,'b'],[267,'a']]){
    step.refresh(0,tex,time,reset)
  }
  step.reset18()
  step.refresh(0,'b',300)
  assert.deepEqual(seen,['a','a','b','b','a','a','a','b'])
  assert.equal(count,2)
  const settings={level:true,map:'',temporal18:true,local:temporalShader18(dummy(4))}
  const path='longpipe-webgl.js'
  const trial=new Map([[path,liveCorrection17(await text(path),settings)]])
  await temporalPass18(trial,dir)
  assert.equal(trial.get(shader),patched)
  assert.ok(trial.get(path).includes('correction.refresh(source,matte,time18,resized)'))
  assert.ok(trial.get(path).includes('correction.reset18()'))
})

test('the WGSL and GLSL correction layers consume matching motion features',()=>{
  const risk={rows:Array(8).fill(Array(10).fill(.05)),radii:[2],bias:0}
  for(const n of [3,4])for(const half of [true,false]){
    const fit=dummy(n)
    const wg=wgShaders18(risk,fit,{half})
    assert.equal(wg.temporal,true)
    assert.equal(wg.lift.match(/span=max\(span,/g).length,n-1)
    assert.equal(wg.lift.match(/textureSampleLevel\(prior,/g).length,1)
    assert.equal(wg.lift.includes('r2.projected'),n===4)
    assert.ok(wg.lift.includes('let h0_'+(2*n)+'='))
    assert.ok(wg.lift.includes('jump,abs(jump),c,jump*c'))
    assert.ok(!wg.lift.includes('NaN')&&!wg.lift.includes('undefined'))
  }
})
