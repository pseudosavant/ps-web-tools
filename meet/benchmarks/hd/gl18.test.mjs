import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {original18} from './source18.mjs'
import {fileURLToPath} from 'node:url'
import * as lib from '../../vendor/background-effects/longpipe/model.js'
import {unpackWeights} from '../../longpipe-packed.js'
import {gl18,glModes18} from './gl18.mjs'
import {transpose18,pairs18} from './gl18.js'
import {warm18,alpha18} from './gl18-parity.js'
import {override18,settings18} from './trial18.mjs'
import {installBank18} from './gl18-bank.js'

const dir=fileURLToPath(new URL('../../',import.meta.url))
const read=original18
const file='longpipe-network.js'

test('worker overrides keep the unmodified reference isolated and reject unused options',async()=>{
  const source=await read('longpipe-webgl.js')
  const trial=new Map([['reference18.js',source],[file,await read(file)]])
  await gl18(trial,dir,'glInner18+glOuter18')
  assert.equal(trial.get('gl18-reference.js'),await read(file))
  assert.match(trial.get('reference18.js'),/gl18-reference\.js/)
  assert.doesNotMatch(trial.get(file),/return stock\(\)/)
  await assert.rejects(gl18(new Map(),dir,'glWrong18'))
  await assert.rejects(gl18(new Map(),dir,'glTrace18'))
  await assert.rejects(gl18(new Map(),dir,'glParity18'))
  await assert.rejects(gl18(new Map(),dir,'glFold18+glFold18'))
  await assert.rejects(gl18(new Map(),dir,'glTable18+glPair18'))
  await assert.rejects(gl18(new Map(),dir,'glUniform18+glInputBank18'))
  await assert.rejects(gl18(new Map(),dir,'glDecoder18+glFeatureBank18'))
  const profile=new Map([['longpipe-webgl.js',source],[file,await read(file)]])
  await override18(profile,await settings18('glTrace18+glDecoder18+activated18'),dir,{profile:true})
  assert.match(profile.get(file),/\["glTrace18","glDecoder18"\]/)
  assert.match(profile.get('longpipe-worker.js'),/while\(effect\.optimize\(\)\)/)
  const small=new Map()
  await override18(small,await settings18('glWake18+glParity18'),dir,{rgb:true})
  assert.match(small.get(file),/>= 448 && parallel/)
  assert.match(small.get('gl18-reference.js'),/>= 640 && parallel/)
})

test('direct uniform stages keep channel order and reuse uploads and destinations',()=>{
  const ops={},programs=[],draws=[],uploads=[]
  const gpu={
    gl:{uniform4fv:(name,v)=>uploads.push([name,v.length]),uniform2f:name=>uploads.push([name,2])},
    tensor:(h,w,c)=>({h,w,c,texture:{}})
  }
  function pass(gl,source) {
    programs.push(source)
    return {uniform:name=>name,draw:(dest,texture)=>draws.push([dest,texture])}
  }
  installBank18(ops,gpu,pass,(gl,t,w,h)=>({t,w,h}),(v,n)=>{assert.equal(v.length,n);return v})
  const param=(n,b)=>({weights:new Uint16Array(n),bias:new Uint16Array(b)})
  const input={w:449,h:255,c:4,texture:{}},features={w:225,h:128,c:32,texW:1800,texture:{}}
  const down=ops.DownAdapter(input,param(144,4),param(16,4),{stride:2})
  const expand=ops.ConvExpand(features,param(576,2))
  for(let i=0;i<2;i++){down.run();expand.run()}
  assert.deepEqual(uploads.map(([,n])=>n),[144,4,16,4,576,2])
  assert.equal(programs.length,2)
  assert.match(programs[0],/center=ivec2\(gl_FragCoord.xy\)\*2/)
  assert.match(programs[1],/ivec2\(q.x\*8\+g,q.y\)/)
  assert.match(programs[1],/a.xy\*v.x\+a.zw\*v.y\+b.xy\*v.z\+b.zw\*v.w/)
  for(let i=0;i<4;i++) {
    const [target,texture]=draws[i]
    assert.equal(texture,i%2?features.texture:input.texture)
    assert.equal(target.t,i%2?expand.output.texture:down.output.texture)
    assert.deepEqual([target.w,target.h],[225,128])
    assert.equal(target,draws[i%2][0])
  }
  const portrait=ops.DownAdapter({...input,w:255,h:449},param(144,4),param(16,4),{stride:2})
  assert.deepEqual([portrait.output.w,portrait.output.h],[128,225])
  assert.throws(()=>ops.ConvExpand({...features,c:16},param(576,2)))
})

test('warm parity records direct alpha error before history in both renderers',async()=>{
  const trial=new Map()
  await override18(trial,await settings18('glParity18+glFold18'),dir,{rgb:true})
  for(const file of ['reference18.js','longpipe-webgl.js']) {
    assert.match(trial.get(file),/network\.run\(\)\s+gl\.readPixels[^]+?history\.run\(\)/)
  }
  assert.match(trial.get('longpipe-worker.js'),/warm18\(reference18,effect/)
  assert.match(trial.get('benchmarks/hd/rgb18.js'),/alpha:globalThis\.mask18/)
  assert.doesNotMatch(trial.get('gl18-reference.js'),/rewrite18|return stock\(\)/)
  let calls=0
  const side={optimize:()=>++calls%2===1}
  await warm18(side,side,640,384)
  assert.equal(calls,4)
  await warm18({},side,448,256)
  assert.equal(calls,6)
  await assert.rejects(warm18({},side,1280,768))
  const base=new Float32Array(16),candidate=base.slice()
  base[12]=.5
  candidate[12]=.25
  candidate[4]=1/512
  candidate[13]=1
  const v=alpha18(base,candidate,2,2)
  assert.deepEqual([v.changed,v.max,v.worst,v.overByte,v.flips,v.mae],[2,.25,[1,1],1,1,(.25+1/512)/4])
  assert.equal(alpha18(base,base,2,2).worst,null)
  assert.throws(()=>alpha18(base,base,2,3))
  candidate[0]=NaN
  assert.throws(()=>alpha18(base,candidate,2,2))
})

test('weight transpose keeps all four lanes of each matrix column',()=>{
  for(const [w,h] of [[16,6],[168,9*16],[24,1]]) {
    const values=Uint16Array.from({length:4*w*h},(_,i)=>i)
    const packed=transpose18(values,w,h)
    for(let i=0;i<w*h;i++)for(let c=0;c<4;c++)
      assert.equal(packed[4*(Math.floor(i/w)+(i%w)*h)+c],values[4*i+c])
    assert.deepEqual(transpose18(packed,h,w),values)
  }
  assert.throws(()=>transpose18(new Uint16Array(3),1,1))
  const data=Uint16Array.from({length:1024},(_,i)=>(i*97)&65535)
  const words=pairs18(data)
  assert.equal(words.length,data.length/2)
  assert.deepEqual(Array.from(words).flatMap(v=>[v&65535,v>>>16]),Array.from(data))
})

test('plane index remains exact at fragment centers up to the graph guard',()=>{
  for(const w of [5,8,10,12,16,20,24,28,32,40,64,80,96,160,192,320,384]) {
    const inv=Math.fround(1/w)
    for(let group=0;group*w<65536;group++)for(const x of [0,w-1])
      assert.equal(Math.floor(Math.fround((group*w+x+.5)*inv)),group)
  }
})

// Inspect the actual vendor graph, both before and after asynchronous
// specialization. No offscreen contexts, camera access or real GPU work.
function mock() {
  const noop=()=>{},make=()=>({})
  let texture,current,filter
  const draws=[],uploads=[]
  const gl={
    VERTEX_SHADER:1,FRAGMENT_SHADER:2,SHADER_TYPE:3,COMPILE_STATUS:4,LINK_STATUS:5,TEXTURE0:0,
    getExtension:()=>({COMPLETION_STATUS_KHR:6}),getParameter:()=>1024,
    createFramebuffer:make,createTexture:make,createShader:type=>({type}),createProgram:()=>({attached:[]}),
    getShaderParameter:(s,key)=>key===3?s.type:true,getProgramParameter:p=>!p.deleted,
    shaderSource(s,source){s.source=source},
    attachShader(program,shader){program.attached.push(shader)},
    getAttachedShaders:p=>p.attached,
    deleteProgram(p){p.deleted=true},
    deleteTexture(t){t.deleted=true},
    bindTexture(target,t){assert.ok(!t.deleted);texture=t},
    texImage2D(target,level,format,w,h,border,channels,type,data) {
      if(data)assert.equal(w*h*4,data.length)
      Object.assign(texture,{w,h})
    },
    getUniformLocation:(program,name)=>({name}),
    useProgram(p){assert.ok(!p.deleted);current=p},
    uniform4fv(loc,values){if(loc)uploads.push([loc.name,values.length])},
    bindSampler(unit,sampler){if(unit===0)filter=sampler},
    drawArrays(){
      const source=current.attached[1].source
      assert.equal(!!filter,source.includes('textureLod('))
      assert.doesNotMatch(source,/\bundefined\b/)
      draws.push(source)
    },
    texParameteri:noop,compileShader:noop,linkProgram:noop,deleteShader:noop,bindFramebuffer:noop,
    deleteFramebuffer:noop,framebufferTexture2D:noop,activeTexture:noop,viewport:noop,
    bindVertexArray:noop,uniform2f:noop,uniform1i:noop
  }
  return {gpu:new lib.WebGLBackend(gl,{},'f16'),draws,uploads}
}

async function build(weights,xl,flags,small=false) {
  const trial=new Map()
  await gl18(trial,dir,flags)
  const module=trial.get(file).replaceAll('./benchmarks/hd/gl18',new URL('gl18',import.meta.url).href)
  const url='data:text/javascript;base64,'+Buffer.from(module+'\n//# sourceURL=gl18-network-test.js').toString('base64')
  const {createNetwork}=await import(url)
  const ctx=mock()
  const input=ctx.gpu.tensor(...(xl?[768,1280]:small?[256,448]:[640,384]),4)
  const pass=()=>({uniform:()=>null,draw(){}})
  const model=createNetwork(ctx.gpu,input,weights,xl?lib.TIER_CONFIG.xl:lib.TIER_CONFIG.small,lib,pass,()=>null,{})
  model.run()
  assert.equal(!!model.optimize,!small||flags.includes('glWake18'))
  while(model.optimize?.()) {}
  const count=ctx.draws.length
  ctx.draws.length=0
  model.run()
  assert.equal(ctx.draws.length,count)
  return ctx
}

for(const xl of [false,true])test('pinned '+(xl?'XL':'Small')+' graph submits the intended kernels',
  {skip:!globalThis.Float16Array},async()=>{
    const name=xl?'model_xl.packed.bin':'model_small.f16.bin'
    const bytes=await readFile(new URL('../../vendor/background-effects/longpipe/'+name,import.meta.url))
    const data=bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length)
    const weights=xl?unpackWeights(data):lib.loadWeightsFromBinary(data)
    const all=glModes18.filter(k=>!k.endsWith('Bank18')&&!['glTrace18','glParity18','glPair18','glTable18','glSplit18'].includes(k))
    const {draws,uploads}=await build(weights,xl,all)
    assert.equal(draws.filter(s=>s.includes('textureLod(')).length,xl?5:4)
    assert.equal(draws.filter(s=>s.includes('vec4 left18=')).length,1)
    assert.equal(draws.filter(s=>s.includes('ivec2(w_row,base)')).length,xl?39:21)
    assert.equal(uploads.filter(([key,n])=>key==='u_weights18[0]'&&n===576).length,2)
    if(!xl)for(const flag of all) {
      const each=await build(weights,false,[flag])
      assert.equal(each.draws.length,draws.length+Number(flag!=='glFold18'))
    }
    const pair=await build(weights,xl,['glPair18','glSplit18','glPoint18','glUniform18'],!xl)
    assert.equal(pair.draws.filter(s=>s.includes('unpackHalf2x16')).length,xl?57:28)
    assert.equal(pair.draws.filter(s=>s.includes('for(int i=A;i<I;i++)')).length,xl?3:2)
    const table=await build(weights,xl,['glTable18','glSplit18','glPoint18','glWake18'],!xl)
    assert.ok(table.draws.some(s=>s.includes('u_weights18[w_row*')))
    assert.ok(table.draws.every(s=>!s.includes('int in_x=x_out,in_y=y_out')||!s.includes('for (int ky')))
    for(const flag of ['glHeadBank18','glInputBank18','glFeatureBank18']) {
      const bank=await build(weights,xl,[flag],!xl)
      assert.equal(bank.draws.length,draws.length+1-(flag==='glHeadBank18'?2:1))
    }
  })
