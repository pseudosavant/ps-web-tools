import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import * as lib from '../vendor/background-effects/longpipe/model.js'
import { installIntegerKernels } from '../longpipe-integer.js'
import { quantizeRows } from '../benchmarks/hd/int-network.js'
import { decoderWeights } from '../benchmarks/hd/wg-decoder.js'

const half = { skip: !globalThis.Float16Array }
const bytes = await readFile(new URL('../vendor/background-effects/longpipe/model_small.f16.bin', import.meta.url))
const weights = lib.loadWeightsFromBinary(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length))

// Build the real graph. Check uploads and dispatch geometry without opening
// a camera or creating a graphics device. Browser tests cover execution.
function prepare(t, width = 640, height = 384) {
  const calls = []
  const features = new Set(['packed_4x8_integer_dot_product'])
  for (const [name, value] of Object.entries({
    navigator: { gpu: { wgslLanguageFeatures: features, getPreferredCanvasFormat: () => 'bgra8unorm' } },
    GPUBufferUsage: { STORAGE: 1, COPY_SRC: 2, COPY_DST: 4, UNIFORM: 8 }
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
    setBindGroup() {},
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
      groups.push({ code:layout, buffers })
      return {}
    },
    createCommandEncoder: () => ({ beginComputePass: () => pass, finish: () => ({}) }),
    queue: { submit() {} }
  }
  const canvas = { width, height, getContext: () => ({ configure() {} }) }
  const gpu = new lib.WebGPUBackend(device, canvas, 'f16')
  return { gpu, groups, calls, features }
}

function build(gpu) {
  const { width, height } = gpu.canvas
  assert.ok(installIntegerKernels(gpu))
  const input = gpu.tensor(height, width, 4)
  const { wrapper, base } = lib.TIER_CONFIG.small
  const model = new lib.TierModel(gpu, input, weights.base, weights.wrapper, wrapper, base)
  model.run()
  assert.deepEqual([model.output.w, model.output.h], [width,height])
}

test('the integer graph runs all 26 packed layers at each supported size and orientation', half, t => {
  for (const shape of [[384,224],[448,256],[512,288],[640,384]]) {
    for (const [w,h] of [shape,shape.toReversed()]) {
      const { gpu, groups, calls } = prepare(t,w,h)
      build(gpu)
      assert.equal(calls.length,groups.length)
      assert.equal(groups.filter(g => g.code.includes('dot4I8Packed')).length,26)
    }
  }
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
  const rows = groups.filter(g => g.code.includes('dot4I8Packed')).map(g => g.buffers)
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
