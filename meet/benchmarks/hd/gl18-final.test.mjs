import {readFile} from 'node:fs/promises'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import * as lib from '../../vendor/background-effects/longpipe/model.js'
import {unpackWeights} from '../../longpipe-packed.js'
import {variant,verifiedVariant} from './gl18-final.mjs'
import {settings18,override18} from './trial18.mjs'
import {fileURLToPath} from 'node:url'

import {beta17} from './source18.mjs'
import {pinned} from './trials21.mjs'
const original=beta17('longpipe-network.js')
const next=variant(original)
import {createNetwork} from '../../longpipe-network.js'
const {packedMatrix}=await import('data:text/javascript;base64,'+
  Buffer.from(next+'\nexport {packedMatrix}\n//# sourceURL=packed-network.js').toString('base64'))
const verified=await import('data:text/javascript;base64,'+
  Buffer.from(verifiedVariant(original)+'\n//# sourceURL=verified-network.js').toString('base64'))

async function bytes(name) {
  const data=await readFile(new URL('../../vendor/background-effects/longpipe/model_'+name+'.bin',import.meta.url))
  return data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength)
}
const small=lib.loadWeightsFromBinary(await bytes('small.f16'))
const hd=lib.loadWeightsFromBinary(await bytes('small.f16'))
const xl=unpackWeights(await bytes('xl.packed'))
const decoder=await bytes('hd.f16')
const {bottleneck,decoder:{blocks,finalUpsample}}=hd.base
let offset=0
for(const layer of [bottleneck,...blocks.flatMap(b=>[b.conv1,b.conv2]),finalUpsample,hd.wrapper.expandFeat,hd.wrapper.upCombine]) {
  for(const key of ['weights','bias']) {
    layer[key]=new Uint16Array(decoder,offset,layer[key].length)
    offset+=layer[key].byteLength
  }
}
assert.equal(offset,decoder.byteLength)

test('candidate is a standalone transformation of the pristine module',async()=>{
  assert.equal(next,variant(original))
  // Verify the original deployment independently of newer workspace allocation.
  assert.equal(next,pinned('longpipe-network.js').replaceAll('\r\n','\n'))
  const current=await readFile(new URL('../../longpipe-network.js',import.meta.url),'utf8')
  assert.equal(current.replaceAll('\r\n','\n').split('// Only recycle hidden planes')[0],next.split('export function createNetwork')[0])
  assert.throws(()=>variant(next))
  assert.doesNotMatch(next,/\bimport\b|benchmarks|gl18/)
  assert.match(next,/const extension = Math.max\(input.w, input.h\) >= 640 && parallel/)
})

// Actual pinned operators with fake resource handles. The recorded probes
// must use a new program and a new texture while the old pair is still live.
function graph({w=640,h=384,weights=hd,parallel=true,capable=true,fail,drift=false,create=createNetwork}={}) {
  let unit=0,current,fbo,error=0
  const bound=[],layers=[],textures=[],programs=[],probes=[],draws=[]
  const release=o=>{assert.ok(!o.deleted);o.deleted=true}
  const state={ready:true}
  const gl=new Proxy({
    NO_ERROR:0,TEXTURE0:0,RGBA32UI:capable?0x8d70:false,
    getExtension:()=>parallel?{COMPLETION_STATUS_KHR:9}:null,
    getError(){const prior=error;error=0;return prior},
    isContextLost:()=>fail==='loss',
    createTexture(){
      if(fail==='allocate'&&programs.at(-1)?.paired)return null
      if(fail==='target'&&textures.at(-1)?.format===gl.RGBA32UI)return null
      const t={}
      textures.push(t)
      return t
    },
    activeTexture:i=>{unit=i},
    bindTexture:(_,t)=>{bound[unit]=t},
    texImage2D(target,level,format,width,height,border,channels,type,data) {
      const tex=bound[unit]
      if(!tex){error=1;return}
      Object.assign(tex,{format,width,height,data})
      if(format!==gl.RGBA32UI)return
      if(fail==='throw')throw Error('Simulated upload exception')
      if(fail==='upload')error=1
    },
    createShader:type=>({type}),
    shaderSource(s,source){s.source=source},
    getShaderParameter:(s,key)=>key==='SHADER_TYPE'?s.type:true,
    createProgram(){const p={attached:[],units:{}};programs.push(p);return p},
    attachShader(p,s){p.attached.push(s)},
    linkProgram(p){p.paired=p.attached[1].source.includes('usampler2D')},
    getAttachedShaders:p=>p.attached,
    getProgramParameter:(p,key)=>key===9?state.ready:!(p.paired&&fail==='link'),
    useProgram:p=>{current=p},
    getUniformLocation:(_,name)=>name,
    uniform1i:(name,value)=>{current.units[name]=value},
    createFramebuffer:()=>({}),
    bindFramebuffer:(_,value)=>{fbo=value},
    framebufferTexture2D:(_a,_b,_c,t)=>{fbo.texture=t},
    drawArrays(){
      const sampler=bound[current.units.u_weights]
      const draw={program:current,texture:sampler,target:fbo.texture,fbo}
      if(fbo.texture.width===1 && fbo.texture.height===1 && current.paired) {
        probes.push(draw)
        if(fail==='draw')error=1
        if(fail==='exception')throw Error('Simulated first draw exception')
      } else draws.push(draw)
    },
    deleteTexture:release,deleteProgram:release,deleteFramebuffer:release
  },{get:(obj,k)=>obj[k]??(k===k.toUpperCase()?k:()=>{})})
  const gpu=new lib.WebGLBackend(gl,{},'f16')
  for(const name of ['Conv2d','ConcatConv2d','ProjResidual']) {
    const make=gpu.ops[name]
    gpu.ops[name]=(...args)=>{
      const op=make(...args)
      if(drift)op.shader=op.shader.replace('base + 2','base+2+0')
      layers.push({op,initial:op.program,texture:op.samplers.find(s=>s.name==='u_weights').texture,
        values:args[name==='Conv2d'?1:2].weights})
      return op
    }
  }
  const pass=()=>({uniform:()=>null,draw(){}})
  const config=weights===xl?lib.TIER_CONFIG.xl:lib.TIER_CONFIG.small
  const model=create(gpu,gpu.tensor(h,w,4),weights,config,lib,pass,()=>null,{})
  model.run()
  const count=draws.length
  draws.length=0
  function finish() {
    while(model.optimize?.()) {}
    model.run()
    assert.equal(draws.length,count)
    for(const draw of draws) {
      assert.ok(!draw.program.deleted && !draw.texture?.deleted && !draw.target.deleted)
      assert.equal(draw.program.paired,draw.texture?.format===gl.RGBA32UI)
    }
  }
  return {layers,textures,programs,probes,model,state,finish}
}

test('pending program leaves the working texture, framebuffer and executable intact',()=>{
  const {layers,programs,probes,model,state}=graph()
  while(!programs.at(-1).paired)assert.ok(model.optimize())
  const {op,texture,initial}=layers.at(-1)
  const {fbo}=op.glCache
  state.ready=false
  assert.ok(model.optimize())
  assert.equal(probes.length,0)
  assert.equal(op.program,initial)
  assert.equal(op.glCache.fbo,fbo)
  assert.ok(!initial.deleted&&!texture.deleted&&!fbo.deleted)
  state.ready=true
  assert.ok(model.optimize())
  assert.equal(op.program,probes[0].program)
  assert.ok(initial.deleted&&texture.deleted&&fbo.deleted)
  assert.ok(probes[0].target.deleted&&probes[0].fbo.deleted)
  assert.equal(op.glCache,null)
})

test('HD and both XL sizes swap only eligible matrices, including rotated input',{skip:!globalThis.Float16Array},()=>{
  for(const [w,h,weights] of [[640,384,hd],[384,640,hd],[1024,640,xl],[768,1280,xl]]) {
    const {layers,probes,finish}=graph({w,h,weights})
    finish()
    assert.equal(probes.length,weights===xl?56:27)
    assert.equal(probes.length,layers.length)
    assert.equal(Math.max(...layers.map(l=>l.values.byteLength))/1024,weights===xl?1044:189)
    for(const {op,texture,initial,values} of layers) {
      const replacement=op.samplers.find(s=>s.name==='u_weights').texture
      const {data}=replacement
      assert.ok(initial.deleted&&texture.deleted&&!replacement.deleted&&op.program.paired)
      assert.deepEqual([replacement.width*2,replacement.height],[texture.width,texture.height])
      assert.equal(data.buffer,values.buffer)
      assert.equal(data.byteOffset,values.byteOffset)
      assert.equal(data.byteLength,values.byteLength)
      for(const j of [0,1,data.length-1]) {
        assert.equal(data[j]&65535,values[2*j])
        assert.equal(data[j]>>>16,values[2*j+1])
      }
    }
  }
})

test('declines unsupported layouts and leaves all legacy textures in place',()=>{
  const {op,values}=graph().layers[0]
  assert.ok(packedMatrix(op,'Conv2d',values))
  assert.equal(packedMatrix(op,'Conv2d',values.subarray(0,values.length-4)),undefined)
  assert.equal(packedMatrix(op,'Conv2d',new Uint16Array(new ArrayBuffer(values.byteLength+2),2)),undefined)
  for(const opts of [{parallel:false},{capable:false},{drift:true},
    {weights:small,w:448,h:256},{weights:small,w:512,h:288},{w:640,h:400}]) {
    const {layers,programs,finish}=graph(opts)
    finish()
    assert.ok(!programs.some(p=>p.paired))
    assert.ok(layers.every(s=>!s.texture.deleted))
  }
})

test('rejected shaders, uploads, context errors and probe failures preserve live operators',()=>{
  for(const fail of ['link','allocate','upload','target','throw','draw','exception','loss']) {
    const {layers,textures,programs,probes,finish}=graph({fail})
    const caches=layers.map(s=>s.op.glCache)
    finish()
    assert.equal(programs.filter(p=>p.paired).length,1,fail)
    assert.ok(programs.filter(p=>p.paired).every(p=>p.deleted),fail)
    assert.ok(textures.filter(t=>t.format===0x8d70).every(t=>t.deleted),fail)
    assert.ok(probes.every(p=>p.fbo.deleted&&p.target.deleted),fail)
    const {op,initial}=layers.at(-1)
    assert.equal(op.program,initial,fail)
    assert.equal(op.glCache,caches.at(-1),fail)
    assert.ok(!initial.deleted,fail)
    assert.ok(layers.every(l=>!l.texture.deleted&&!l.op.program.paired),fail)
    assert.ok(layers[0].initial.deleted,fail)
  }
})

test('the lab can require successful upgrades while retaining the original RGB reference',async()=>{
  graph({create:verified.createNetwork}).finish()
  assert.throws(()=>graph({create:verified.createNetwork,fail:'upload'}).finish(),/matrices switched/)
  const trial=new Map([['longpipe-network.js',original],['longpipe-webgl.js',beta17('longpipe-webgl.js')]])
  await override18(trial,await settings18('glParity18'),fileURLToPath(new URL('../../',import.meta.url)),{rgb:true})
  const candidate=verifiedVariant(trial.get('longpipe-network.js'))
  assert.match(candidate,/usampler2D/)
  assert.doesNotMatch(trial.get('gl18-reference.js'),/usampler2D/)
})
