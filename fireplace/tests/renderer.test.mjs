import test from 'node:test'
import assert from 'node:assert/strict'
import { buildGeometry, pile, Supports } from '../geometry.js'
import { Renderer } from '../renderer.js'
import { Fire } from '../simulation.js'
import { dimensions, defaults } from '../settings.js'

test('stale and failed image loads preserve the last displayed hearth and allow retry', async t => {
  const loads = {}
  const original = globalThis.Image
  t.after(() => {
    if (original) globalThis.Image = original
    else delete globalThis.Image
  })
  globalThis.Image = class {
    decode() {
      const name = this.src.pathname.split('/').pop()
      return new Promise((resolve,reject) => { loads[name] = {resolve,reject} })
    }
  }
  const gl = { isTexture: () => true, isContextLost: () => false, activeTexture() {}, bindTexture() {} }
  const settings = { ...defaults }
  const errors = []
  const r = new Renderer(gl,settings,(_,name) => errors.push(name))
  r.scene = r.requested = 'brick'
  let uploads = 0
  r.upload = () => { uploads++ }
  settings.scene = 'steel'
  const old = r.changeScene()
  settings.scene = 'stone'
  const next = r.changeScene()
  loads['steel.webp'].resolve()
  await old
  assert.equal(uploads,0)
  loads['stone.webp'].reject()
  await next
  assert.deepEqual(errors,['stone'])
  assert.equal(r.scene,'brick')
  assert.equal(r.requested,'brick')
  const retry = r.changeScene()
  loads['stone.webp'].resolve()
  await retry
  assert.equal(r.scene,'stone')
  assert.equal(uploads,1)
})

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

test('a log settles onto the grate after the log beneath it burns away', () => {
  const solver = new Supports()
  const wood = new Float32Array([-.35,.27,0, .09, .35,.27,0,1])
  const above = new Float32Array([-.26,0,0, .08, .27,0,0,2])
  const pile = [wood]
  solver.fit(above,pile,1,.18)
  assert.ok(above[1] > .4 && above[5] > .4)
  let previous = above[1]
  for (let i = 99; i >= 0; i--) {
    wood[3] = .09 * i / 100
    solver.fit(above,pile,1,.18)
    assert.ok(above[1] <= previous)
    assert.ok(previous - above[1] < .01)
    previous = above[1]
  }
  assert.ok(Math.abs(above[1] - .26) < .002)
  assert.ok(Math.abs(above[1] - above[5]) < .001)
})

test('a new log lands on top without moving the rest of the pile', () => {
  const r = new Renderer(null,defaults)
  const f = new Fire(undefined,() => .51)
  const settings = { ...defaults, mode: 'realistic' }
  f.update(18*60,settings)
  r.position(f)
  const before = r.endpoints[4].slice()
  assert.equal(f.logs[1].left,0)
  f.addLog()
  f.update(.6,settings)
  r.position(f)
  assert.ok(f.logs[1].order > f.logs[4].order)
  assert.ok(Math.abs(r.endpoints[4][1] - before[1]) < .002)
  assert.ok(Math.abs(r.endpoints[4][5] - before[5]) < .002)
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
      for (const [frameX,frameY] of [[0,0],[50,37],[100,100],[0,100],[100,0]]) {
        Object.assign(settings,{frameX,frameY})
        r.resize()
        const [x,y,left,bottom] = r.lens
        assert.ok(x + left <= 8/9 + .0001 && left >= -8/9 - .0001)
        assert.ok(bottom >= 0 && bottom + y <= 1.0001)
        assert.ok(Math.abs(x / y - width / height) < .0001)
        if (frameX === 0) assert.ok(Math.abs(left + 8/9) < .0001)
        if (frameY === 100) assert.ok(Math.abs(bottom + y - 1) < .0001)
      }
    }
  }
})
