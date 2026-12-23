import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import * as lib from '../vendor/background-effects/longpipe/model.js'
import { installIntegerKernels, inputChannels } from '../longpipe-xl.js'
import { unpackWeights } from '../longpipe-packed.js'

const half = { skip: !globalThis.Float16Array }
const bytes = await readFile(new URL('../vendor/background-effects/longpipe/model_xl.packed.bin', import.meta.url))
const weights = unpackWeights(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength))

// Build the packaged XL graph with real weights. No GPU or camera is used.
function prepare(t, width, height) {
  const features = new Set(['packed_4x8_integer_dot_product'])
  for (const [name, value] of Object.entries({
    navigator: { gpu: { wgslLanguageFeatures: features, getPreferredCanvasFormat: () => 'bgra8unorm' } },
    GPUBufferUsage: { STORAGE: 1, COPY_SRC: 2, COPY_DST: 4, UNIFORM: 8 },
    GPUTextureUsage: { TEXTURE_BINDING: 1, RENDER_ATTACHMENT: 2, COPY_DST: 4 }
  })) {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, name)
    t.after(() => {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete globalThis[name]
    })
    Object.defineProperty(globalThis, name, { value, configurable: true })
  }
  const calls = [], allocations = []
  const pass = {
    setPipeline() {},
    setBindGroup(_, group) { calls.push(group) },
    dispatchWorkgroups(...size) {
      assert.ok(size.every(d => Number.isInteger(d) && d > 0 && d <= 65535))
      calls.at(-1).size = size
    },
    end() {}
  }
  const device = {
    features: new Set(['shader-f16']),
    createBuffer({ size, mappedAtCreation }) {
      allocations.push(size)
      const data = mappedAtCreation && new ArrayBuffer(size)
      return { size, data, getMappedRange: () => data, unmap() {} }
    },
    createShaderModule({ code }) {
      assert.doesNotMatch(code, /NaN|undefined|Infinity/)
      return { code }
    },
    createComputePipeline: ({ compute }) => ({ getBindGroupLayout: () => compute.module.code }),
    createBindGroup({ layout, entries }) {
      const buffers = entries.map(e => e.resource.buffer)
      assert.equal(new Set(buffers).size, buffers.length)
      return { code: layout, buffers }
    },
    createCommandEncoder: () => ({ beginComputePass: () => pass, finish() {} }),
    queue: { submit() {} }
  }
  const canvas = { width, height, getContext: () => ({ configure() {} }) }
  const gpu = new lib.WebGPUBackend(device, canvas, 'f16')
  return { gpu, calls, features, allocations }
}

function build(gpu, pending) {
  const { width, height } = gpu.canvas
  assert.ok(installIntegerKernels(gpu, pending))
  const { wrapper, base } = lib.TIER_CONFIG.xl
  const model = new lib.TierModel(gpu, gpu.tensor(height, width, inputChannels), weights.base, weights.wrapper, wrapper, base)
  assert.deepEqual([model.output.w, model.output.h, model.output.buffer.size], [width, height, width * height * 2])
  return model
}

const bindings = /@binding\((\d+)\)\s*var<(?:storage,\s*)?(read_write|read|uniform)>/g

function checkScratch(calls, pixels) {
  const access = new Map()
  for (const { code, buffers } of calls) {
    for (const [, index, mode] of code.matchAll(bindings)) {
      const buffer = buffers[index]
      access.set(buffer, (access.get(buffer) || '') + (mode === 'read_write' ? 'W' : 'R'))
    }
  }
  const reused = [...access].filter(([, uses]) => uses.indexOf('W') !== uses.lastIndexOf('W'))
  assert.deepEqual(reused.map(([buffer]) => buffer.size / pixels).sort((a, b) => a - b),
    [1 / 16, 3 / 4, 9 / 4])
  for (const [buffer, uses] of reused) {
    assert.equal(uses, 'WR'.repeat(buffer.size === 9 / 4 * pixels ? 29 : buffer.size === 3 / 4 * pixels ? 52 : 24))
  }
}

function fingerprint(calls) {
  // Fingerprint logical dependencies, dispatch geometry and every uploaded byte.
  // Assign a new ID on each write so recycled buffers match the lab graph.
  const hash = createHash('sha256')
  const ids = new Map()
  let next = 0
  for (const { code, buffers, size } of calls) {
    hash.update(JSON.stringify(size))
    const declarations = [...code.matchAll(bindings)]
    assert.equal(declarations.length, buffers.length)
    for (const [, index, mode] of declarations) {
      const buffer = buffers[index]
      if (!ids.has(buffer) || mode === 'read_write') ids.set(buffer, next++)
      hash.update(JSON.stringify([index, mode, ids.get(buffer)]))
      if (buffer.data) hash.update(new Uint8Array(buffer.data))
    }
  }
  return hash.digest('hex')
}

// Digests from the independent beta 18 lab graph with the packaged XL weights.
// xlStem18+xlCat18+xlRGB18 with xlFlat18 at 1280 and xlShort18 at 1024.
// Keep the fixtures here so a shallow checkout can run the tests.
const traces = [
  [1280, 768, '5bf312c99d6d4ebbc4773dbf86319cd19f2ab3269df3d877aa9f4c8f102906b2'],
  [768, 1280, '1d127d959886797bc694b286eeffc32e0bd3f02052904602327e08eb81050b24'],
  [1024, 640, '242e17087ef241c7f497303d76dde95ad077fcbc05eb2ceb4b2d2999c06bcaf6'],
  [640, 1024, '09c342e67190fb1013d9a970d84df8739b7e19250628edec588b0b0741996dc3']
]

test('XL dispatches, dependencies and upload bytes match beta 18 in both orientations', half, async t => {
  for (const [w, h, expected] of traces) {
    const { gpu, calls, allocations } = prepare(t, w, h)
    const pending = [], completions = [], shaders = new Set()
    if (h > w) {
      // Resolve async compilation out of order. Every layer still needs
      // its own bindings, including the ones that reuse the same shader.
      gpu.device.createComputePipelineAsync = descriptor => {
        const { code } = descriptor.compute.module
        assert.ok(!shaders.has(code))
        shaders.add(code)
        return new Promise(resolve => completions.push(() => resolve(gpu.device.createComputePipeline(descriptor))))
      }
    }
    const model = build(gpu, pending)
    assert.equal(calls.length, 0)
    if (h > w) assert.ok(shaders.size > 0 && shaders.size < pending.length)
    for (const finish of completions.reverse()) finish()
    await Promise.all(pending)
    model.run()
    assert.equal(calls.length, 112)
    assert.equal(calls.filter(c => c.code.includes('dot4I8Packed')).length, 78)
    // The final pass writes four pixels per thread instead of two.
    const last = calls.at(-1)
    assert.deepEqual(last.size.slice(0, 2), [w / 64, h / 8])
    assert.match(last.code, /dst:array<f16>/)
    const size = [...last.size]
    size[0] *= 2
    // The planar stem and spatial pass cover the same positions in two
    // dimensions. Reconstruct the old dispatches and shape uniform with
    // the independent reference operator, keeping all actual weight bytes.
    const reference = prepare(t, w, h)
    const src = { w: w / 4, h: h / 4, c: 4, buffer: calls[2].buffers[0] }
    reference.gpu.ops.Conv2d(src, weights.base.encoder.stem,
      { outChannels: 32, kernel: 3, stride: 2, padding: 'same', activation: 'relu6' }).run()
    const original = reference.calls[0]
    const [input, matrix, bias, output] = calls[2].buffers
    assert.deepEqual(matrix.data, original.buffers[1].data)
    assert.deepEqual(bias.data, original.buffers[2].data)
    assert.deepEqual(calls[2].size, [Math.ceil(w / 128), Math.ceil(h / 64), 2])
    assert.deepEqual(calls[3].size, [Math.ceil(w / 128), Math.ceil(h / 64), 8])
    const trace = [...calls.slice(0, -1), { ...last, size }]
    // The 1024 grid groups the same half-resolution outputs into wider
    // rows. Verify coverage before comparing with the original dispatch.
    const [sx, sy] = Math.max(w, h) === 1024 ? [64, 2] : [16, 8]
    assert.ok(calls[0].code.includes('@workgroup_size(' + sx + ',' + sy + ')'))
    assert.deepEqual(calls[0].size, [w / (2 * sx), h / (2 * sy), 1])
    trace[0] = { ...calls[0], size: [w / 32, h / 16, 1] }
    // The intermediate grid is half the input width and height. The
    // new 64 by 4 tile replaces the old 16 by 16 tile in both orientations.
    // Validate the actual dispatch and outputs per thread, then restore just
    // the launch geometry for the independent dependency fingerprint.
    const mid = calls.filter(c => c.code.includes('tile:array<vec2h,') && c.code.includes('dst:array<vec2h>'))
    assert.equal(mid.length, 1)
    const columns = Math.max(w, h) === 1024 ? 16 : 64
    assert.ok(mid[0].code.includes('@workgroup_size(' + columns + ',4)'))
    assert.ok(mid[0].code.includes('lane.x*' + (64 / columns) + 'u,lane.y'))
    assert.deepEqual(mid[0].size, [w / 128, h / 8, 1])
    trace[calls.indexOf(mid[0])] = { ...mid[0], size: [w / 32, h / 32, 1] }
    trace[2] = { ...original, buffers: [input, matrix, bias, original.buffers[3], output] }
    trace[3] = { ...calls[3], size: [w * h / 512, 1, 1] }
    assert.equal(fingerprint(trace), expected)
    checkScratch(calls, w * h)
    assert.equal(allocations.length, 208)
    assert.equal(allocations.reduce((a, b) => a + b), Math.max(w, h) === 1280 ? 23703776 : 18332768)
  }
})

test('XL rejects failed compilation before dispatch', half, async t => {
  const { gpu, calls } = prepare(t, 1024, 640)
  gpu.device.createComputePipelineAsync = async () => { throw Error('Driver rejected shader') }
  const pending = []
  build(gpu, pending)
  await assert.rejects(Promise.all(pending), /Driver rejected shader/)
  assert.equal(calls.length, 0)
})

test('invalid XL input and reconstruction layouts fail before allocation', half, t => {
  const { gpu, allocations } = prepare(t, 1280, 768)
  assert.ok(installIntegerKernels(gpu))
  const original = allocations.length
  const cfg = { kernel: 3, stride: 2, padding: 1, activation: 'relu', outChannels: 4 }
  const rgb = { w: 1280, h: 768, c: 4 }
  const low = { ...rgb, deferred: true, buffer: { size: rgb.w * rgb.h } }
  const invalid = { weights: new Uint16Array(72), bias: new Uint16Array(1) }
  assert.throws(() => gpu.ops.Conv2d(rgb, invalid, cfg), /Unexpected XL/)
  assert.throws(() => gpu.ops.CatConv6to2(low, rgb, invalid), /Unexpected XL/)
  assert.throws(() => gpu.ops.UpFinal({ ...low, deferred: false }, rgb, invalid), /Unexpected XL/)
  assert.equal(allocations.length, original)
})

test('unsupported XL grids and devices leave the original graph untouched', t => {
  for (const [w, h] of [[640, 384], [1024, 768], [1280, 640], [768, 1279], [1080, 1920]]) {
    const { gpu } = prepare(t, w, h)
    const before = { ...gpu.ops }
    assert.equal(installIntegerKernels(gpu), false)
    assert.deepEqual(gpu.ops, before)
  }
  const { gpu, features } = prepare(t, 1280, 768)
  const before = { ...gpu.ops }
  gpu.device.features.clear()
  assert.equal(installIntegerKernels(gpu), false)
  gpu.device.features.add('shader-f16')
  features.clear()
  assert.equal(installIntegerKernels(gpu), false)
  assert.deepEqual(gpu.ops, before)
})
