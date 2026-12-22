import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'
import { createTemporalMatte } from '../background-models.js'

test('motion history reuses two GPU textures and resets after a pause', t => {
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const weights = []
  const textures = []
  const gl = new Proxy({
    getProgramParameter: () => true,
    uniform1f: (_, w) => weights.push(w),
  }, { get: (object, name) => object[name] ?? (() => {}) })
  const gpu = {
    gl, tensor(h, w, c) {
      const texture = { w, h, c }
      textures.push(texture)
      return { texture }
    }
  }
  const matte = createTemporalMatte(gpu, {}, { w: 448, h: 256 })
  let i = 0
  for (now of [0, 32, 65, 190, 205]) assert.equal(matte.run(), textures[i++ % 2])
  assert.equal(textures.length, 2)
  assert.notEqual(textures[0], textures[1])
  assert.deepEqual(textures[0], { w: 448, h: 256, c: 4 })
  assert.deepEqual(weights, [0, .58, .58, 0, .58])
})

const source = await readFile(new URL('../longpipe-support.js', import.meta.url), 'utf8')

// Exercise the actual capability worker. No adapter names or camera frames
// may be disclosed. Each API must stand on its own if the other is missing.
async function detect({ gl = true, float = true, complete = true, gpu = true,
  fallback = false, transfer = true, validation = false, denied = false, packed = false, half = false, array = false } = {}) {
  let released = 0
  let devices = 0
  let result
  const noop = () => {}
  const context = {
    getExtension: name => name === 'EXT_color_buffer_float' ? float : { loseContext: noop },
    createTexture: noop, bindTexture: noop, texStorage2D: noop, bindFramebuffer: noop, createFramebuffer: noop,
    framebufferTexture2D: noop, FRAMEBUFFER_COMPLETE: 1, checkFramebufferStatus: () => +complete,
    clear: noop, isContextLost: () => false, getError: () => 0, NO_ERROR: 0
  }
  const device = {
    queue: { copyExternalImageToTexture: noop, submit: noop },
    pushErrorScope: noop, popErrorScope: async () => validation ? new Error('Invalid target') : null,
    createCommandEncoder: () => ({ beginRenderPass: () => ({ end: noop }), finish: noop }),
    destroy() { released++ }
  }
  class OffscreenCanvas {
    getContext(name) {
      if (name === 'webgl2') return gl && context
      if (name === 'webgpu') return gpu && { configure: noop, getCurrentTexture: () => ({ createView: noop }) }
      throw new Error('Unexpected context')
    }
    transferToImageBitmap() {
      if (!transfer) throw new Error('No bitmap support')
      return { close: noop }
    }
  }
  const navigator = { gpu: gpu ? {
    wgslLanguageFeatures: new Set(packed ? ['packed_4x8_integer_dot_product'] : []),
    requestAdapter: async () => ({
      features: new Set(half ? ['shader-f16'] : []),
      info: { isFallbackAdapter: fallback },
      requestDevice: async () => {
        if (denied) throw new Error('Device unavailable')
        devices++
        return device
      }
    }), getPreferredCanvasFormat: () => 'rgba8unorm'
  } : undefined }
  await runInNewContext(source.replace('void check()', 'check()'), {
    navigator, OffscreenCanvas, Float16Array: array ? Uint16Array : undefined, self: { postMessage: data => { result = { ...data } } }
  })
  assert.equal(released, devices)
  return result
}

test('packed XL availability requires half precision, packed dot products and a working device', async () => {
  const all = { half: true, packed: true, array: true }
  assert.deepEqual(await detect({ ...all, gl: false }), { webgl: false, webgpu: true, packedXL: true })
  for (const feature of Object.keys(all)) {
    assert.deepEqual(await detect({ ...all, [feature]: false }), { webgl: true, webgpu: true })
  }
  assert.deepEqual(await detect({ ...all, validation: true }), { webgl: true, webgpu: false })
})

test('the probe accepts either GPU API independently and rejects incomplete implementations', async () => {
  const neither = { webgl: false, webgpu: false }
  const glOnly = { webgl: true, webgpu: false }
  const gpuOnly = { webgl: false, webgpu: true }
  assert.deepEqual(await detect(), { webgl: true, webgpu: true })
  assert.deepEqual(await detect({ gl: false }), gpuOnly)
  assert.deepEqual(await detect({ float: false }), gpuOnly)
  assert.deepEqual(await detect({ complete: false }), gpuOnly)
  assert.deepEqual(await detect({ gpu: false }), glOnly)
  assert.deepEqual(await detect({ fallback: true }), glOnly)
  assert.deepEqual(await detect({ denied: true }), glOnly)
  assert.deepEqual(await detect({ validation: true }), glOnly)
  assert.deepEqual(await detect({ transfer: false }), neither)
  assert.deepEqual(await detect({ float: false, fallback: true }), neither)
})
