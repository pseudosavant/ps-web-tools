import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import * as lib from '../vendor/background-effects/longpipe/model.js'
import { installIntegerKernels } from '../longpipe-integer.js'
import { createGpuEffect } from '../longpipe-webgpu.js'
import { quantizeRows } from '../benchmarks/hd/int-network.js'
import { decoderWeights } from '../benchmarks/hd/wg-decoder.js'

const half = { skip: !globalThis.Float16Array }
const bytes = await readFile(new URL('../vendor/background-effects/longpipe/model_small.f16.bin', import.meta.url))
const weights = lib.loadWeightsFromBinary(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length))

// Build the real graph. Check uploads and dispatch geometry without opening
// a camera or creating a graphics device. Browser tests cover execution.
function prepare(t, width = 640, height = 384) {
  const calls = [], dispatched = []
  const features = new Set(['packed_4x8_integer_dot_product'])
  for (const [name, value] of Object.entries({
    navigator: { gpu: { wgslLanguageFeatures: features, getPreferredCanvasFormat: () => 'bgra8unorm' } },
    GPUBufferUsage: { STORAGE: 1, COPY_SRC: 2, COPY_DST: 4, UNIFORM: 8 },
    GPUTextureUsage: { TEXTURE_BINDING: 1, RENDER_ATTACHMENT: 2, COPY_DST: 4 },
    OffscreenCanvas: class {
      constructor(w,h) { this.width = w; this.height = h }
      getContext() { return { configure() {} } }
    }
  })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name)
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete globalThis[name]
    })
    Object.defineProperty(globalThis, name, { value, configurable: true })
  }
  const pass = {
    setPipeline() {},
    setBindGroup(_, group) { dispatched.push(group) },
    dispatchWorkgroups(...dimensions) {
      assert.ok(dimensions.every(d => Number.isInteger(d) && d > 0 && d <= 65535))
      calls.push(dimensions)
    },
    end() {}
  }
  const groups = []
  const device = {
    features: new Set(['shader-f16']),
    createBuffer: ({ size, mappedAtCreation }) => {
      const data = mappedAtCreation && new ArrayBuffer(size)
      return { size, data, getMappedRange: () => data, unmap() {} }
    },
    createShaderModule: ({code}) => {
      assert.doesNotMatch(code, /NaN|undefined|Infinity/)
      return { code }
    },
    createComputePipeline: ({compute}) => ({getBindGroupLayout: () => compute.module.code}),
    createBindGroup: ({layout,entries}) => {
      const buffers = entries.map(e => e.resource.buffer)
      assert.equal((layout.match(/@binding\(/g) ?? []).length, buffers.length)
      const group = { code:layout, buffers }
      groups.push(group)
      return group
    },
    createCommandEncoder: () => ({ beginComputePass: () => pass, finish: () => ({}) }),
    queue: { submit() {} }
  }
  const canvas = { width, height, getContext: () => ({ configure() {} }) }
  const gpu = new lib.WebGPUBackend(device, canvas, 'f16')
  return { gpu, groups, calls, features, dispatched }
}

function setupModel(gpu, pending) {
  const { width, height } = gpu.canvas
  assert.ok(installIntegerKernels(gpu, pending))
  const input = gpu.tensor(height, width, 4)
  const { wrapper, base } = lib.TIER_CONFIG.small
  const model = new lib.TierModel(gpu, input, weights.base, weights.wrapper, wrapper, base)
  assert.deepEqual([model.output.w, model.output.h], [width,height])
  return model
}

function build(gpu) {
  setupModel(gpu).run()
}

test('the integer graph runs all 37 packed layers at each supported size and orientation', half, t => {
  for (const shape of [[384,224],[448,256],[512,288],[640,384]]) {
    for (const [w,h] of [shape,shape.toReversed()]) {
      const { gpu, groups, calls } = prepare(t,w,h)
      build(gpu)
      assert.equal(calls.length,groups.length)
      assert.equal(groups.filter(g => g.code.includes('dot4I8Packed')).length,37)
      assert.match(groups.at(-1).code, /dst:array<f16>/)
      assert.equal(groups.at(-1).buffers.at(-1).size, w*h*2)
    }
  }
})

test('scratch allocations are independent and always overwritten before another use', half, t => {
  for (const [w,h] of [[384,224],[448,256],[512,288],[640,384]]) {
    const {gpu,dispatched} = prepare(t,w,h)
    build(gpu)
    const access = new Map()
    for (const {code,buffers} of dispatched) {
      // A scratch buffer cannot alias another binding within one dispatch.
      assert.equal(buffers.length,new Set(buffers).size)
      const declarations = [...code.matchAll(/@binding\((\d+)\)\s*var<storage,\s*(read_write|read)>/g)]
      for (const [,index,mode] of declarations) {
        const buffer = buffers[index]
        access.set(buffer,(access.get(buffer) || '') + (mode === 'read' ? 'R' : 'W'))
      }
    }
    const scratch = [...access.entries()].filter(([,uses])=>uses.indexOf('W') !== uses.lastIndexOf('W'))
    assert.deepEqual(scratch.map(([buffer])=>buffer.size).sort((a,b)=>a-b),
      [.25,2.25,6].map(bytes=>bytes*w*h))
    for (const [buffer,uses] of scratch) {
      assert.equal(uses,'WR'.repeat(buffer.size === 6*w*h ? 14 : buffer.size === 2.25*w*h ? 25 : 11))
    }
  }
})

test('one async compilation per unique kernel retains per-layer bindings and dispatch order', half, async t => {
  const sync = prepare(t,448,256)
  build(sync.gpu)
  const { gpu, groups, calls, dispatched } = prepare(t,448,256)
  const device = gpu.device
  const shaders = new Set(), completions = [], pending = []
  device.createComputePipelineAsync = descriptor => {
    const { code } = descriptor.compute.module
    assert.ok(!shaders.has(code))
    shaders.add(code)
    return new Promise(resolve => completions.push(() => resolve(device.createComputePipeline(descriptor))))
  }
  const model = setupModel(gpu, pending)
  assert.ok(shaders.size > 0 && shaders.size < pending.length)
  assert.equal(calls.length,0)
  t.diagnostic(`Compiled ${shaders.size} unique kernels for ${pending.length} operations`)
  for (const finish of completions.reverse()) finish()
  await Promise.all(pending)
  model.run()
  assert.equal(groups.length,sync.groups.length)
  assert.deepEqual(calls,sync.calls)
  // Repeated layers now share temporary buffers. Compare the exact pattern
  // of reuse in dispatch order, including branches with residuals.
  const bindings = pipeline => {
    const ids = new Map()
    return pipeline.map(({code,buffers}) => [code, buffers.map(buffer => {
      if (!ids.has(buffer)) ids.set(buffer, ids.size)
      return [ids.get(buffer),buffer.size]
    })])
  }
  assert.equal(new Set(dispatched).size,groups.length)
  assert.deepEqual(bindings(dispatched), bindings(sync.dispatched))
  assert.ok(shaders.size < groups.length)
})

test('failure to compile a queued kernel rejects readiness before any dispatch', half, async t => {
  const { gpu, calls } = prepare(t,448,256)
  gpu.device.createComputePipelineAsync = async () => { throw new Error('Test driver failure') }
  const pending = []
  setupModel(gpu, pending)
  await assert.rejects(Promise.all(pending), /Test driver failure/)
  assert.equal(calls.length,0)
})

test('a rejected asynchronous compositor rebuilds synchronously on a fresh device', half, async t => {
  const { gpu, calls } = prepare(t,448,256)
  const devices = []
  navigator.gpu.requestAdapter = async () => ({
    features: gpu.device.features,
    async requestDevice() {
      const device = {
        ...gpu.device,
        lost: new Promise(() => {}),
        addEventListener() {},
        pushErrorScope() {},
        async popErrorScope() {},
        createSampler: () => ({}),
        createTexture: () => ({ createView: () => ({}) }),
        createBindGroup: () => ({}),
        createRenderPipeline: () => ({ getBindGroupLayout: () => ({}) }),
        async createComputePipelineAsync(desc) { return this.createComputePipeline(desc) },
        async createRenderPipelineAsync() { throw new Error('Async driver failure') },
        destroy() { this.closed = true }
      }
      devices.push(device)
      return device
    }
  })
  const effect = await createGpuEffect({
    width:448, height:256, mode:'blur', learned:true, config:lib.TIER_CONFIG.small, lib, weights
  })
  assert.equal(devices.length,2)
  assert.ok(devices[0].closed && !devices[1].closed)
  assert.equal(effect.integer,false)
  assert.equal(calls.length,0)
  effect.close()
  assert.ok(devices[1].closed)
})

test('unsupported devices and sizes retain their original operators', t => {
  for (const shape of [[447,256],[448,255],[512,512],[1024,640],[1280,768]]) {
    const { gpu } = prepare(t,...shape)
    const before = { ...gpu.ops }
    assert.equal(installIntegerKernels(gpu),false)
    assert.deepEqual(gpu.ops,before)
  }
  const { gpu, features } = prepare(t)
  const before = { ...gpu.ops }
  gpu.device.features.clear()
  assert.equal(installIntegerKernels(gpu),false)
  gpu.device.features.add('shader-f16')
  features.clear()
  assert.equal(installIntegerKernels(gpu),false)
  assert.deepEqual(gpu.ops,before)
})

test('unexpected layouts and invalid half values fail before GPU uploads', half, t => {
  const { gpu, groups } = prepare(t)
  assert.equal(installIntegerKernels(gpu),true)
  const x = gpu.tensor(24,40,40)
  const cfg = { kernel:1, stride:1, padding:0, activation:'relu6', outChannels:240 }
  const layer = weights.base.encoder.s2[1].expand
  const invalid = extra => () => gpu.ops.Conv2d(x,{...layer,...extra},cfg)
  assert.throws(invalid({ weights:layer.weights.subarray(1) }),/Unexpected Small/)
  const nan = layer.weights.slice()
  nan[0] = 0x7e00
  assert.throws(invalid({ weights:nan }),/Unexpected Small/)
  const infinity = layer.bias.slice()
  infinity[1] = 0x7c00
  assert.throws(invalid({ bias:infinity }),/Unexpected Small/)
  const odd = gpu.tensor(24,39,64)
  assert.throws(() => gpu.ops.Conv2d(odd, weights.base.decoder.blocks[0].conv2,
    { kernel:3, stride:1, padding:1, activation:'relu6', outChannels:64 }), /Unexpected Small/)
  assert.equal(groups.length,0)
})

test('encoder and spatial coefficients match the measured graph byte for byte', half, t => {
  const { gpu, groups } = prepare(t)
  build(gpu)
  const rows = groups.filter(g => g.code.includes('dot4I8Packed') &&
    g.code.includes('weights:array<vec4u>') && !g.code.includes('fn loadPixel')).map(g => g.buffers)
  const { encoder, bottleneck, decoder } = weights.base
  const layers = [encoder.s0.pw, ...[encoder.s1,encoder.s2,encoder.s3,encoder.s4]
    .flatMap(stage => stage.flatMap(block => [block.expand,block.proj])), bottleneck]
  for (const [index, layer] of layers.entries()) {
    const { packed, bias, scales } = quantizeRows(layer, index % 2 === 0 ? 6 : 0)
    const [,w,p] = rows.shift()
    assert.deepEqual(new Int8Array(w.data),packed)
    assert.deepEqual(new Float32Array(p.data),Float32Array.from([...bias,...scales]))
  }
  for (const [index, block] of decoder.blocks.entries()) {
    const channels = index === 0 ? 16 : 8
    for (const [layer,a,b] of [[block.conv1, channels*2, index === 0 ? 10 : 6], [block.conv2,channels,0]]) {
      const { words, params } = decoderWeights(layer,a,b,b === 6 ? 42 : 36)
      const [,w,p] = rows.shift()
      assert.deepEqual(new Int8Array(w.data),words)
      assert.deepEqual(new Float32Array(p.data),params.slice(0,p.data.byteLength/4))
    }
  }
  assert.equal(rows.length,0)
})

test('the packed stages reuse expansion storage and retain padding in both decoder blocks', half, t => {
  const {gpu, groups} = prepare(t,448,256)
  build(gpu)
  const depth = groups.filter(g => g.code.includes('fn loadPixel'))
  assert.equal(depth.length,10)
  assert.equal(new Set(depth.map(g => g.buffers[0])).size,1)
  assert.equal(depth[0].buffers[0].size,448 * 256 * 6)
  const head = groups.find(g => g.code.includes('weights:array<vec2u>'))
  assert.equal(head.buffers[0],depth[0].buffers[0])
  assert.ok(head.buffers[0].size >= 112 * 64 * 32 * 2)
  assert.equal(head.buffers[1].size,576)
  const blocks = groups.filter(g => g.code.includes('let channel = V('))
  assert.equal(blocks.length,4)
  for (const i of [0,2]) {
    const padded = blocks[i].buffers[3]
    assert.equal(blocks[i+1].buffers[0],padded)
    assert.ok(new Uint8Array(padded.data).every(b => b === 128))
  }
})

test('quantized depthwise and feature rows keep the signed offsets for zero padding', half, t => {
  const {gpu, groups} = prepare(t,448,256)
  build(gpu)
  const layers = [1,2,3,4].flatMap(i => weights.base.encoder['s'+i].map(block => block.dw))
  layers.push(weights.wrapper.expandFeat)
  const channels = groups.filter(g => g.code.includes('fn loadPixel') || g.code.includes('weights:array<vec2u>'))
  assert.equal(channels.length,layers.length)
  for (const [i,layer] of layers.entries()) {
    const params = new Float32Array(channels[i].buffers[2].data)
    const packed = new Int8Array(channels[i].buffers[1].data)
    const bias = new Float16Array(layer.bias.buffer,layer.bias.byteOffset,layer.bias.length)
    const count = layer.weights.length / bias.length
    for (let c=0;c<bias.length;c++) {
      let sum=0
      for (let j=0;j<Math.ceil(count/4)*4;j++) {
        const q=packed[(Math.floor(j/4)*bias.length+c)*4+j%4]
        if (j>=count) assert.equal(q,0)
        sum+=q
      }
      assert.equal(params[c],Math.fround(bias[c]+128*sum*params[c+bias.length]))
    }
  }
})

test('deferred interpolation alternates the shared buffers and emits one opacity per pixel', half, t => {
  const { gpu, groups, calls } = prepare(t, 448, 256)
  build(gpu)
  assert.equal(calls.length, 55)
  const packs = groups.filter(g => g.code.includes('var<storage,read> lo:array<V>'))
  assert.equal(packs.length, 2)
  assert.equal(packs[0].buffers[0].size, 14 * 8 * 128 * 2)
  assert.equal(packs[0].buffers[1], packs[1].buffers[1])
  assert.ok(packs[1].buffers[0].size >= 28 * 16 * 64 * 2)
  const [features, mask] = groups.slice(-2)
  assert.equal(features.buffers[0], packs[0].buffers[1])
  assert.equal(features.buffers[3], packs[1].buffers[0])
  assert.ok(features.buffers[3].size >= 224 * 128 * 2 * 2)
  assert.equal(features.buffers[3], mask.buffers[0])
  assert.equal(mask.buffers[4].size, 448 * 256 * 2)
  for (const { code } of [features, mask]) {
    assert.ok(code.includes('workgroupBarrier()'))
    assert.ok(code.indexOf('workgroupBarrier()') < code.indexOf('return;'))
  }
})
