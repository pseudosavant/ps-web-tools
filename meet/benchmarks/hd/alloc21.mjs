// Exercise the actual model constructor against a recording backend.
// Totals are requested network buffer bytes. Textures and driver overhead
// are outside this counter. No claim about device memory throughput.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import * as lib from '../../vendor/background-effects/longpipe/model.js'
import {unpackWeights} from '../../longpipe-packed.js'
import {trial21} from './trials21.mjs'

for(const [name,value] of Object.entries({
  navigator:{gpu:{wgslLanguageFeatures:new Set(['packed_4x8_integer_dot_product']),getPreferredCanvasFormat:()=>'bgra8unorm'}},
  GPUBufferUsage:{STORAGE:1,COPY_SRC:2,COPY_DST:4,UNIFORM:8},
  GPUTextureUsage:{TEXTURE_BINDING:1,RENDER_ATTACHMENT:2,COPY_DST:4}
}))Object.defineProperty(globalThis,name,{value,configurable:true})

const data=async name=>{
  const bytes=await readFile(new URL('../../vendor/background-effects/longpipe/'+name,import.meta.url))
  return bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)
}
const small=lib.loadWeightsFromBinary(await data('model_small.f16.bin'))
const big=unpackWeights(await data('model_xl.packed.bin'))
const url=code=>'data:text/javascript;base64,'+Buffer.from(code).toString('base64')
async function compiler(variant,xl){
  if(variant==='release')return xl?import('../../longpipe-xl.js'):import('../../longpipe-integer.js')
  const files=trial21(variant)
  const integer=url(files.get('longpipe-integer.js'))
  return import(xl?url(files.get('longpipe-xl.js').replace('./longpipe-integer.js',integer)):integer)
}
function graph(width,height,xl,install,channels){
  let dispatches=0
  const allocated=[]
  const pass={
    setPipeline(){},dispatchWorkgroups(){dispatches++},end(){},
    setBindGroup(_,entries){
      for(const {buffer,write} of entries)buffer.access+=write?'W':'R'
    }
  }
  const device={
    features:new Set(['shader-f16']),
    createBuffer({size,mappedAtCreation}){
      const bytes=mappedAtCreation&&new ArrayBuffer(size)
      const buffer={size,access:'',getMappedRange:()=>bytes,unmap(){}}
      allocated.push(buffer)
      return buffer
    },
    createShaderModule:({code})=>({code}),
    createComputePipeline:({compute})=>({getBindGroupLayout:()=>compute.module.code}),
    createBindGroup({layout,entries}){
      assert.equal(new Set(entries.map(e=>e.resource.buffer)).size,entries.length)
      const writes=new Set([...layout.matchAll(/@binding\((\d+)\)\s*var<storage,\s*read_write>/g)].map(m=>Number(m[1])))
      return entries.map(e=>({buffer:e.resource.buffer,write:writes.has(e.binding)}))
    },
    createCommandEncoder:()=>({beginComputePass:()=>pass,finish(){}}),queue:{submit(){}}
  }
  const canvas={width,height,getContext:()=>({configure(){}})}
  const gpu=new lib.WebGPUBackend(device,canvas,'f16')
  assert.ok(install(gpu))
  const {wrapper,base}=xl?lib.TIER_CONFIG.xl:lib.TIER_CONFIG.small
  const weights=xl?big:small
  const model=new lib.TierModel(gpu,gpu.tensor(height,width,channels),weights.base,weights.wrapper,wrapper,base)
  model.run()
  const slots=allocated.filter(b=>/W.*W/.test(b.access)).map(({access,size})=>{
    assert.match(access,/^(WR)+$/)
    return [size,access.length/2]
  })
  return {width,height,bytes:allocated.reduce((n,b)=>n+b.size,0),count:allocated.length,slots,dispatches}
}

for(const [width,height] of [[384,224],[448,256],[512,288],[640,384],[1024,640],[1280,768]]){
  const xl=width>=1024
  for(const variant of ['stock',...process.argv.slice(2)]){
    const {installIntegerKernels:install,inputChannels=4}=await compiler(variant,xl)
    const a=graph(width,height,xl,install,inputChannels)
    const b=graph(height,width,xl,install,inputChannels)
    assert.equal(a.bytes,b.bytes)
    console.log(JSON.stringify({variant,...a}))
  }
}
