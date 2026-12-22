import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { blurRadius, fineBlur, fineGaussian, gaussian, halfGrid } from '../longpipe-kernel.js'
import { blurStrength } from '../background-settings.js'
import { createGpuEffect } from '../longpipe-webgl.js'
import { blurFine19, modes } from '../benchmarks/hd/blurFine19.mjs'

// Reconstruct the variance seen by the sampler, including both texels of
// each paired lookup. Average the box and bilinear footprint over all phases.
function spread(taps, scale) {
  let mass = taps[0], variance = 0
  assert.ok(taps.every(Number.isFinite))
  for (let i = 1; i <= taps[1]; i++) {
    const weight = taps[4 * i]
    const x = 2 * i - 1
    const fraction = taps[4 * i + 1] - x
    assert.ok(weight >= 0 && fraction >= 0 && fraction <= 1)
    mass += 2 * weight
    variance += 2 * weight * (x * x + fraction * (2 * x + 1))
  }
  assert.ok(Math.abs(mass - 1) < 1e-6)
  let footprint = 0
  for (let i = .5; i < scale; i++) {
    footprint += 2 * i * i * (1 - i / scale) / scale
    footprint += (i - scale * .5) ** 2 / scale
  }
  return scale * scale * variance + footprint
}

test('lighter blur improves sampling density without widening the effective blur', () => {
  for (const [name, strength] of Object.entries(blurStrength)) {
    const fine = name === 'low' || name === 'very-low'
    assert.equal(fineBlur(strength), fine)
    assert.equal(halfGrid(strength), name === 'very-low')
    for (let short = 2; short <= 1080; short++) {
      const radius = blurRadius(1920, short, strength)
      assert.equal(radius, blurRadius(short, 1920, strength))
      assert.equal(radius, Math.max(2, Math.round(Math.round(short / 4) / 24)) * strength)
      if (!halfGrid(strength)) continue
      const before = spread(gaussian(radius), 4)
      const after = fineGaussian(radius)
      assert.ok(after[1] <= 3)
      assert.ok(Math.abs(spread(after, 2) / before - 1) < .001)
    }
  }
})

const source = name => readFile(new URL('../longpipe-' + name + '.js', import.meta.url), 'utf8')

test('linear-light WebGL fit preserves every 8-bit code on round trip', async () => {
  const line = (await source('webgl')).split('\n').find(x => x.includes('vec3 fit ='))
  const [a,b,c,d] = line.match(/\.\d+/g).map(Number)
  let previous = -1
  for (let i = 0; i < 256; i++) {
    const x = i / 255
    const v = i <= 10 ? x / 12.92 : 1 + (x - 1) * (a + x * (b + x * (c - d * x)))
    assert.ok(v > previous && v >= 0 && v <= 1)
    previous = v
    const encoded = v <= .0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - .055
    assert.ok(Math.abs(255 * encoded - i) < .14)
  }
})

test('WebGL samples the whole source at both grid sizes after resizing and rotating', t => {
  let canvas, footprint, quarter
  const gl = new Proxy({
    getExtension: () => true, getProgramParameter: () => true,
    createFramebuffer: () => ({}), createTexture: () => ({}),
    FRAMEBUFFER_COMPLETE: 1, checkFramebufferStatus: () => 1,
    NO_ERROR: 0, getError: () => 0,
    get drawingBufferWidth() { return canvas.width },
    get drawingBufferHeight() { return canvas.height },
    getUniformLocation: (_, name) => name,
    uniform2f(name, x, y) { if (name === 'footprint') footprint = [x, y] },
    uniform1i(name, x) { if (name === 'quarter') quarter = x }
  }, { get: (target, name) => target[name] ?? (() => {}) })
  const original = Object.getOwnPropertyDescriptor(globalThis, 'OffscreenCanvas')
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'OffscreenCanvas', original)
    else delete globalThis.OffscreenCanvas
  })
  globalThis.OffscreenCanvas = class {
    constructor() { canvas = this }
    getContext() { return gl }
    transferToImageBitmap() { return {} }
  }
  const effect = createGpuEffect({
    mode:'blur', width:448, height:256, weights:{}, config:{},
    lib: {
      WebGLBackend: { create: () => ({ gl, tensor: () => ({}), destroy() {} }) },
      TierModel: class { run() {} }
    },
    createTemporalMatte: () => ({ run() {} })
  })
  t.after(() => effect.close())
  for (const [width, height, w, h] of [[1920,1080,1280,720],[1080,1920,720,1280],
      [853,481,852,480],[721,1281,721,1281],[1280,720,1280,720]]) {
    for (const [name,strength] of Object.entries(blurStrength)) {
      footprint = null
      effect.render({width,height}, strength, {width:w,height:h})
      if (!fineBlur(strength)) {
        assert.equal(footprint, null)
        continue
      }
      assert.equal(quarter, name === 'low' ? 1 : 0)
      const cells = quarter ? 2 : 1
      const scale = cells * 2
      assert.deepEqual(footprint, [width / (cells * Math.round(w / scale)), height / (cells * Math.round(h / scale))])
    }
  }
})

test('all weak blur study variants can be recreated from the shipping shaders', async () => {
  for (const name of ['webgl','webgpu','kernel']) {
    const code = await source(name)
    assert.equal(blurFine19(code, name, 'hybrid'), code)
    for (const mode of modes) {
      assert.ok(blurFine19(code, name, mode).length > 0)
    }
  }
})
