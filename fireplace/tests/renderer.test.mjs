import test from 'node:test'
import assert from 'node:assert/strict'
import { buildGeometry, pile, Supports } from '../geometry.js'
import { architecture, rooms } from '../architecture.js'
import { Renderer } from '../renderer.js'
import { Fallback } from '../fallback.js'
import { Fire } from '../simulation.js'
import { dimensions, defaults } from '../settings.js'

test('the Canvas renderer loads wide rooms and can retry a failed scene', t => {
  const original = globalThis.Image
  t.after(() => {
    if (original) globalThis.Image = original
    else delete globalThis.Image
  })
  globalThis.Image = class { naturalWidth = 0 }
  const r = Object.create(Fallback.prototype)
  r.textures = {}
  r.scene = 'brick'
  r.settings = { ...defaults, scene: 'steel' }
  const errors = []
  r.sceneFailed = (_,name) => errors.push(name)
  assert.equal(r.load('steel'), null)
  const stale = r.textures.steel
  assert.ok(stale.src.pathname.endsWith('/textures/steel-wide.webp'))
  stale.onerror()
  assert.deepEqual(errors,['steel'])
  r.load('steel')
  assert.notEqual(r.textures.steel,stale)
  r.textures.steel.naturalWidth = 1672
  r.textures.steel.onload()
  assert.equal(r.dirty,true)
  assert.equal(r.load('steel'),r.textures.steel)
})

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
  r.buildRoom = () => {}
  settings.scene = 'steel'
  const old = r.changeScene()
  settings.scene = 'stone'
  const next = r.changeScene()
  loads['steel.webp'].resolve()
  loads['steel-wide.webp'].resolve()
  await old
  assert.equal(uploads,0)
  loads['stone.webp'].resolve()
  loads['stone-wide.webp'].reject()
  await next
  assert.deepEqual(errors,['stone'])
  assert.equal(r.scene,'brick')
  assert.equal(r.requested,'brick')
  const retry = r.changeScene()
  loads['stone.webp'].resolve()
  loads['stone-wide.webp'].resolve()
  await retry
  assert.equal(r.scene,'stone')
  assert.equal(uploads,2)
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

test('impact sparks start at the new log position even across a slow frame', () => {
  const r = new Renderer(null,defaults)
  const f = new Fire((...args) => r.event(...args), () => .8)
  f.addLog()
  f.update(.49,defaults)
  r.position(f)
  f.update(.09,defaults)
  r.position(f)
  r.emitSparks()
  const k = 5 * 4
  assert.ok(r.particles.length >= 35)
  for (const spark of r.particles.slice(-35)) {
    const y = r.source[k+1] + (spark.x - r.source[k]) * r.source[k+2]
    assert.ok(Math.abs(spark.y - y - .055) < .0001)
  }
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

test('heavy sparks fall and settle while light sparks rise without invalid trail vertices', () => {
  const gl = new Proxy({ drawingBufferHeight: 2160 }, {
    get(object,name) { return object[name] ?? (() => {}) }
  })
  const r = new Renderer(gl,defaults)
  r.scene = 'brick'
  r.opening = .99
  r.plate[3] = .9
  r.sparks = r.points = {}
  r.use = () => {}
  const state = { fire: 0, air: .5, fade: 1 }
  const a = { x: 0, y: .34, life: 2, max: 2, phase: 0, size: .005,
    weight: 3, bed: .07, vx: 0, vy: 0, settled: false }
  const b = { ...a, weight: 0 }
  r.particles.push(a,b)
  for (let i=0; i<60; i++) {
    r.drawSparks(1/60,state)
    assert.ok(r.vertices.every(Number.isFinite))
    assert.ok(a.y >= a.bed)
  }
  assert.ok(a.settled)
  assert.equal(a.y,a.bed)
  assert.ok(b.y > .50)
  assert.ok(!b.settled)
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

test('the calibrated room meshes include a recessed firebox and projecting hearth', () => {
  for (const name of Object.keys(rooms)) {
    const {vertices,indices,heights,width,height} = architecture(name)
    assert.equal(vertices.length,width * height * 6)
    assert.equal(heights.length,width * height)
    assert.ok(vertices.every(Number.isFinite))
    assert.ok(indices.every(i => i < width * height))
    assert.ok(heights.some(z => z < 10))
    assert.ok(heights.some(z => z > 150))
    // Each merged strip must still cover its entire row exactly once.
    let k = 0
    for (let y = 0; y < height - 1; y++) {
      const end = y * width + width - 1
      for (let i = y * width; i < end; k += 6) {
        const j = indices[k+1]
        assert.ok(j > i && j <= end)
        assert.deepEqual(Array.from(indices.subarray(k,k+6)),[i,j,j+width,j+width,i+width,i])
        for (let x = i+1; x < j; x++) {
          assert.equal(vertices[x*6+2],vertices[i*6+2])
          assert.equal(vertices[(x+width)*6+2],vertices[(i+width)*6+2])
        }
        i = j
      }
    }
    assert.equal(k,indices.length)
    assert.ok(k < (width-1)*(height-1)*3)
  }
})

test('the camera stays inside the room from portrait through ultrawide', () => {
  const gl = {}
  const settings = { ...defaults }
  const r = new Renderer(gl,settings)
  r.quality = settings.quality
  for (const [w,h] of [[390,844],[1024,768],[3840,2160],[3440,1440]]) {
    for (const scene of Object.keys(rooms)) for (const zoom of [100,162,245,450]) {
      settings.scene = scene
      const [width,height] = dimensions(w,h,1,100)
      r.surface = {width,height}
      gl.drawingBufferWidth = width
      gl.drawingBufferHeight = height
      settings.zoom = zoom
      for (const [frameX,frameY] of [[0,0],[50,37],[100,100],[0,100],[100,0]]) {
        Object.assign(settings,{frameX,frameY})
        r.resize()
        const [x,y,left,bottom] = r.lens
        const [cx,cy,unit] = r.plate
        const u = cx + left * .5625 * unit, v = cy + bottom * unit
        assert.ok(u + x * .5625 * unit <= 1.0001 && u >= -.0001)
        assert.ok(v >= -.0001 && v + y * unit <= 1.0001)
        assert.ok(Math.abs(x / y - width / height) < .0001)
        assert.ok(r.coverage >= .5 && r.coverage <= 1)
        assert.ok(Number.isInteger(8 * r.coverage))
        if (frameX === 0) assert.ok(Math.abs(u) < .0001)
        if (frameY === 100) assert.ok(Math.abs(v + y * unit - 1) < .0001)
      }
    }
  }
})
