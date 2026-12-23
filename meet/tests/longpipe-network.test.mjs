import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import * as lib from '../vendor/background-effects/longpipe/model.js'
import { createNetwork } from '../longpipe-network.js'
import { unpackWeights } from '../longpipe-packed.js'
import { smallNetwork18 } from '../benchmarks/hd/gl18-small.mjs'

const file=await readFile(new URL('../longpipe-network.js',import.meta.url),'utf8')
const lab=await import('data:text/javascript;base64,'+Buffer.from(smallNetwork18(file)).toString('base64'))

async function read(file) {
  const data = await readFile(new URL('../vendor/background-effects/longpipe/' + file, import.meta.url))
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.length)
}
const small = lib.loadWeightsFromBinary(await read('model_small.f16.bin'))
const xl = unpackWeights(await read('model_xl.packed.bin'))

// Run the actual graph builders without a display. Record allocations,
// dispatches and deferred program swaps. Browser checks cover the pixels.
function build({ optimized = true, width = 640, height = 384, parallel = false,
  reject = false, rejectFirstLink = false, extra = false, learned = false, rejectFeatures = false,
  compact = false, rejectTarget = false, rejectAllocation = false } = {}) {
  const stats = { programs: 0, dispatches: 0, swaps: 0, kernels: [], shaders: [], links: 0, checks: [], removed: 0 }
  stats.recycled = 0
  stats.formats = []
  const gl = new Proxy({
    ...(compact ? { R16F: 0x822d, RG16F: 0x822f } : {}),
    getExtension: name => name === 'EXT_color_buffer_float' ? compact : parallel ? { COMPLETION_STATUS_KHR: 9 } : null,
    NO_ERROR: 0,
    getError() {
      const code = stats.failure
      stats.failure = 0
      return code || 0
    },
    texImage2D(_, level, format) {
      if (typeof format !== 'number') return
      stats.formats.push(format)
      if (rejectAllocation) {
        stats.failure = gl.INVALID_ENUM
        throw Error('Unsupported format')
      }
    },
    bindTexture(_, texture) { assert.ok(!texture?.deleted) },
    framebufferTexture2D(_, slot, type, texture) { assert.ok(!texture?.deleted) },
    deleteTexture(texture) {
      assert.ok(!texture.deleted)
      texture.deleted = true
      stats.recycled++
    },
    createShader: type => ({ type }),
    getShaderParameter: (shader, key) => key === 'SHADER_TYPE' ? shader.type : true,
    shaderSource: (_, source) => stats.shaders.push(source),
    createTexture: () => ({}),
    createProgram() { stats.programs++; return { attached: [] } },
    attachShader: (p, s) => p.attached.push(s),
    getAttachedShaders: p => p.attached,
    linkProgram: () => stats.links++,
    deleteProgram: () => stats.removed++,
    getProgramParameter(program, key) {
      if (program.feature) return !rejectFeatures
      if (key === 9) return !!stats.ready
      stats.checks.push(stats.links)
      return !stats.fail && !(rejectFirstLink && stats.checks.length === 1)
    },
    deleteFramebuffer: () => stats.swaps++,
    drawArrays: () => stats.dispatches++,
    uniform4fv: (_, values) => stats.kernels.push(values),
  }, {
    get(obj, key) { return obj[key] ?? (key.toUpperCase() === key ? key : () => {}) }
  })
  const gpu = new lib.WebGLBackend(gl, {}, 'f16')
  const input = gpu.tensor(height, width, 4)
  const pass = (context, code) => {
    if (reject) throw Error('Unsupported shader')
    if (code.includes('filters[144]')) {
      stats.immediate = context === gl
      if (!context.getProgramParameter({feature:true}, gl.LINK_STATUS)) throw Error('Unsupported shader')
    }
    stats.programs++
    return { uniform() {}, draw: () => stats.dispatches++ }
  }
  const config = extra ? lib.TIER_CONFIG.xl : lib.TIER_CONFIG.small
  const weights = extra ? xl : small
  const create = learned ? lab.createNetwork : createNetwork
  const target = () => {
    if (rejectTarget && !stats.rejected) {
      stats.rejected = true
      stats.failure = gl.INVALID_OPERATION
      throw Error('Unsupported target')
    }
    return {}
  }
  const graph = optimized ? create(gpu, input, weights, config, lib, pass, target, {}, learned) :
    new lib.TierModel(gpu, input, weights.base, weights.wrapper, config.wrapper, config.base)
  assert.equal(gpu.gl,gl)
  assert.deepEqual([graph.output.w, graph.output.h], [width, height])
  graph.run()
  return { graph, stats }
}

test('WebGL recycles only hidden HD and XL textures and retains full fallback on rejected targets', () => {
  for (const [width, height, extra] of [[448,256,false],[640,384,false],[640,1024,true],[1280,768,true]]) {
    const options = { width, height, extra }
    const control = build(options)
    const { graph, stats } = build({ ...options, compact: true })
    assert.equal(stats.dispatches, control.stats.dispatches)
    assert.equal(stats.programs, control.stats.programs)
    assert.equal(stats.recycled > 0, width >= 640)
    assert.deepEqual(stats.formats, width < 640 ? [] : extra ? [0x822f, 0x822d] : [0x822d])
    graph.run()
    assert.equal(stats.dispatches, 2 * control.stats.dispatches)
  }
  const { stats } = build({ compact: true, rejectTarget: true })
  assert.ok(stats.rejected)
  assert.equal(stats.dispatches, build().stats.dispatches)
  assert.equal(stats.failure, 0)
  const fallback = build({ compact: true, extra: true, rejectAllocation: true }).stats
  assert.deepEqual(fallback.formats, [0x822f, 0x822d])
  assert.equal(fallback.failure, 0)
  assert.equal(fallback.dispatches, build({ extra: true }).stats.dispatches)
})

test('fusion preserves mask dimensions and removes unused shader programs and draws', () => {
  for (const [width,height,extra] of [[448,256,false],[384,640,false],[1024,640,true],[640,1024,true]]) {
    const stock = build({ optimized:false, width, height, extra }).stats
    const fused = build({ width, height, extra }).stats
    assert.equal(stock.dispatches - fused.dispatches, extra ? 4 : 3)
    assert.equal(stock.programs - fused.programs, extra ? 4 : 3)
    assert.deepEqual(fused.kernels.map(v => v.length), extra ? [72,108] : [72])
    assert.ok(fused.kernels[0].every(Number.isFinite))
    assert.ok(fused.kernels[0].some(x => x < 0))
  }
})

test('the lab-only desktop 448 feature kernel preserves dispatches and retains the generic fallback', () => {
  for (const [width,height] of [[448,256],[256,448]]) {
    for (const parallel of [false,true]) {
      const options = { width, height, parallel }
      const base = build(options).stats
      const bank = build({ ...options, learned:true }).stats
      const fallback = build({ ...options, learned:true, rejectFeatures:true }).stats
      assert.equal(bank.immediate,true)
      assert.equal(fallback.immediate,true)
      assert.deepEqual(bank.kernels.map(k => k.length),[72,576])
      assert.ok(bank.kernels[1].every(Number.isFinite))
      assert.deepEqual(fallback.kernels,base.kernels)
      assert.equal(bank.dispatches,base.dispatches)
      assert.equal(fallback.dispatches,base.dispatches)
    }
  }
  for (const [width,height] of [[384,224],[512,288],[640,384]]) {
    assert.deepEqual(build({ width,height,learned:true }).stats.kernels.map(k=>k.length),[72])
  }
})

test('a rejected fused kernel retains the original graph and never skips the decoder', () => {
  const stock = build({ optimized:false }).stats
  const fallback = build({ reject:true }).stats
  assert.equal(stock.dispatches, fallback.dispatches)
  assert.equal(stock.programs, fallback.programs)
})

test('parallel compilation checks every linked program after queueing the whole graph', () => {
  for (const width of [448,640,1024]) {
    const shape = { width, height: width === 448 ? 256 : width === 640 ? 384 : 640, extra: width === 1024 }
    const serial = build(shape).stats
    const { stats } = build({ ...shape, parallel:true })
    assert.equal(serial.checks[0],1)
    assert.equal(stats.links,serial.links)
    assert.equal(stats.checks.length,stats.links)
    assert.ok(stats.checks.every(count => count === stats.links))
    assert.equal(stats.dispatches,serial.dispatches)
  }
})

test('a failed batch releases its programs and rebuilds with the original checks before drawing', () => {
  const serial = build({ optimized:false }).stats
  const { graph, stats } = build({ parallel:true, rejectFirstLink:true })
  assert.equal(graph.optimize,undefined)
  assert.ok(stats.removed > 0)
  assert.equal(stats.removed,stats.checks[0])
  assert.equal(stats.links,stats.removed + serial.links)
  assert.equal(stats.checks.length,1 + serial.checks.length)
  assert.equal(stats.dispatches,serial.dispatches)
})

test('specialized programs replace only completed, successfully linked shaders', () => {
  assert.equal(build({ parallel:true, width:448, height:256 }).graph.optimize, undefined)
  assert.equal(build().graph.optimize, undefined)
  const { graph, stats } = build({ parallel:true })
  const count = stats.programs
  graph.optimize()
  assert.equal(stats.programs, count + 1)
  assert.match(stats.shaders.at(-1), /const int u_/)
  graph.optimize()
  assert.equal(stats.programs, count + 1)
  stats.ready = stats.fail = true
  graph.optimize()
  assert.equal(stats.swaps, 0)
  stats.fail = false
  graph.optimize()
  assert.equal(stats.swaps, 1)
  graph.run()
})
