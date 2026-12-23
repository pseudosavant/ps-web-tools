import { test } from 'node:test'
import assert from 'node:assert/strict'
import { noiseGLSL, noiseWGSL } from '../longpipe-noise.js'

test('grain estimates stay inside all HD aspect ratios and avoid block alignment', () => {
  for (const [w, h] of [[720,1280],[1280,720],[1920,1080],[1441,2561],[3840,2160]]) {
    const sites = new Set(), offsets = new Set()
    let wide = 0
    for (let i = 0; i < 96; i++) {
      const x = Math.floor(w*(100 + 8*(19*i%96))/960) + 5*i%8
      const y = Math.floor(h*(100 + 8*(7*i%96))/960) + 3*i%8
      const step = i%3 ? 2 : 8
      assert.ok(x >= 0 && x+step < w && y >= 0 && y+step < h)
      sites.add(x+y*w)
      offsets.add(x%8)
      if (step === 8) wide++
    }
    assert.equal(wide, 32)
    assert.equal(sites.size, 96)
    assert.ok(offsets.size >= 4)
  }
})

test('WebGL and WebGPU agree on brightness and color filtering', () => {
  const coefficients = source => source.match(/\b\d+\.\d*|\.\d+/g)
  const spatial = shader => shader.fragment.replace(/let key = .*?;/,'').replace('vec4f(rgb, 0.)','rgb')
  assert.deepEqual(coefficients(spatial(noiseGLSL)), coefficients(spatial(noiseWGSL)))
  for (const shader of [noiseWGSL, noiseGLSL]) {
    assert.match(shader.vertex, /< 720/)
    assert.match(shader.vertex, /wide = i % 3/)
    assert.match(shader.vertex, /min\(chroma, 32\.\/255\.\)/)
    assert.equal((shader.fragment.match(/texture(?:SampleLevel|Lod)\(/g) ?? []).length, 8)
    assert.doesNotMatch(shader.fragment, /prior|history|mask|backdrop|storage/)
    assert.match(shader.fragment, /if \(gate\.y <= 0\.\)/)
  }
  assert.match(noiseWGSL.temporal, /if \(old\.a == 0\.\)/)
})
