import assert from 'node:assert/strict'
import test from 'node:test'
import { motionShader } from './motion-next.js'
import { fits } from './motion-next-weights.js'
import { wgMatte } from './motion-next-wgsl.mjs'

test('WGSL uses the existing matte bindings and matches every learned WebGL coefficient', () => {
  const holds = { stride: 'hold', surge: 'quiet', sprint: 'still' }
  for (const name of Object.keys(fits)) {
    for (const key of [name, holds[name] ?? name + 'Hold']) {
      const gl = motionShader(key)
      const wg = wgMatte(key)
      const weights = source => source.match(/-?\d+\.\d{8}/g)
      assert.deepEqual(weights(wg), weights(gl))
      assert.equal(wg.includes('let farX'), gl.includes('vec4 farX'))
      assert.equal(wg.includes('let trust'), gl.includes('float trust'))
      assert.equal(wg.match(/@binding\(/g).length, 4)
      assert.match(wg, /@binding\(0\) var<storage, read> rgb: array<T>;/)
      assert.match(wg, /@binding\(1\) var<storage, read> alpha: array<T>;/)
      assert.match(wg, /@binding\(2\) var prior: texture_2d<f32>;/)
      assert.match(wg, /@binding\(3\) var<uniform> weight: f32;/)
      assert.match(wg, /weight > 0\. && scene <= 1\.4/)
      assert.match(wg, /if \(inputVertex.valid < \.5 \|\| tau <= \.005\) \{ return vec4f\(a, color\); \}/)
      assert.match(wg, /var correction = proposal/)
      assert.match(wg, /let result = clamp\(a \+ smoothstep\(\.005, \.048, tau\) \* clamp\(correction, -\.40, \.36\), 0\., 1\.\);/)
      assert.match(wg, /return vec4f\(result, color\);/)
      assert.doesNotMatch(wg, /\b(?:vec[234]|float|NaN|undefined|Infinity)\b|alias T| +$/m)
    }
  }
  assert.throws(() => wgMatte('invalid'), /Unknown motion fit/)
})
