import assert from 'node:assert/strict'
import test from 'node:test'
import { createCameraHistory } from '../longpipe-history.js'
import { createMotionHistory } from '../benchmarks/hd/motion-next.js'
import { historyWGSL, historyShader } from '../longpipe-history-wg.js'
import { wgMatte } from '../benchmarks/hd/motion-next-wgsl.mjs'

function setup({ fail = false } = {}) {
  const textures = []
  const shaders = {}
  const draws = []
  const removed = []
  const bindings = {}
  const input = { texture: 'rgb' }
  const mask = { texture: 'alpha', w: 640, h: 384 }
  let unit, active = [], output, history
  const gl = new Proxy({
    VERTEX_SHADER: 'vertex',
    FRAGMENT_SHADER: 'fragment',
    TEXTURE0: 11,
    createProgram: () => ({}),
    createShader: type => type,
    shaderSource: (shader, source) => { shaders[shader] = source },
    deleteProgram: program => removed.push(program),
    getProgramParameter: () => !fail,
    getUniformLocation: (_, key) =>
      Object.values(shaders).some(source => source.includes(key)) ? key : null,
    uniform1i: (key, value) => { bindings[key] = value },
    uniform1f: (key, value) => {
      assert.equal(key, 'keep')
      history = value
    },
    activeTexture: value => { unit = value - gl.TEXTURE0 },
    bindTexture: (_, texture) => { active[unit] = texture },
    framebufferTexture2D: (_, attachment, type, texture) => { output = texture },
    drawArrays: () => {
      assert.ok(!active.includes(output))
      draws.push({ input: active, output, history })
      active = []
    }
  }, { get: (target, name) => target[name] ?? (() => {}) })
  const gpu = {
    gl,
    tensor(h, w, channels) {
      assert.deepEqual([w,h,channels], [640,384,4])
      const texture = {}
      textures.push(texture)
      return { texture }
    }
  }
  return {
    textures, shaders, draws, removed, bindings,
    create: () => createCameraHistory(gpu, input, mask),
    reference: () => createMotionHistory(gpu, input, mask, 'streamHold')
  }
}

test('camera history resets on gaps, reordered frames, and explicit resets', t => {
  const { create, textures, draws, removed } = setup()
  let time = 0
  t.mock.method(performance, 'now', () => time)
  const history = create()
  for (time of [0, 33, 157, 282, 316, 316, 308, 342]) history.run()
  history.reset()
  history.run(370)
  assert.deepEqual(draws.map(x => x.history), [0,1,1,0,1,0,0,1,0])
  assert.equal(textures.length, 2)
  for (const [i, draw] of draws.entries()) {
    assert.deepEqual(draw.input.slice(0,2), ['rgb','alpha'])
    assert.equal(draw.input[2], textures[1 - i%2])
    assert.equal(draw.output, textures[i%2])
  }
  history.close()
  history.close()
  assert.equal(removed.length, 1)
  assert.throws(() => history.run(), /closed/)
})

test('camera history cannot use another stream’s state or retain failed programs', () => {
  const { create, draws, removed } = setup()
  const first = create()
  first.run(100)
  first.run(134)
  const second = create()
  second.run(167)
  assert.equal(draws[2].history, 0)
  assert.notEqual(draws[2].input[2], draws[1].output)
  first.close()
  second.close()
  assert.equal(removed.length, 2)
  const failed = setup({ fail:true })
  assert.throws(failed.create, /could not start/)
  assert.equal(failed.removed.length, 1)
  assert.equal(failed.textures.length, 0)
})

test('camera history matches the streamHold fit and bounds both correction directions', () => {
  const { create, shaders, bindings } = setup()
  const history = create()
  const lab = setup()
  const reference = lab.reference()
  // The 8-decimal parameters are embedded in order of evaluation.
  const constants = source => source.match(/-?\d+\.\d{8}/g)
  assert.deepEqual(shaders, lab.shaders)
  assert.equal(historyWGSL, wgMatte('streamHold'))
  assert.equal(historyShader(true), historyWGSL.replace('alpha: array<T>', 'alpha: array<f16>')
    .replace('alpha[index].r', 'alpha[index]').replace('alpha[i].r', 'alpha[i]'))
  const compact = historyShader(true, true)
  assert.match(compact, /rgb: array<f16>/)
  assert.match(compact, /alpha: array<f16>/)
  assert.equal((compact.match(/vec3f\(colorAt\(/g) ?? []).length, 3)
  assert.deepEqual(constants(compact), constants(historyWGSL))
  assert.equal(constants(shaders.fragment).length, 451)
  assert.deepEqual(constants(shaders.fragment), constants(historyWGSL))
  assert.deepEqual(bindings, { video: 0, matte: 1, prior: 2 })
  assert.deepEqual(bindings, lab.bindings)
  assert.doesNotMatch(shaders.fragment, /NaN|Infinity|undefined/)
  assert.match(shaders.vertex, /step\(motion, 1\.4\)/)
  assert.match(shaders.fragment, /if \(valid < \.5 \|\| tau <= \.005\) return/)
  assert.match(shaders.fragment, /clamp\(correction, -\.40, \.36\)/)
  reference.close()
  history.close()
})
