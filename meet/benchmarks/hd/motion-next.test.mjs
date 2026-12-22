import assert from 'node:assert/strict'
import test from 'node:test'
import { runtime } from './motion-next-export.mjs'
import { fits } from './motion-next-weights.js'
import { motionShader, vertex } from './motion-next.js'

const holds = { stride: 'hold', surge: 'quiet', sprint: 'still' }

test('longer motion fits keep their matrix shape and exactly one prior', () => {
  assert.equal(Object.keys(fits).length, 9)
  for (const [name, { rows, offset }] of Object.entries(fits)) {
    assert.ok([8, 12, 16].includes(rows.length))
    assert.equal(offset.length, 3)
    const width = rows[0].length - 4
    assert.ok([16, 24].includes(width))
    assert.ok(rows.every(row => row.length === width + 4 && row.every(Number.isFinite)))
    for (const kind of [name, holds[name] ?? name + 'Hold']) {
      const source = motionShader(kind)
      assert.equal(source.includes('vec4 farX'), width === 24)
      assert.equal(source.includes('float trust'), kind !== name)
      assert.equal(source.match(/-?\d+\.\d{8}/g).length, rows.length * (width + 4) + 3)
      assert.match(source, /uniform highp sampler2D video, matte, prior;/)
      assert.match(source, /if \(valid < \.5 \|\| tau <= \.005\) return/)
      assert.match(source, /clamp\(correction, -\.40, \.36\)/)
      const module = runtime(kind)
      assert.ok(module.includes(source))
      assert.ok(module.includes(vertex))
      assert.match(module, /export function createCameraHistory\(gpu, rgb, alpha\)/)
      assert.doesNotMatch(module, /import |priorState|\bNaN\b/)
      assert.doesNotMatch(source, /Infinity|undefined/)
    }
  }
})

test('motion export rejects unsupported names', () => {
  for (const name of ['invalid', '__proto__', 'constructor']) {
    assert.throws(() => runtime(name), /Unknown motion fit/)
  }
})
