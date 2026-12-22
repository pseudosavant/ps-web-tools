import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import * as lib from '../vendor/background-effects/longpipe/model.js'
import { createNetwork } from '../longpipe-network.js'
import { unpackWeights } from '../longpipe-packed.js'

async function read(file) {
  const data = await readFile(new URL('../vendor/background-effects/longpipe/' + file, import.meta.url))
  return data.buffer.slice(data.byteOffset, data.byteOffset + data.length)
}
const small = lib.loadWeightsFromBinary(await read('model_small.f16.bin'))
const xl = unpackWeights(await read('model_xl.packed.bin'))

// Run the actual graph builders without a display. Record allocations,
// dispatches and deferred program swaps. Browser checks cover the pixels.
function build({ optimized = true, width = 640, height = 384, parallel = false, reject = false, extra = false } = {}) {
  const stats = { programs: 0, dispatches: 0, swaps: 0, kernels: [], shaders: [] }
  const gl = new Proxy({
    getExtension: () => parallel ? { COMPLETION_STATUS_KHR: 9 } : null,
    createShader: type => ({ type }),
    getShaderParameter: (shader, key) => key === 'SHADER_TYPE' ? shader.type : true,
    shaderSource: (_, source) => stats.shaders.push(source),
    createTexture: () => ({}),
    createProgram() { stats.programs++; return { attached: [] } },
    attachShader: (p, s) => p.attached.push(s),
    getAttachedShaders: p => p.attached,
    getProgramParameter: (_, key) => key === 9 ? !!stats.ready : !stats.fail,
    deleteFramebuffer: () => stats.swaps++,
    drawArrays: () => stats.dispatches++,
    uniform4fv: (_, values) => stats.kernels.push(values),
  }, {
    get(obj, key) { return obj[key] ?? (key.toUpperCase() === key ? key : () => {}) }
  })
  const gpu = new lib.WebGLBackend(gl, {}, 'f16')
  const input = gpu.tensor(height, width, 4)
  const pass = () => {
    if (reject) throw Error('Unsupported shader')
    stats.programs++
    return { uniform() {}, draw: () => stats.dispatches++ }
  }
  const config = extra ? lib.TIER_CONFIG.xl : lib.TIER_CONFIG.small
  const weights = extra ? xl : small
  const graph = optimized ? createNetwork(gpu, input, weights, config, lib, pass, () => ({}), {}) :
    new lib.TierModel(gpu, input, weights.base, weights.wrapper, config.wrapper, config.base)
  assert.deepEqual([graph.output.w, graph.output.h], [width, height])
  graph.run()
  return { graph, stats }
}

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

test('a rejected fused kernel retains the original graph and never skips the decoder', () => {
  const stock = build({ optimized:false }).stats
  const fallback = build({ reject:true }).stats
  assert.equal(stock.dispatches, fallback.dispatches)
  assert.equal(stock.programs, fallback.programs)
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
