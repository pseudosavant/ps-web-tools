import test from 'node:test'
import assert from 'node:assert/strict'
import { buildGeometry, fractureU, pile, Sections, Supports, tossLog } from '../geometry.js'
import { architecture, insideOpening, rooms } from '../architecture.js'
import { Renderer, packObstacles, hearthWindow, rayWindow, sampleCount, smoothingMode } from '../renderer.js'
import { gasVolume, sectionFrames, sliceBatches, sliceWords } from '../volume.js'
import { grids, pressureWeights } from '../flow.js'
import { Fire } from '../simulation.js'
import { curlTexture } from '../flames.js'
import { dimensions, defaults } from '../settings.js'

test('the startup passes link together and report a failed shader before drawing', async t => {
  const original = globalThis.Image
  t.after(() => {
    if (original) globalThis.Image = original
    else delete globalThis.Image
  })
  globalThis.Image = class { async decode() {} }
  const linked = new Set()
  const vertices = new Map()
  const gl = {
    VERTEX_SHADER: 1, FRAGMENT_SHADER: 2,
    getInternalformatParameter: () => [],
    getExtension: () => null,
    createProgram: () => ({}),
    createShader: type => ({type}),
    shaderSource() {}, compileShader() {}, flush() {},
    attachShader(handle,shader) {
      if (shader.type === this.VERTEX_SHADER) vertices.set(handle,shader)
    },
    linkProgram: handle => linked.add(handle),
    getProgramParameter(handle) {
      for (const pass of [r.plume,r.solid,r.cinders,r.radiance,r.sparks]) {
        assert.ok(linked.has(pass.handle))
      }
      assert.ok(linked.has(handle))
      return false
    },
    getShaderInfoLog: () => 'shader error',
    getProgramInfoLog: () => 'link error'
  }
  const r = new Renderer(gl,{...defaults,scene:'brick'})
  await assert.rejects(r.init(),/shader error[\s\S]*link error/)
  const screen = vertices.get(r.plume.handle)
  assert.ok(screen)
  for (const pass of [r.volume,r.radiance,r.composite,r.antialias]) {
    assert.equal(vertices.get(pass.handle),screen)
  }
  for (const pass of [r.room,r.solid,r.cinders,r.sparks]) {
    assert.notEqual(vertices.get(pass.handle),screen)
  }
  // With parallel linking a pending shader should yield, not request
  // LINK_STATUS until the driver reports all programs are ready.
  const status = gl.getProgramParameter
  let ready = false, polls = 0
  gl.isContextLost = () => false
  gl.isProgram = handle => linked.has(handle)
  gl.getExtension = name => name === 'KHR_parallel_shader_compile' ? {COMPLETION_STATUS_KHR:9} : null
  gl.getProgramParameter = (handle,query) => {
    if (query !== 9) {
      assert.ok(ready)
      return status(handle)
    }
    if (!polls++) setTimeout(()=>{ ready=true },0)
    return ready
  }
  const count = linked.size
  await assert.rejects(r.init(),/shader error[\s\S]*link error/)
  assert.equal(polls,count+1)
})

test('rapid Evergreen round trips cancel transient selections and honor the last one', t => {
  t.mock.timers.enable({apis:['setTimeout']})
  const settings = {...defaults}
  const r = new Renderer({isContextLost:()=>false},settings)
  r.scene = r.requested = 'brick'
  const shown = []
  r.changeScene = () => {
    r.cancelSceneLoad()
    if (settings.scene !== r.scene) shown.push(settings.scene)
    r.scene = r.requested = settings.scene
  }
  let now = 0
  function select(name, after) {
    now += after
    t.mock.timers.tick(after)
    settings.scene = name
    r.requestScene(now)
  }
  select('evergreen',0)
  select('stove',280)
  assert.deepEqual(shown,['evergreen','stove'])
  for (let i=0; i<4; i++) {
    select('evergreen',300)
    select('stove',300)
  }
  assert.deepEqual(shown,['evergreen','stove'])
  select('evergreen',600)
  t.mock.timers.tick(649)
  assert.equal(r.scene,'stove')
  t.mock.timers.tick(1)
  assert.deepEqual(shown,['evergreen','stove','evergreen'])
  select('brick',2000)
  assert.equal(r.scene,'brick')
  select('evergreen',120)
  select('stone',120)
  r.cancelSceneLoad()
  t.mock.timers.tick(1000)
  assert.equal(r.scene,'evergreen')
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
  r.relief = {} // The starting room has loaded the shared mineral texture.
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

  // A second request for the same room must not revive its first decode.
  settings.scene = 'steel'
  const canceled = r.changeScene()
  const first = [loads['steel.webp'],loads['steel-wide.webp']]
  settings.scene = 'stone'
  r.changeScene()
  settings.scene = 'steel'
  const fresh = r.changeScene()
  first.forEach(load => load.resolve())
  await canceled
  assert.equal(uploads,2)
  loads['steel.webp'].resolve()
  loads['steel-wide.webp'].resolve()
  await fresh
  assert.equal(uploads,4)
})

test('an abandoned room aborts its fetch and closes even a late bitmap exactly once', async t => {
  const fetch = globalThis.fetch, bitmap = globalThis.createImageBitmap
  t.after(() => {
    globalThis.fetch = fetch
    if (bitmap) globalThis.createImageBitmap = bitmap
    else delete globalThis.createImageBitmap
  })
  const requests = [], closed = [], uploads = [], failures = []
  const settings = {...defaults}
  const gl = { isTexture: () => true, isContextLost: () => false, activeTexture() {}, bindTexture() {} }
  const r = new Renderer(gl,settings,(_,name) => failures.push(name))
  r.scene = r.requested = 'brick'
  r.relief = {}
  r.upload = map => uploads.push(map.name)
  r.buildRoom = () => {}
  let release, decoding
  const started = new Promise(resolve => { decoding = resolve })
  globalThis.fetch = async (url,{signal}) => {
    requests.push(signal)
    const name = url.pathname.split('/').pop()
    return {ok:name !== 'stove-wide.webp',blob:async () => name}
  }
  globalThis.createImageBitmap = async (name,options) => {
    assert.equal(options.imageOrientation,'flipY')
    if (name === 'steel-wide.webp') {
      decoding()
      await new Promise(resolve => { release = resolve })
    }
    return {name,close:() => closed.push(name)}
  }
  settings.scene = 'steel'
  const old = r.changeScene()
  await started
  settings.scene = 'stone'
  await r.changeScene()
  assert.ok(requests[0].aborted && requests[1].aborted)
  release()
  await old
  assert.equal(r.scene,'stone')
  assert.deepEqual(uploads,['stone.webp','stone-wide.webp'])
  assert.deepEqual(closed.sort(),['steel-wide.webp','steel.webp','stone-wide.webp','stone.webp'])
  settings.scene = 'stove'
  await r.changeScene()
  assert.deepEqual(failures,['stove'])
  assert.equal(r.scene,'stone')
  assert.equal(uploads.length,2)
  assert.equal(r.pendingImages,null)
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

test('loose coals have outward-facing caps and fit between the hearth and grate', () => {
  const {vertices,indices,parts} = buildGeometry()
  const {offset,count} = parts.at(-1)
  let crowns = 0
  const peak = v => vertices[v+4] === 0 && vertices[v+5] === 0
  for (let k = offset/2; k < offset/2+count; k+=3) {
    const a = indices[k]*6, b = indices[k+1]*6, c = indices[k+2]*6
    if (vertices[a+3] < 0) continue
    for (const v of [a,b,c]) {
      assert.ok(vertices[v+1] >= Math.fround(.08) && vertices[v+1] < .1665)
    }
    if (peak(a) || peak(b) || peak(c)) {
      const dx = vertices[b]-vertices[a], dz = vertices[b+2]-vertices[a+2]
      const normalY = dz*(vertices[c]-vertices[a])-dx*(vertices[c+2]-vertices[a+2])
      assert.ok(normalY > 0)
      crowns++
    }
  }
  assert.ok(crowns > 0)
})

test('the front feet of the grate touch the stone at the edge of the ash', () => {
  const {vertices,indices,parts} = buildGeometry()
  const {offset,count} = parts.at(-2)
  const lowest = [Infinity,Infinity]
  for (let k=offset/2; k<offset/2+count; k++) {
    const p = indices[k]*6
    if (vertices[p+2] < .38 || Math.abs(vertices[p]) < .45) continue
    const side = vertices[p] < 0 ? 0 : 1
    lowest[side] = Math.min(lowest[side],vertices[p+1])
  }
  for (const y of lowest) assert.ok(Math.abs(y-.081)<.001)
})

test('the rear bank of coals reaches each opening in the grate', () => {
  const {vertices,indices,parts} = buildGeometry()
  const {offset,count} = parts.at(-1)
  const seen = new Set()
  for (let k = offset/2; k < offset/2+count; k++) {
    const p = indices[k]*6
    if (vertices[p+3] < 0 || vertices[p+4] || vertices[p+5]) continue
    const x = vertices[p], y = vertices[p+1], z = vertices[p+2]
    if (z > -.1 || .5+(y-.5)/(1-z/3.1) < .17) continue
    const gap = Math.floor(x/.158)
    if (Math.abs(x-Math.round(x/.158)*.158) > .012) seen.add(gap)
  }
  for (let i=-3; i<3; i++) assert.ok(seen.has(i))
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
  f.update(f.logs[5].flight-.06,defaults)
  r.position(f)
  f.update(.09,defaults)
  r.position(f)
  r.emitSparks()
  const a = r.endpoints[5], pivot = r.source[5*4]
  assert.ok(r.particles.length >= 35)
  const axis = [a[4]-a[0],a[5]-a[1],a[6]-a[2]]
  const length2 = axis.reduce((v,n) => v+n*n,0)
  for (const spark of r.particles.slice(-35)) {
    const w = 1-spark.z/3.1
    const d = [spark.x*w-a[0],.5+(spark.y-.5)*w-a[1],spark.z-a[2]]
    const u = axis.reduce((v,n,i) => v+n*d[i],0)/length2
    assert.ok(Math.abs(u-pivot) <= .115001)
    assert.ok(d[1]-axis[1]*u < 0)
    const radius = Math.hypot(...d.map((v,i)=>v-axis[i]*u))
    assert.ok(Math.abs(radius-1.04*a[3]) < 1e-6)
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

test('a toss crosses the foreground, clears the grate and settles without stretching', () => {
  for (const seed of [.12,.8]) {
    const rest = [-.31,.39,-.06,.08,.21,.53,.12,.28]
    const length = a => Math.hypot(a[4]-a[0],a[5]-a[1],a[6]-a[2])
    const flight = .75
    for (let n=0; n<=60; n++) {
      const a = rest.slice()
      tossLog(a,{age:n/60,flight,seed},.1)
      assert.ok(Math.abs(length(a)-length(rest)) < 1e-7)
      if (n === 0) {
        assert.ok(a[2] > 1 && a[6] > 1)
        assert.ok(Math.max(a[1],a[5]) < 0)
        assert.equal(Math.sign(a[0]+a[4]),Math.sign(seed-.5))
      }
      if (n === 28) assert.ok(Math.min(a[1],a[5]) > .5)
      if (n === 45) a.forEach((v,i) => assert.ok(Math.abs(v-rest[i]) < 1e-7))
      if (n === 50) assert.ok(a[5] > rest[5] && a[1] >= rest[1])
      if (n >= 55) assert.deepEqual(a,rest)
    }
  }
})

test('same-side throws vary in angle and spin but finish at the fitted pose', () => {
  const rest = [-.31,.39,-.06,.08,.21,.53,.12,.28]
  const sample = (seed,age,flight = .76) => {
    const a = rest.slice()
    tossLog(a,{seed,age,flight},.1)
    return a
  }
  const a = sample(.64,.22), b = sample(.83,.22)
  assert.ok(a[0]+a[4] > 0 && b[0]+b[4] > 0)
  assert.ok(Math.abs((a[1]-a[5])-(b[1]-b[5])) > .04)
  assert.ok(Math.abs((a[2]-a[6])-(b[2]-b[6])) > .04)
  assert.ok(Math.abs(a[7]-b[7]) > .15)
  assert.deepEqual(sample(.64,.22),a)
  for (const seed of [.64,.83]) {
    assert.deepEqual(sample(seed,0,0),rest)
    assert.deepEqual(sample(seed,.93),rest)
  }
})

test('the first new piece can arrive from either side and land at different angles', () => {
  const throws = [[.39,.96,-1],[.64,.16,1]]
  const poses = throws.map(([seed,cut,side]) => {
    const r = new Renderer(null,defaults)
    const f = new Fire(undefined, () => .5)
    const values = [seed,cut]
    f.random = () => values.shift() ?? .5
    f.addLog()
    r.position(f)
    const a = r.endpoints[5]
    assert.equal(Math.sign(a[0]+a[4]),side)
    const log = f.logs[5]
    f.update(log.flight+.1599,defaults)
    r.position(f)
    const pose = a.slice()
    // The rebound ends at .16, while the log is still rolling into place.
    log.age = log.flight+.16
    r.position(f)
    assert.ok(a.every((v,i)=>Math.abs(v-pose[i])<.0001))
    log.age = log.flight+.38
    r.position(f)
    pose.set(a)
    log.age++
    r.position(f)
    assert.deepEqual(a,pose)
    const [x0,,z0,x1,,z1] = pile[5]
    const x = .5*(a[0]+a[4]-x0-x1), z = .5*(a[2]+a[6]-z0-z1)
    const angle = Math.atan2(a[6]-a[2],a[4]-a[0]) - Math.atan2(z1-z0,x1-x0)
    assert.ok(Math.hypot(x,z)<.31 && Math.abs(angle)<.63)
    for (const k of [0,4]) assert.ok(Math.abs(a[k])<=.54 && Math.abs(a[k+2])<=.304)
    return { x, angle }
  })
  assert.ok(Math.abs(poses[0].x-poses[1].x) > .035)
  assert.ok(Math.abs(poses[0].angle-poses[1].angle) > .1)
})

test('a rebound keeps its first contact if two supports trade places', () => {
  const r = new Renderer(null,defaults)
  const f = new Fire(undefined, () => .5)
  let pivot = .1
  const solver = r.sections.supports
  const fit = solver.fit.bind(solver)
  solver.fit = (...args) => {
    fit(...args)
    if (args[0] === r.endpoints[5]) solver.pivot = pivot
  }
  f.addLog()
  f.update(f.logs[5].flight-.04,defaults)
  r.position(f)
  assert.ok(r.tossing)
  f.update(.09,defaults)
  r.position(f)
  assert.ok(!r.tossing)
  const pose = r.endpoints[5].slice()
  pivot = .9
  r.position(f)
  assert.deepEqual(r.endpoints[5],pose)
  f.update(.12,defaults)
  r.position(f)
  assert.notDeepEqual(r.endpoints[5],pose)
})

test('a toss to the rear clears the front crosspiece and stays under the lintel', () => {
  const rest = [-.071,.295,-.306,.106,.531,.295,-.276,0]
  for (let frame=0;frame<=50;frame++) {
    const a = rest.slice()
    tossLog(a,{age:frame/50,flight:1,seed:.5},.1)
    for (let u=0;u<=1;u+=.125) {
      const y = a[1]+u*(a[5]-a[1]), z = a[2]+u*(a[6]-a[2])
      if (Math.abs(z-.12)<.1) assert.ok(y-a[3]>.47)
      assert.ok(.5+(y+a[3]-.5)/(1-z/3.1) < .87)
    }
  }
})

test('a level log can tip onto both ends of a sloping support', () => {
  const solver = new Supports()
  for (const side of [1,-1]) {
    const log = [-.3,0,0,.075,.3,0,0,0]
    const below = [-.26*side,.285,0,.08,.18*side,.5,0,0]
    solver.fit(log,[below],1,0)
    const gap = j => log[1] + j/20*(log[5]-log[1]) - solver.heights[j]
    assert.ok(Math.abs(gap(side > 0 ? 0 : 20)) < .002)
    assert.ok(Math.abs(gap(side > 0 ? 16 : 4)) < .002)
    for (let i = 0; i <= 20; i++) assert.ok(gap(i) >= -1e-6)
  }
})

test('after a fracture only the supported half stays elevated', () => {
  const pile = new Sections()
  const base = new Float32Array([-.45,.3,0,.09,-.27,.3,0,0])
  const beam = new Float32Array([-.45,.45,0,.07,.45,.32,0,0])
  pile.place(0,base,0,0,0,true)
  assert.equal(pile.place(1,beam,0,1,.21,true),2)
  assert.equal(pile.cuts[1],1)
  assert.equal(pile.place(1,beam,0,1,.68,true),3)
  const left = pile.axes[1], right = pile.axes[8]
  assert.ok(left[4] < right[0])
  assert.ok(left[1] > .4)
  assert.ok(right[1] < .26 && right[5] < .26)
  assert.ok(pile.cuts[1] > .3 && pile.cuts[1] < .7)
  pile.place(1,beam,0,1,0,true)
  assert.equal(pile.cuts[1],1)
  assert.equal(right[3],0)
})

test('each charred fragment loses length from both ends before settling', () => {
  const stack = new Sections()
  function measure(length) {
    const beam = new Float32Array([-.45,.27,.22,.035,.24,.28,-.15,0])
    stack.place(2,beam,0,0,1,true,length)
    return [stack.axes[2],stack.axes[9]].map(axis => ({
      x:axis[0]+axis[4], z:axis[2]+axis[6],
      size:Math.hypot(axis[4]-axis[0],axis[6]-axis[2])
    }))
  }
  const large = measure(1)
  const small = measure(.32)
  for (let i=0; i<2; i++) {
    assert.ok(Math.abs(large[i].x-small[i].x) < 1e-6)
    assert.ok(Math.abs(large[i].z-small[i].z) < 1e-6)
    assert.ok(Math.abs(.32*large[i].size-small[i].size) < 1e-6)
  }
})

test('the final charcoal shortens without emitting fresh gas or collapsing to a point', () => {
  const f = new Fire(undefined,() => .5)
  const r = new Renderer(null,defaults)
  const settings = {...defaults,mode:'realistic',speed:'10'}
  f.update(0,settings)
  f.update(f.remaining-44,settings)
  const sizes = [Infinity,Infinity]
  for (let j = 0; j < 44; j++) {
    r.position(f)
    assert.equal(f.logs[2].fuel,0)
    assert.equal(r.source[11],0)
    for (const [i,axis] of [r.sections.axes[2],r.sections.axes[9]].entries()) {
      const size = Math.hypot(axis[4]-axis[0],axis[6]-axis[2])
      assert.ok(size > 0 && size <= sizes[i]+.0002)
      assert.ok(axis.every(Number.isFinite))
      sizes[i] = size
    }
    f.update(1,settings)
  }
  assert.ok(sizes.every(x => x < .05))
  r.position(f)
  assert.equal(r.sections.axes[2][3],0)
  assert.equal(r.sections.axes[9][3],0)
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
  const settings = { ...defaults, mode: 'realistic', intensity: 100 }
  f.update(18*60,settings)
  r.position(f)
  const before = r.endpoints[4].slice()
  assert.equal(f.logs[1].left,0)
  f.addLog()
  f.update(f.logs[1].flight+.16,settings)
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

test('the two-channel curl map keeps both periodic wind derivatives', () => {
  const noise = Uint8Array.from({length: 256 * 256 * 4}, (_,i) =>
    ((i >>> 10) * 13 + (i >>> 2) * 7 + (i & 3) * 19) & 255)
  const wind = curlTexture(noise)
  assert.equal(wind.length,256 * 256 * 2)
  const sample = (x,y) => noise[4 * ((y & 255) * 256 + (x & 255))]
  const encode = delta => Math.min(255,Math.max(0,128 + 1.51 * delta)) | 0
  for (const y of [0,2,134,254,255]) for (const x of [0,1,79,253,255]) {
    const k = 2 * (y * 256 + x)
    assert.equal(wind[k],encode(sample(x,y+4)-sample(x,y-4)))
    assert.equal(wind[k+1],encode(sample(x-4,y)-sample(x+4,y)))
  }
})

test('air and shadows share ordered log axes with a fresh stop after the last visible section', () => {
  const {data,axes} = new Sections()
  const packed = new Float32Array(data.length)
  for (let i = 0; i < axes.length; i++) axes[i].set([i,1,2,.125,i+2,4,-2,.82])
  packObstacles(packed,data)
  for (let i = 0; i < axes.length; i++) {
    assert.deepEqual([...packed.slice(i*8,i*8+8)],[i,1,2,.125,2,3,-4,29])
  }
  for (const axis of axes) axis[3] = 0
  axes[1][3] = .001
  axes[2][3] = .125
  axes.at(-1)[3] = .0625
  packObstacles(packed,data)
  assert.deepEqual([...packed.slice(0,16)], [2,1,2,.125,2,3,-4,29,13,1,2,.0625,2,3,-4,29])
  assert.equal(packed[19],0)
  assert.equal(axes[2][4],4)
  data.fill(0)
  packObstacles(packed,data)
  assert.equal(packed[3],0)
})

test('the Quality pressure cycle is stable across the normalized Laplacian spectrum', () => {
  const weights = pressureWeights[2]
  assert.equal(weights.length,6)
  for (let i=0; i<=2000; i++) {
    const frequency = i/1000
    // The error of one spatial mode is multiplied by 1 - weight * lambda.
    // Bound intermediate growth as well as the final pressure residual.
    let error = 1
    for (const weight of weights) {
      error *= 1-weight*frequency
      assert.ok(Math.abs(error) <= 1)
    }
    if (frequency >= .452) assert.ok(Math.abs(error) < .0041)
    if (frequency <= .08) assert.ok(Math.abs(error-(1-.79*frequency)**8) < .008)
  }
})

test('each wind solve finishes with one gradient draw into the live velocity field', () => {
  const writes = [], weights = []
  const gl = new Proxy({
    bindFramebuffer(_,id) { writes.push(id) },
    uniform1f(name,value) { if (name==='relaxation') weights.push(value) }
  },{get(object,name) { return object[name] ?? (() => {}) }})
  const r = new Renderer(gl,defaults)
  r.flow = {fb:'a'}
  r.scratch = {fb:'b'}
  r.accelerate = {}
  r.project = {relaxation:'relaxation'}
  for (const [detail,sweeps] of [2,4,6].entries()) {
    writes.length = weights.length = 0
    r.detail = detail
    r.currents(1/60)
    assert.deepEqual(weights,[...pressureWeights[detail],0])
    assert.equal(writes.length,sweeps+2)
    assert.ok(writes.every((name,i) => name === (i%2 ? 'a':'b')))
    assert.equal(writes.at(-1),r.flow.fb)
  }
})

test('only cold gas sources need clearing before the first transport step', () => {
  let clears = 0
  const gl = new Proxy({
    FRAMEBUFFER_COMPLETE:1, checkFramebufferStatus:()=>1, clear() { clears++ }
  },{get:(o,k)=>o[k]??(()=>{})})
  for (const [detail] of grids.entries()) {
    clears = 0
    const source = gasVolume(gl,detail)
    assert.equal(clears,source.depth/4)
    const destination = gasVolume(gl,detail,false)
    assert.equal(clears,source.depth/4)
    assert.equal(destination.targets.length,source.targets.length)
    source.release()
    destination.release()
  }
})

test('each four-plane gas draw fits the same four sampled wind rows', () => {
  // Check the sample pairs used by the transport shader on every preset.
  const gl = new Proxy({FRAMEBUFFER_COMPLETE:1,checkFramebufferStatus:()=>1},{get:(o,k)=>o[k]??(()=>{})})
  for (const [detail,[,,rows]] of grids.entries()) {
    const gas = gasVolume(gl,detail)
    assert.equal(gas.depth%4,0)
    for (let i=0; i<gas.depth; i+=4) {
      const z = k=>rows*(k+.5)/gas.depth-.5
      const base = Math.floor(z(i))
      assert.equal(Math.floor(z(i+3))-base,2)
      assert.ok([0,1].includes(Math.floor(z(i+1))-base))
      assert.ok([1,2].includes(Math.floor(z(i+2))-base))
    }
    gas.release()
  }
})

test('wood vertices and gas use the same rolled frame for each broken end', () => {
  const sections = new Sections()
  const out = new Float32Array(14*16)
  sections.axes[0].set([-.33,.2,-.1,.09,.03,.28,.12,-.27])
  sections.axes[7].set([.03,.28,.12,.08,.36,.26,.05,.61])
  sectionFrames(out,sections.data)
  for (const i of [0,7]) {
    const a = sections.axes[i], k = i*16
    const x = a[4]-a[0], y = a[5]-a[1], z = a[6]-a[2]
    const length = Math.hypot(x,y,z), h = Math.hypot(x,z)
    const up = [-x*y/(h*length),h/length,-z*y/(h*length)]
    const side = [-z/h,0,x/h]
    for (const theta of [-.6,0,1.4,Math.PI]) {
      const local = [Math.sin(theta),-Math.cos(theta)]
      for (let d=0;d<3;d++) {
        const expected = up[d]*Math.sin(theta+a[7])-side[d]*Math.cos(theta+a[7])
        assert.ok(Math.abs(out[k+4+d]*local[0]+out[k+8+d]*local[1]-expected)<1e-6)
      }
    }
    assert.ok(Math.abs(out[k+7]-length)<1e-6)
    assert.ok(Math.abs(out[k+3]*length*length-1)<1e-6)
    assert.deepEqual(out.slice(k+12,k+16),a.slice(0,4))
  }
  sections.axes[7][3] = 0
  sectionFrames(out,sections.data)
  assert.equal(out[7*16+15],0)
  assert.ok(out.every(Number.isFinite))
})

test('each gas slice retains only sections within reach, including broken ends', () => {
  const logs = new Sections()
  logs.axes[0].set([-.3,.1,-.39,.08,.3,.1,-.29,0])
  logs.axes[5].set([-.3,.1,.31,.006,.3,.1,-.14,0])
  logs.axes[8].set([-.3,.1,.28,.005,.3,.1,.25,0])
  logs.axes[13].set([-.3,.1,.27,.06,.3,.1,.32,0])
  for (const depth of [16,24,32]) {
    const boxes = new Float32Array(4*depth), lists = new Int32Array(sliceWords*depth)
    sliceBatches(logs.data,depth,boxes,lists)
    for (let j=0; j<depth; j++) {
      const parts = []
      for (const list of lists.subarray(j*sliceWords,(j+1)*sliceWords)) {
        for (let word = list; word; word >>>= 4) parts.push((word & 15)-1)
      }
      const z = (j+.5)/depth-.5
      for (const [i,axis] of logs.axes.entries()) {
        const nearest = Math.max(Math.min(axis[2],axis[6]),Math.min(z,Math.max(axis[2],axis[6])))
        const reaches = axis[3] >= .006 && Math.abs(nearest-z)-axis[3] <= .116
        assert.equal(parts.includes(i),reaches)
        if (!reaches) continue
        const reach = axis[3]+.116
        // Test circles on the swept axis, including the spherical
        // ends. Only the part intersecting the plane needs a wake.
        for (let sample=0;sample<=128;sample++) {
          const u = sample/128
          const at = k=>axis[k]+u*(axis[k+4]-axis[k])
          const distance = at(2)-z
          if (Math.abs(distance)>reach) continue
          const span = Math.sqrt(reach*reach-distance*distance)
          assert.ok(boxes[j*4] < at(0)-span)
          assert.ok(boxes[j*4+1] < at(1)-span)
          assert.ok(boxes[j*4+2] > at(0)+span)
          assert.ok(boxes[j*4+3] > at(1)+span)
        }
      }
    }
  }
})

test('a sloped log narrows to just its supported end at the last affected slice', () => {
  const logs = new Sections()
  logs.axes[0].set([-.47,.25,-.31,.065,.48,.51,.23,0])
  const boxes = new Float32Array(128), lists = new Int32Array(32*sliceWords)
  sliceBatches(logs.data,32,boxes,lists)
  // The distant tip of the first log has no influence on the other end.
  assert.ok(boxes[28*4]>.25 && boxes[28*4+2]>.48)
  assert.ok(boxes[4*4+2]<-.05 && boxes[4*4]<-.47)
})

test('gas tiles cover the entire wake while skipping distant fragments', () => {
  const logs = new Sections()
  logs.axes[0].set([-.53,.13,-.17,.056,-.32,.21,.084,0])
  logs.axes[7].set([.28,.51,-.14,.043,.51,.77,.065,0])
  const lists = new Int32Array(24*sliceWords)
  sliceBatches(logs.data,24,new Float32Array(96),lists)
  const mid = 12*sliceWords
  assert.equal(lists[mid],1)
  assert.equal(lists[mid+6],0)
  assert.equal(lists[mid+24],0)
  assert.equal(lists[mid+30],8)
  for (let z=0;z<24;z++) {
    for (const i of [0,7]) {
      const axis = logs.axes[i]
      for (let step=0;step<=32;step++) {
        const at = k=>axis[k]+step/32*(axis[k+4]-axis[k])
        const r2 = (axis[3]+.116)**2-((z+.5)/24-.5-at(2))**2
        if (r2<0) continue
        for (let a=0;a<32;a++) {
          const x = at(0)+Math.sqrt(r2)*Math.cos(a*.19635)
          const y = at(1)+Math.sqrt(r2)*Math.sin(a*.19635)
          if (Math.abs(x)>=.69 || y>=.81) continue
          const col = Math.floor(2.8*x+2), row = Math.max(0,Math.min(3,Math.floor(y*5)))
          const word = lists[z*sliceWords+row*8+col*2]
          assert.ok((word&15)===i+1 || (word>>4)===i+1)
        }
      }
    }
  }
})

test('a full gas slice keeps all fourteen indices in order and clears stale entries', () => {
  const logs = new Sections()
  const boxes = new Float32Array(96), lists = new Int32Array(24*sliceWords)
  for (const axis of logs.axes) axis.set([-.6,.2,-.12,.075,.64,.8,.05,0])
  sliceBatches(logs.data,24,boxes,lists)
  for (let tile=0;tile<16;tile++) {
    assert.equal(lists[12*sliceWords+tile*2],0x7654321)
    assert.equal(lists[12*sliceWords+tile*2+1],0xedcba98)
  }
  assert.equal(boxes[48],Math.fround(-.69))
  assert.equal(boxes[50],Math.fround(.69))
  assert.equal(boxes[51],Math.fround(.81))
  logs.data.fill(0)
  sliceBatches(logs.data,24,boxes,lists)
  assert.ok(lists.every(word => word === 0))
  for (let j=0; j<boxes.length; j+=4) {
    assert.ok(boxes[j] > boxes[j+2] && boxes[j+1] > boxes[j+3])
  }
})

test('lighting grows at most once per zoom gesture and keeps the 8:5 sampling grid', () => {
  const gl = new Proxy({FRAMEBUFFER_COMPLETE: 1, checkFramebufferStatus: () => 1}, {
    get(object,name) { return object[name] ?? (() => {}) }
  })
  const settings = { ...defaults, scene: 'brick' }
  const r = new Renderer(gl,settings)
  for (const [quality,w,h] of [['performance',384,240],['balanced',576,360],['quality',832,520]]) {
    settings.quality = quality
    gl.drawingBufferHeight = 1.5*h
    gl.drawingBufferWidth = Math.round(gl.drawingBufferHeight*16/9)
    const allocations = new Set()
    for (const zoom of [100,140,170,200,245,450,100]) {
      settings.zoom = zoom
      r.resize()
      allocations.add(r.layers)
      assert.ok(r.layers.width <= w*1.5)
      assert.equal(r.layers.width*5,r.layers.height*8)
      assert.equal(r.rayHeight%5,0)
      assert.ok(r.rayHeight <= r.layers.height)
      assert.ok(r.rayHeight >= Math.min(1.5*h,gl.drawingBufferHeight/r.lens[1]))
      assert.equal(r.coverage,r.rayHeight/r.layers.height)
      if (quality !== 'quality') {
        const scale = zoom === 100 ? 1 : zoom === 140 ? 1.25 : 1.5
        assert.equal(r.rayHeight,h*scale)
      }
    }
    assert.equal(allocations.size,2)
  }
})

test('Quality reduces the ray budget under pixel pressure without resizing the gas or tracers', () => {
  const gl = new Proxy({FRAMEBUFFER_COMPLETE:1,checkFramebufferStatus:()=>1}, {
    get(object,name) { return object[name] ?? (() => {}) }
  })
  const settings = {...defaults,scene:'brick',quality:'quality',zoom:162}
  const r = new Renderer(gl,settings)
  function render(w,h) {
    gl.drawingBufferWidth = w
    gl.drawingBufferHeight = h
    r.resize()
    return r.rayHeight
  }
  assert.equal(render(2868,1320),780)
  const {gas,current} = r
  assert.equal(render(1434,660),600)
  settings.zoom = 100
  assert.equal(render(1434,660),400)
  assert.equal(render(1320,600),400)
  assert.equal(r.layers.height,520)
  assert.equal(render(660,1434),655)
  assert.equal(r.gas,gas)
  assert.equal(r.current,current)
})

test('wide campsite rays track display pixels without resizing the simulation', () => {
  const gl = new Proxy({FRAMEBUFFER_COMPLETE:1,checkFramebufferStatus:()=>1}, {
    get(object,name) { return object[name] ?? (() => {}) }
  })
  for (const quality of ['balanced','quality']) {
    const settings = {...defaults,scene:'evergreen',quality}
    const r = new Renderer(gl,settings)
    gl.drawingBufferWidth = 1920
    gl.drawingBufferHeight = 1080
    r.resize()
    const {gas,current,rayHeight} = r
    assert.ok(rayHeight>=1080/r.lens[1] && rayHeight<500)
    gl.drawingBufferWidth = 960
    gl.drawingBufferHeight = 540
    r.resize()
    assert.ok(r.rayHeight>=540/r.lens[1] && r.rayHeight<360)
    assert.equal(r.gas,gas)
    assert.equal(r.current,current)
  }
})

test('a cropped ray pass preserves filter taps, including the clamped boundary', () => {
  const glare = {width:384,height:240}
  const out = new Int32Array(4)
  for (const x of [-1.9,-.63,.05,.45,1.2]) {
    for (const y of [-.5,.17,.8,1.1]) {
      const lens = [.36,.54,x,y]
      rayWindow(out,lens,864,540,glare)
      for (let i=0;i<2;i++) {
        const size = i ? 540 : 864
        const start = i ? y : .5+x*.625
        const end = start + (i ? .54 : .36*.625)
        const lo = Math.max(0,Math.min(size-1,Math.floor(start*size)-54))
        const hi = Math.min(size,Math.max(1,Math.ceil(end*size)+54))
        assert.ok(out[i]>=0 && out[i]<=lo)
        assert.ok(out[i]+out[i+2]>=hi && out[i]+out[i+2]<=size)
      }
    }
  }
  rayWindow(out,[1.6,1,-.8,0],864,540,glare)
  assert.deepEqual([...out],[0,0,864,540])
})

test('the camera stays inside the room from portrait through ultrawide', () => {
  const gl = {}
  const settings = { ...defaults, aa:'off' }
  const r = new Renderer(gl,settings)
  r.quality = settings.quality
  r.layers = {width:864,height:540}
  r.detail = 1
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
        assert.ok(r.coverage >= 2/3 && r.coverage <= 1)
        assert.ok(Number.isInteger(6 * r.coverage))
        if (frameX === 0) assert.ok(Math.abs(u) < .0001)
        if (frameY === 100) assert.ok(Math.abs(v + y * unit - 1) < .0001)
      }
    }
  }
})

test('the MSAA window clips to the viewport and leaves close views intact', () => {
  const box = new Int32Array(4)
  const crop = lens => hearthWindow(box,lens,1920,1080,[])
  assert.equal(crop([3.2,2,-1.6,-.5]),true)
  assert.deepEqual([...box.slice(0,2)],[568,268])
  assert.ok(box[2] >= 1352 && box[2] <= 1353 && box[3] === 542)
  assert.equal(crop([1.28,.5,-.64,0]),false)
  assert.deepEqual([...box],[0,0,1920,1080])
  assert.equal(crop([.5,1,-1,-.5]),true)
  assert.ok(box[0] >= 1341 && box[0] <= 1342)
  assert.deepEqual([...box.slice(1)],[538,1920,1080])
  assert.equal(crop([1,1,1,1.1]),true)
  assert.deepEqual([...box],[0,0,0,0])
})

test('the MSAA window follows each end of falling and split wood', () => {
  const lens = [2,1,-1,0]
  const box = new Int32Array(4)
  const low = [-.59,.52,.16,.09,.06,.34,.07,0]
  const high = [.1,.36,.21,.09,.62,.74,.27,0]
  const hidden = [.45,.98,0,0,.97,1,0,0]
  hearthWindow(box,lens,2000,1000,[low,high,hidden])
  assert.ok(box[0] < 200 && box[2] > 1860)
  assert.ok(box[3] > 930 && box[3] < 980)
  high[5] = 1.11
  hearthWindow(box,lens,2000,1000,[low,high])
  assert.equal(box[3],1000)
  low[3] = high[3] = 0
  hearthWindow(box,lens,2000,1000,[low,high])
  assert.deepEqual([...box],[348,0,1652,502])
})

test('the grate, coal bed and largest split billets fit the multisampled area', () => {
  const {vertices,indices,parts} = buildGeometry()
  for (const [i,part] of parts.entries()) {
    for (let k=part.offset/2; k<part.offset/2+part.count; k++) {
      const p = indices[k]*6
      const x = vertices[p], y = vertices[p+1], z = vertices[p+2]
      if (i < pile.length) {
        const cut = Math.fround(fractureU[i])
        const u = vertices[p+3] > cut ? (x-cut)/(1-cut) : x/cut
        assert.ok(u >= -.112 && u <= 1.112)
        assert.ok(Math.hypot(y,z) < 1.151)
      } else {
        const w = 1-z/3.1
        const edge = Math.max(0,Math.min(1,5*(vertices[p+5]-.8)))
        const lift = vertices[p+3] < -.5 ? .016*(1-edge*edge*(3-2*edge)) : 0
        assert.ok(Math.abs(x/w) < .65)
        assert.ok(.5+(y-.5-.58*lift)/w > 0)
        assert.ok(.5+(y-.5+.42*lift)/w < .5)
      }
    }
  }
  // Include both signs of roll, bark relief and the two axial offsets.
  const reach = Math.hypot(1.151*1.153,.13+.14*1.151)
  assert.ok(reach <= 1.37)
  for (const [x,y,z,a,b,c,r] of pile) {
    const radius = 1.08*r
    const w = 1-(Math.max(z,c)+.112*Math.abs(c-z)+reach*radius)/3.1
    const maxX = Math.max(Math.abs(x),Math.abs(a))+.0215+.112*(a-x)+reach*radius
    assert.ok(maxX/w < .8)
    const slope = Math.max(.04,1.1*(Math.abs(b-y)+.0215+.034))
    const minY = .191+(.87-reach)*radius-.112*slope
    assert.ok(.5+(minY-.5)/w > 0)
  }
  for (const room of Object.values(rooms)) {
    assert.ok((room.floor-room.top)/room.unit <= 1)
  }
})

test('MSAA uses a common supported color and depth sample count', () => {
  const query = (color,depth) => sampleCount({
    RGBA8: 1, DEPTH_COMPONENT16: 2,
    getInternalformatParameter: (_,format) => new Int32Array(format === 1 ? color : depth)
  })
  assert.equal(query([8,4,2],[4,2]),4)
  assert.equal(query([8,4,2],[2]),2)
  assert.equal(query([4],[2]),0)
  assert.equal(query([],[]),0)
})

test('automatic edge smoothing respects the resolution budget and explicit preferences', () => {
  const tv = 1920*1080
  assert.equal(smoothingMode({...defaults,scene:'brick'},tv,4),'msaa')
  assert.equal(smoothingMode({...defaults,scene:'evergreen'},tv,4),'fxaa')
  assert.equal(smoothingMode(defaults,tv,0),'fxaa')
  assert.equal(smoothingMode(defaults,4*tv,4),'off')
  assert.equal(smoothingMode({...defaults,quality:'quality'},2868*1320,0),'off')
  assert.equal(smoothingMode({...defaults,quality:'performance'},tv,4),'off')
  assert.equal(smoothingMode(defaults,tv,4,true),'off')
  assert.equal(smoothingMode({...defaults,aa:'fxaa'},4*tv,4,true),'fxaa')
  assert.equal(smoothingMode({...defaults,aa:'msaa'},tv,4,true),'msaa')
  assert.equal(smoothingMode({...defaults,aa:'off'},tv,4),'off')
  assert.equal(smoothingMode({...defaults,aa:'fxaa'},tv,4),'fxaa')
  assert.equal(smoothingMode({...defaults,aa:'msaa'},4*tv,4),'msaa')
  assert.equal(smoothingMode({...defaults,aa:'msaa'},tv,0),'fxaa')
})

test('camera and grid uniforms refresh on demand even when a pass sat out a scene', () => {
  const writes = []
  const gl = new Proxy({
    FRAMEBUFFER_COMPLETE:1, drawingBufferWidth:1280, drawingBufferHeight:720,
    checkFramebufferStatus: () => 1,
    uniform4fv: (key,value) => writes.push([key,...value]),
    uniform1i: (key,value) => writes.push([key,value]),
    uniform3fv: (key,value) => writes.push([key,...value])
  },{get(object,name) { return object[name] ?? (() => {}) }})
  const settings = {...defaults,aa:'off'}
  const r = new Renderer(gl,settings)
  const pass = {lens:'view',openSky:'sky',detail:'level',cells:'grid',env:'time'}
  function draw(program = pass) {
    r.resize()
    writes.length = 0
    r.use(program)
    return writes.map(row=>row[0])
  }
  r.scene = 'brick'
  assert.deepEqual(draw(),['time','view','sky','level','grid'])
  assert.deepEqual(draw(),['time'])
  for (const [key,value] of [['zoom',190],['frameX',18],['frameY',46]]) {
    settings[key] = value
    assert.deepEqual(draw(),['time','view','sky'])
    assert.deepEqual(writes[1].slice(1),Array.from(r.lens))
  }
  gl.drawingBufferWidth = 980
  assert.deepEqual(draw(),['time','view','sky'])
  r.scene = 'evergreen'
  settings.quality = 'quality'
  draw({lens:'other'})
  assert.deepEqual(draw(),['time','view','sky','level','grid'])
  assert.equal(writes[2][1],true)
  assert.equal(writes[3][1],2)
  assert.deepEqual(draw(),['time'])
})

test('empty slots no longer fit supports and clear both pieces after a split', () => {
  const r = new Renderer(null,defaults)
  const fire = new Fire(undefined,()=>.5)
  fire.logs[1].settle = .76
  r.position(fire)
  assert.ok(r.sections.axes[8][3] > 0)
  for (const log of fire.logs) log.visibility = 0
  r.sections.supports.fit = () => assert.fail('empty slot fitted')
  r.position(fire)
  assert.ok(r.sections.axes.every(a=>a[3] === 0))
  assert.ok(r.sections.cuts.every(u=>u === 1))
  assert.ok(r.endpoints.every((a,i)=>a[3] === 0 && r.source[i*4+3] === 0))
})

test('switching anti-aliasing releases attachments and reuses the fire simulation', () => {
  const buffers = new Set()
  const deleted = new Set()
  let rejectMSAA = false
  const gl = new Proxy({
    FRAMEBUFFER_COMPLETE: 1, drawingBufferWidth:1920, drawingBufferHeight:1080,
    createFramebuffer: () => ({}),
    createTexture: () => ({}),
    deleteTexture(tex) { assert.ok(!deleted.has(tex)); deleted.add(tex) },
    createRenderbuffer() {
      const buffer = {}
      buffers.add(buffer)
      return buffer
    },
    deleteRenderbuffer(buffer) { assert.ok(buffers.delete(buffer)) },
    checkFramebufferStatus: () => rejectMSAA && buffers.size === 2 ? 0 : 1
  }, { get(object,name) { return object[name] ?? (() => {}) } })
  const settings = {...defaults,scene:'brick'}
  const r = new Renderer(gl,settings)
  r.samples = 4
  r.resize()
  const original = r.gas
  const pixels = r.surface.tex
  const resolve = r.surface.resolve
  assert.equal(buffers.size,2)
  assert.ok(r.surface.resolve)
  r.pixelCeiling = 3840*2160
  r.resize()
  assert.equal(buffers.size,1)
  assert.equal(r.smoothing,'off')
  assert.equal(r.surface.fb,resolve)
  assert.equal(r.surface.tex,pixels)
  assert.ok(!r.color)
  settings.aa = 'fxaa'
  r.resize()
  assert.ok(r.color)
  settings.aa = 'off'
  r.resize()
  assert.equal(buffers.size,1)
  assert.equal(r.color,null)
  settings.aa = 'msaa'
  r.resize()
  assert.equal(buffers.size,2)
  assert.equal(r.gas,original)
  assert.equal(r.surface.tex,pixels)
  assert.ok(!deleted.has(pixels))
  settings.aa = 'off'
  r.resize()
  rejectMSAA = true
  settings.aa = 'msaa'
  r.resize()
  assert.equal(r.smoothing,'fxaa')
  assert.equal(r.surface.tex,pixels)
  assert.equal(buffers.size,1)
  assert.ok(!deleted.has(pixels))
  gl.drawingBufferWidth = 1536
  r.resize()
  assert.notEqual(r.surface.tex,pixels)
  assert.ok(deleted.has(pixels))
  r.surface.release()
  assert.equal(buffers.size,0)
})

test('Evergreen reuses the MSAA mask and falls back to plain depth if it cannot attach', () => {
  let failPacked = false, packed = false, attempts = 0, live = 0
  const gl = new Proxy({
    drawingBufferWidth:1920, drawingBufferHeight:1080,
    FRAMEBUFFER_COMPLETE:1, DEPTH24_STENCIL8:2, DEPTH_COMPONENT16:3,
    createFramebuffer() { return {} },
    createRenderbuffer() {
      live++
      return {}
    },
    deleteRenderbuffer() { live-- },
    renderbufferStorageMultisample(target,count,format) {
      packed = format === this.DEPTH24_STENCIL8
      if (packed) attempts++
    },
    checkFramebufferStatus() { return failPacked && packed ? 0 : 1 }
  },{get(object,name) { return object[name] ?? (() => {}) }})
  const settings = {...defaults,aa:'msaa'}
  const r = new Renderer(gl,settings)
  r.scene = 'evergreen'
  r.samples = 4
  r.stencilSamples = true
  r.resize()
  assert.equal(r.surface.stencil,true)
  assert.equal(live,2)
  const surface = r.surface
  r.resize()
  assert.equal(r.surface,surface)
  r.scene = 'brick'
  r.resize()
  assert.equal(r.surface.stencil,false)
  assert.equal(live,2)
  failPacked = true
  r.scene = 'evergreen'
  r.resize()
  assert.equal(r.surface.stencil,false)
  assert.equal(r.smoothing,'4× MSAA')
  assert.equal(live,2)
  r.resize()
  assert.equal(attempts,2)
  r.surface.release()
  assert.equal(live,0)
})

test('gas rounding advances once per transport step across all depth batches', () => {
  const values = []
  const gl = new Proxy({
    uniform1f(name,value) {
      if (name === 'phase') values.push(value)
    }
  },{get(object,name) { return object[name] ?? (() => {}) }})
  const r = new Renderer(gl,defaults)
  r.volume = {phase:'phase'}
  r.gas = r.fresh = {width:160,height:112,depth:24,targets:[1,2,3,4,5,6]}
  r.warm = false
  r.transport(0)
  assert.equal(values.length,0)
  r.transport(.08)
  assert.equal(values.length,2)
  for (let i=2; i<144; i++) r.transport(1/144)
  assert.equal(values.length,144)
  assert.ok(values.every(x => x >= 0 && x < 1))
  // Small fractions must make progress over time, including at high refresh.
  for (const drop of [.1,.2,.4,.75]) {
    const lost = values.filter(x => x < drop).length
    assert.ok(Math.abs(lost - drop*values.length) < 2)
  }
})

test('moving coals use fresh history on restart or scene change and stay still on pause', () => {
  const calls = []
  const gl = {
    TEXTURE30:30, TEXTURE0:0,
    bindFramebuffer(_,fb) { this.fb = fb },
    viewport() {}, uniform1f() {},
    uniform1i(_,reset) { this.reset = reset },
    activeTexture(slot) { this.slot = slot },
    bindTexture(_,tex) { this.tex = tex },
    drawArrays() { calls.push([this.fb,this.tex,this.reset]) }
  }
  const r = new Renderer(gl,defaults)
  r.scene = 'brick'
  r.use = () => {}
  r.coalLight = {}
  r.bedPhase = 0
  r.liveBed = {fb:1,tex:'a'}
  r.nextBed = {fb:2,tex:'b'}
  gl.tex = 'a'
  r.lightCoals(0)
  const phase = r.bedPhase
  r.lightCoals(0)
  assert.equal(r.bedPhase,phase)
  r.lightCoals(1/60)
  r.scene = 'evergreen'
  r.lightCoals(0)
  r.event('restart',1,0,2)
  r.lightCoals(1/60)
  assert.deepEqual(calls,[[2,'a',true],[1,'b',false],[2,'a',true],[1,'b',true]])
  assert.equal(gl.tex,r.liveBed.tex)
  assert.equal(gl.slot,gl.TEXTURE0)
})

test('one missed refresh on a TV still needs only one tracer step', () => {
  const steps = []
  const gl = new Proxy({
    uniform1f(key,value) { if (key === 'step') steps.push(value) }
  },{get(object,name) { return object[name] ?? (()=>{}) }})
  const r = new Renderer(gl,defaults)
  r.warm = false
  r.activity = r.current = r.next = r.occupied = {}
  r.currents = r.transport = () => {}
  r.plume = {dt:'step'}
  r.simulate(1/60)
  r.simulate(2/60)
  r.simulate(3/60)
  assert.deepEqual(steps,[1/60,2/60,.025])
})

test('a paused resize rebinds the tracer texture without stepping the gas', () => {
  const bindings = []
  const gl = {TEXTURE_2D:3553,bindTexture: (...args) => bindings.push(args)}
  const r = new Renderer(gl,defaults)
  r.current = {tex:{}}
  r.warm = false
  r.simulate(0)
  assert.deepEqual(bindings,[[gl.TEXTURE_2D,r.current.tex]])
})

test('a close crop skips room lighting only past the full width of the arch blend', () => {
  const plate = [0,0,1,.83]
  const lens = [.92,.70,-.45,.08]
  assert.ok(insideOpening(lens,plate,.94,'brick'))
  // The highest visible corners must clear the curved lintel.
  assert.equal(insideOpening([.92,.79,-.45,.08],plate,.94,'brick'),false)
  assert.ok(insideOpening([.92,.79,-.45,.08],plate,.94,'stone'))
  assert.equal(insideOpening([.92,.70,-.45,.051],plate,.94,'brick'),false)
  for (const left of [-.78,-.14]) {
    assert.equal(insideOpening([.92,.70,left,.08],plate,.94,'brick'),false)
  }
})

test('changing simulation detail releases all gas projection textures', () => {
  const textures = new Set(), attachments = []
  const gl = new Proxy({
    FRAMEBUFFER_COMPLETE:1, COLOR_ATTACHMENT0:10, COLOR_ATTACHMENT1:11, COLOR_ATTACHMENT2:12, COLOR_ATTACHMENT3:13,
    drawingBufferWidth:1280, drawingBufferHeight:720,
    checkFramebufferStatus: () => 1,
    createTexture() {
      const tex = {}
      textures.add(tex)
      return tex
    },
    deleteTexture(tex) { assert.ok(textures.delete(tex)) },
    framebufferTexture2D(_,slot,type,tex) { attachments.push([slot,tex]) }
  },{get(object,name) { return object[name] ?? (() => {}) }})
  const settings = {...defaults,aa:'off'}
  const r = new Renderer(gl,settings)
  r.resize()
  const count = textures.size
  for (const quality of ['performance','quality','balanced']) {
    const maps = attachments.slice(-4)
    assert.deepEqual(maps.map(([slot])=>slot),[10,11,12,13])
    settings.quality = quality
    r.resize()
    assert.ok(maps.every(([,map]) => !textures.has(map)))
    assert.equal(textures.size,count)
    assert.equal(r.activity.width*2,r.gas.width)
    assert.equal(r.activity.height*2,r.gas.height)
  }
})

test('thicker refills last longer and a new cut changes length around a fixed midpoint', () => {
  function refill(seed, cut) {
    const f = new Fire(undefined, () => .5)
    const r = new Renderer(null,defaults)
    const choices = [seed,cut]
    f.random = () => choices.shift() ?? .5
    f.update(0,{mode:'realistic'})
    assert.ok(f.addLog())
    // The flight time depends on the cut. Compare both logs a quarter
    // of a second after their own impact so the fuel age is identical.
    f.update(f.logs[5].flight+.25,{mode:'realistic'})
    // Isolate the saw cut on a bare grate. Different lengths can now
    // find different resting places when there is a pile underneath.
    for (let i=0;i<5;i++) f.logs[i].visibility = 0
    r.position(f)
    const a = r.endpoints[5]
    assert.equal(f.remaining,Math.max(...f.logs.map(log => log.left)) / f.rate)
    return {length:Math.hypot(a[4]-a[0],a[6]-a[2]), radius:a[3],
      x:a[0]+a[4], z:a[2]+a[6], life:f.logs[5].life}
  }
  const thin = refill(.01,.01), thick = refill(.99,.01), long = refill(.99,.99)
  assert.ok(thick.radius > thin.radius && thick.life > thin.life)
  assert.ok(long.length > thick.length)
  assert.equal(long.radius,thick.radius)
  assert.ok(Math.abs(long.x-thick.x) < 1e-6 && Math.abs(long.z-thick.z) < 1e-6)
})

test('a quality switch copies the active flame and samples every new gas layer once', () => {
  const centers = [], copies = [], retired = new Set()
  let draws = 0
  const gl = new Proxy({
    FRAMEBUFFER_COMPLETE:1, drawingBufferWidth:1920, drawingBufferHeight:1080,
    checkFramebufferStatus: () => 1,
    createTexture: () => ({}),
    createFramebuffer: () => ({}),
    blitFramebuffer(...args) { copies.push(args.slice(0,8)) },
    uniform4f(_, ...values) { centers.push(...values) },
    drawArrays() { draws++ },
    deleteTexture(t) { retired.add(t) }
  }, { get(object,name) { return object[name] ?? (() => {}) } })
  const settings = {...defaults,aa:'off'}
  const r = new Renderer(gl,settings)
  r.resample = {}
  r.resize()
  r.warm = false
  const tracer = r.current.tex, gas = r.gas.tex
  settings.quality = 'quality'
  r.resize()
  r.resize()
  assert.deepEqual(copies,[[0,0,576,360,0,0,832,520]])
  assert.equal(draws,8)
  assert.deepEqual(centers,Array.from({length:32},(_,i) => (i+.5)/32))
  assert.ok(retired.has(tracer) && retired.has(gas))
  assert.ok(!retired.has(r.current.tex) && !retired.has(r.gas.tex))
  assert.ok(!r.warm && r.transferred)
})
