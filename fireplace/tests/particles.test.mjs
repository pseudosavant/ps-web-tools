import test from 'node:test'
import assert from 'node:assert/strict'
import { hotPatch, particleVertices, particleBuffer, queueBurst, emitSparks, stepParticles, drawSparks } from '../particles.js'

function scene() {
  return {
    source: new Float32Array([0,.26,.05,1]),
    endpoints: [[-.3,.31,-.27,.08, .3,.34,-.18,1]],
    settings: {brightness: 100}, time: 0, nextSpark: 1000,
    particles: [], bursts: [], vertices: particleVertices()
  }
}

const normal = {air: .55, fire: 1, fade: 1}

test('sparks favor exposed hot wood over a colder face or an insulating ash layer', () => {
  const burn = {width: 48, height: 112, data: new Uint8Array(48*112*4)}
  const values = [.1,0,.4,.5,.8,1]
  const hot = (16+6)*48+24, covered = (16+8)*48+28
  burn.data.set([191,90,0,192],hot*4)
  burn.data.set([230,90,255,192],covered*4)
  let n = 0
  const choose = () => hotPatch(burn,1,7,.5,.2,()=>values[n++%values.length])
  assert.equal(choose().u,.5)
  burn.data[covered*4+2] = 0
  assert.equal(choose().u,.6)
})

test('pop sparks follow the radius and tilt of the emitting log in 3D', () => {
  const r = scene()
  r.burn = {width:48,height:16,data:new Uint8Array(48*16*4).fill(128)}
  queueBurst(r,'pop',1,0,0)
  emitSparks(r)
  assert.ok(r.particles.length > 0)
  const a = r.endpoints[0]
  const axis = a.slice(4,7).map((v,i) => v-a[i])
  for (const p of r.particles) {
    const w = 1-p.z/3.1
    const d = [p.x*w-a[0],.5+(p.y-.5)*w-a[1],p.z-a[2]]
    const t = d.reduce((s,v,i) => s+v*axis[i],0)/Math.hypot(...axis)**2
    const radius = Math.hypot(...d.map((v,i)=>v-t*axis[i]))
    assert.ok(Math.abs(radius-1.04*a[3]) < 1e-6)
  }
})

test('one pop shares a hot patch and follows the actual worn radius', () => {
  const r = scene()
  r.burn = {width:48,height:16,data:new Uint8Array(48*16*4).fill(255)}
  r.profiles = new Uint8Array(48*16*2)
  for (let k = 0; k < r.profiles.length; k+=2) r.profiles[k] = 153
  queueBurst(r,'pop',1,0,0)
  emitSparks(r)
  assert.equal(r.particles.length,7)
  const a = r.endpoints[0], axis = a.slice(4,7).map((v,i) => v-a[i])
  const offsets = r.particles.map(p => {
    const w = 1-p.z/3.1
    const d = [p.x*w-a[0],.5+(p.y-.5)*w-a[1],p.z-a[2]]
    const u = d.reduce((sum,v,i) => sum+v*axis[i],0)/Math.hypot(...axis)**2
    const outward = d.map((v,i) => v-u*axis[i])
    const expected = a[3]*(.75*(1.024-.09)+.035)
    assert.ok(Math.abs(Math.hypot(...outward)-expected) < 1e-6)
    return u
  })
  assert.ok(Math.max(...offsets)-Math.min(...offsets) <= .018001)
})

function rearImpact(t, seed) {
  t.mock.method(Math, 'random', () => {
    seed = (Math.imul(seed,1664525) + 1013904223) >>> 0
    return seed / 4294967296
  })
  const r = scene()
  queueBurst(r,'log',.85,0,0)
  emitSparks(r)
  return r
}

test('a rear log releases sparks at its depth, with a brief impact flare', t => {
  const r = rearImpact(t,831)
  assert.equal(r.particles.length,35)
  assert.ok(r.particles.every(p => p.z < 0 && p.z > -.27 && p.flash > 0))
  const spark = r.particles[0]
  const {z,flash} = spark
  for (let i = 0; i < 10; i++) {
    r.time += .01
    stepParticles(r,.01,normal)
  }
  assert.ok(spark.flash < .2 * flash)
  assert.ok(Math.abs(spark.z - z) < .05)
  assert.ok(r.vertices.every(Number.isFinite))
  const before = r.vertices.slice()
  stepParticles(r,0,normal)
  assert.deepEqual(r.vertices,before)
  stepParticles(r,0,{...normal,fade:0})
  assert.ok(before[8] > 0)
  assert.equal(r.vertices[8],0)
})

test('a glancing impact redirects upward motion toward the viewer without jumping in depth', t => {
  const r = rearImpact(t,832)
  const spark = r.particles[0]
  const { z, vy, vz, flash } = spark
  for (let i = 0; i < 10; i++) {
    const before = spark.z
    r.time += .01
    stepParticles(r,.01,normal)
    if (!i) {
      assert.ok(spark.vy < vy && spark.vz > vz)
    }
    assert.ok(spark.z > before && spark.z - before < .007)
    assert.ok(spark.z < 0)
  }
  // This launch travels farther than a slow rebound in the first 100 ms.
  assert.ok(spark.z - z > .05)
  assert.ok(spark.flash < .2 * flash)
})

function trail(hz, air) {
  const r = scene()
  r.particles.push({x: -.14, y: .39, z: .13, life: 1, max: 1, phase: .9, size: .0006,
    weight: 0, vx: .15, vy: .19, vz: .2, shutter: .08})
  for (let i = 0; i < hz / 2; i++) {
    r.time += 1 / hz
    stepParticles(r,1 / hz,{...normal,air})
  }
  return r.vertices
}

test('the draft lifts wisps and their bent paths persist across frame rates', () => {
  const slow = trail(30,1)
  const fast = trail(120,1)
  assert.ok(slow[1] > trail(30,0)[1] + .04)
  assert.ok(slow[5] < 0)
  assert.ok(Math.abs(slow[6]) > .0001)
  assert.ok(Math.abs(slow[7]) > .0001)
  for (let i = 0; i < 8; i++) assert.ok(Math.abs(slow[i]-fast[i]) < .003)
})

test('repeated bursts stay bounded, die away and clear on restart', () => {
  const r = scene()
  for (let i = 0; i < 100; i++) queueBurst(r,'collapse',1,0,0)
  emitSparks(r)
  assert.equal(stepParticles(r,.01,normal),r.vertices.length)
  for (let i = 0; i < 30; i++) stepParticles(r,.1,normal)
  assert.equal(r.particles.length,0)
  queueBurst(r,'stoke',1,0,0)
  emitSparks(r)
  queueBurst(r,'log',1,0,0)
  queueBurst(r,'restart',1,0,0)
  assert.equal(r.particles.length,0)
  assert.equal(r.bursts.length,0)
  assert.equal(r.warm,true)
})

test('Noir limits spark highlights independently of Flame Noir', () => {
  const r = scene()
  const modes = []
  r.gl = new Proxy({
    drawingBufferHeight: 1080,
    uniform1i(location,value) { if (location === 'mono') modes.push(value) }
  },{get: (object,key) => object[key] ?? (() => {})})
  r.sparks = {monochrome:'mono'}
  r.points = {}
  r.use = () => {}
  queueBurst(r,'log',.85,0,0)
  emitSparks(r)
  for (const look of ['noir','flame-noir','natural','noir']) {
    r.settings.look = look
    drawSparks(r,0,normal)
  }
  assert.deepEqual(modes,[1,2,0,1])
})

test('each live particle uses one quad in a single instanced draw', () => {
  const r = scene()
  const attributes = [], draws = []
  let uploaded = 0
  r.gl = new Proxy({
    drawingBufferHeight: 2160, TRIANGLE_STRIP: 5,
    vertexAttribPointer(i,width) { attributes[i] = {width,divisor:0} },
    vertexAttribDivisor(i,divisor) { attributes[i].divisor = divisor },
    bufferSubData(target,offset,data,start,length) { uploaded = length },
    drawArraysInstanced(...args) { draws.push(args) }
  },{get: (object,key) => object[key] ?? (() => {})})
  r.sparks = {}
  r.use = () => {}
  r.points = particleBuffer(r.gl,r.vertices.byteLength)
  assert.deepEqual(attributes.map(a => a.divisor),[0,1,1,1])
  drawSparks(r,.01,normal)
  assert.equal(draws.length,0)
  queueBurst(r,'log',.85,0,0)
  emitSparks(r)
  drawSparks(r,.01,normal)
  const stride = attributes.reduce((n,a) => n + a.width * a.divisor,0)
  assert.equal(uploaded,35 * stride)
  assert.deepEqual(draws,[[r.gl.TRIANGLE_STRIP,0,4,35]])
})
