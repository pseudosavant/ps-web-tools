import test from 'node:test'
import assert from 'node:assert/strict'
import { buildGeometry, pile } from '../geometry.js'
import { Renderer } from '../renderer.js'
import { Fire } from '../simulation.js'
import { dimensions, defaults } from '../settings.js'

test('all log, iron and coal triangles fit the unsigned short element buffer', () => {
  const { indices, vertices, parts } = buildGeometry()
  assert.equal(parts.length,pile.length + 2)
  assert.ok(vertices.length / 6 < 65536)
  assert.ok(vertices.every(Number.isFinite))
  assert.ok(indices.every(index => index < vertices.length / 6))
  let count = 0
  for (const part of parts) {
    assert.equal(part.offset,count * 2)
    assert.equal(part.count % 3,0)
    count += part.count
  }
  assert.equal(count,indices.length)
})

test('fresh fuel, spent slots and moving supports do not create orphaned flames', () => {
  const r = new Renderer(null,defaults)
  const f = new Fire(undefined, () => .5)
  const settings = { ...defaults, mode: 'wind', duration: 5 }
  f.addLog()
  f.addLog()
  for (let step = 0; step <= 3000; step++) {
    f.update(.1,settings)
    r.position(f)
    assert.ok(r.beams.every(Number.isFinite))
    assert.ok(r.source.every(Number.isFinite))
    for (const [id,log] of f.logs.entries()) {
      assert.equal(r.endpoints[id].buffer,r.beams.buffer)
      const power = r.source[id * 4 + 3]
      if (!log.fuel || log.drop > 0) assert.equal(power,0)
      if (!log.visibility) assert.equal(r.endpoints[id][3],0)
    }
  }
  assert.equal(f.remaining,0)
  f.addLog()
  assert.equal(f.logs[2].drop,1)
})

test('the lens stays in the firebox from portrait through ultrawide', () => {
  const gl = {}
  const settings = { ...defaults }
  const r = new Renderer(gl,settings)
  r.quality = settings.quality
  for (const [w,h] of [[390,844],[1024,768],[3840,2160],[3440,1440]]) {
    for (const zoom of [100,135,200]) {
      const [width,height] = dimensions(w,h,1,100)
      r.surface = {width,height}
      gl.drawingBufferWidth = width
      gl.drawingBufferHeight = height
      settings.zoom = zoom
      r.resize()
      const [x,y,left,bottom] = r.lens
      assert.ok(x + left <= 8/9 + .0001 && left >= -8/9 - .0001)
      assert.ok(bottom >= 0 && bottom + y <= 1)
      assert.ok(Math.abs(x / y - width / height) < .0001)
    }
  }
})
