// Count createBuffer requests on a pinned graph. Buffer identity matters.
// Several layers can use different prefixes of the very same storage.
import {readFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
import * as lib from '../../vendor/background-effects/longpipe/model.js'
import {installIntegerKernels as current} from '../../longpipe-integer.js'
import {beta17} from './source18.mjs'

const {installIntegerKernels:previous}=await import('data:text/javascript;base64,'+
  Buffer.from(beta17('longpipe-integer.js')).toString('base64'))
const bytes=await readFile(new URL('../../vendor/background-effects/longpipe/model_small.f16.bin',import.meta.url))
const weights=lib.loadWeightsFromBinary(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length))
Object.defineProperty(globalThis,'navigator',{value:{gpu:{
  wgslLanguageFeatures:new Set(['packed_4x8_integer_dot_product']),
  getPreferredCanvasFormat:()=> 'bgra8unorm'
}}})
globalThis.GPUBufferUsage={STORAGE:1,COPY_SRC:2,COPY_DST:4,UNIFORM:8}
globalThis.GPUTextureUsage={TEXTURE_BINDING:1,RENDER_ATTACHMENT:2,COPY_DST:4}

function count(width,height,install) {
  let total=0,allocated=0,uploads=0,dispatches=0
  const pass={setPipeline(){},setBindGroup(){},dispatchWorkgroups(){dispatches++},end(){}}
  const device={
    features:new Set(['shader-f16']),
    createBuffer({size,mappedAtCreation}) {
      allocated++
      total+=size
      if(mappedAtCreation)uploads+=size
      return {size,getMappedRange:()=>new ArrayBuffer(size),unmap(){}}
    },
    createShaderModule(){return {}},
    createComputePipeline(){return {getBindGroupLayout(){}}},
    createBindGroup(){return {}},
    createCommandEncoder(){return {beginComputePass:()=>pass,finish(){}}},
    queue:{submit(){}}
  }
  const gpu=new lib.WebGPUBackend(device,{width,height,getContext:()=>({configure(){}})},'f16')
  assert.ok(install(gpu))
  const input=gpu.tensor(height,width,4)
  const {wrapper,base}=lib.TIER_CONFIG.small
  new lib.TierModel(gpu,input,weights.base,weights.wrapper,wrapper,base).run()
  return {total,allocated,uploads,dispatches}
}

for(const [w,h] of [[384,224],[448,256],[512,288],[640,384]]) {
  const before=count(w,h,previous),after=count(w,h,current)
  assert.deepEqual(before,count(h,w,previous))
  assert.deepEqual(after,count(h,w,current))
  assert.equal(before.dispatches,after.dispatches)
  assert.ok(after.total<before.total)
  console.log(JSON.stringify({w,h,before,after,savedKiB:(before.total-after.total)/1024}))
}
