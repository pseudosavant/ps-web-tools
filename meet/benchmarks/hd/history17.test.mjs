import {test} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import * as lib from '../../vendor/background-effects/longpipe/model.js'
import {createNetwork} from '../../longpipe-network.js'
import {unpackWeights} from '../../longpipe-packed.js'
import {fuseHead} from './fused.js'
import {efficientModel} from './specialize.js'
import {instrumentGPU} from './wg-lab.mjs'
import {head17,history17,normalized17} from './history17.mjs'
import {error17} from './history17-light.mjs'
import {beta17} from './source18.mjs'

// Construct real tier graphs without calling a GPU or allocating frame buffers.
function backend() {
  let dst
  const noop=()=>{}
  const make=()=>({})
  const gl={
    createFramebuffer:make,createTexture:make,createShader:make,createProgram:make,createSampler:make,
    getExtension:()=>null, getShaderParameter:()=>true, getProgramParameter:()=>true,
    bindTexture(target,value){dst=value},
    texImage2D(target,level,format,w,h,border,channels,type) {
      Object.assign(dst,{format,w,h,channels,type})
    },
    RGBA16F:'rgba16f',RGBA8:'rgba8',RGB10_A2:'rgb10a2',R16F:'r16f',RG16F:'rg16f',
    texParameteri:noop,shaderSource:noop,compileShader:noop,attachShader:noop,
    linkProgram:noop,deleteProgram:noop,samplerParameteri:noop,bindFramebuffer:noop,
    framebufferTexture2D:noop,checkFramebufferStatus:()=>true,FRAMEBUFFER_COMPLETE:true,
    useProgram:noop,uniform2f:noop,uniform4fv:noop
  }
  return new lib.WebGLBackend(gl,{},'f16')
}

test('the 8 and 10 bit allocations leave the model texture format unchanged',()=>{
  const gpu=backend()
  const formats=[normalized17(gpu,384,640,true),normalized17(gpu,384,640,false),gpu.tensor(384,640,4)]
  assert.deepEqual(formats.map(t=>t.texture.format),['rgb10a2','rgba8','rgba16f'])
  for(const {texture} of formats) assert.deepEqual([texture.w,texture.h],[640,384])
})

test('live and replay heads allocate only consumed components on both tiers',{skip:!globalThis.Float16Array},async()=>{
  for (const xl of [false,true]) {
    const file=xl?'model_xl.packed.bin':'model_small.f16.bin'
    const bytes=await readFile(new URL('../../vendor/background-effects/longpipe/'+file,import.meta.url))
    const data=bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length)
    const weights=xl?unpackWeights(data):lib.loadWeightsFromBinary(data)
    const config=xl?lib.TIER_CONFIG.xl:lib.TIER_CONFIG.small
    for(const live of [false,true]) {
      const gpu=backend()
      const input=gpu.tensor(...(xl?[768,1280]:[640,384]),4)
      const pass=()=>({uniform:()=>null})
      const network=live ? createNetwork(gpu,input,weights,config,lib,pass,()=>null,{}) :
        efficientModel(lib,gpu,input,weights,config,{specialize:true})
      if (!live) fuseHead(network,gpu,input,weights.wrapper,pass,xl)
      head17(gpu.gl,network)
      const slots=[...new Set(network.steps.map(op=>op.output?.texture))]
      assert.equal(slots.filter(t=>t?.format==='rg16f').length,xl?2:1)
      assert.equal(network.output.texture.format,'r16f')
      assert.equal(input.texture.format,'rgba16f')
      assert.equal(slots.filter(t=>t?.format==='r16f').length,1)
    }
  }
})

test('history trials reach the intended targets in both measurement paths',async()=>{
  for(const file of ['../../longpipe-history.js','motion-next.js','temporal.js','renderer.js','../../longpipe-webgl.js']) {
    const source=await readFile(new URL(file,import.meta.url),'utf8')
    for(const mode of ['mask16','h8','hi8','hib8']) {
      const body=history17(source,mode,file)
      if(file.endsWith('renderer.js') || file.endsWith('webgl.js')) {
        assert.ok(body.includes('head17(gl,network)'))
        assert.equal(body.includes('normalized17(gpu,height,width,true)'),mode.startsWith('hi'))
        assert.equal(body.includes('gl.SRGB8_ALPHA8'),mode==='hib8')
      } else {
        assert.equal(body.split('normalized17(gpu,h,w,false)').length,mode==='mask16'?1:3)
      }
    }
    assert.throws(()=>history17(source,'h3',file))
  }
})

test('WebGPU history and blur attachments agree with pipeline formats',()=>{
  const file='../../longpipe-webgpu.js'
  // The storage trial uses the fixed quarter-size blur in the legacy renderer.
  const original=beta17('longpipe-webgpu.js')
  for (const mode of ['wg8','wgb8']) {
    const source=history17(original,mode,file)
    assert.equal(history17(instrumentGPU(original,'video'),mode,file),instrumentGPU(source,'video'))
    assert.ok(source.includes("pipeline(shaders.matte, 'rgba8unorm')"))
    assert.ok(source.includes("texture(width, height, 'rgba8unorm')"))
    assert.equal((source.match(/'rgba8unorm-srgb'/g)||[]).length,mode==='wgb8'?4:0)
    assert.ok(source.includes('const input = gpu.tensor(height, width, 4)'))
    assert.ok(source.includes("texture(w, h, 'rgba8unorm')"))
  }
})

test('quantizing coverage with color reduces uniform error but can distort transitions',()=>{
  const uncompensated=error17('srgb')
  const adjusted=error17('compensated')
  assert.equal(uncompensated.worst,58)
  assert.ok(adjusted.mean<uncompensated.mean/5)
  assert.equal(adjusted.worst,2)
  // Uniform inputs miss rare but severe errors when almost opaque
  // neighboring features have different colors.
  assert.ok(error17('compensated',true).worst>30)
})
