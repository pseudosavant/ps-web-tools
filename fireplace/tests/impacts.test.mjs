import test from 'node:test'
import assert from 'node:assert/strict'
import { emitSparks, particleVertices, queueBurst, stepParticles } from '../particles.js'

const air = { air: .5, fire: .88, fade: 1 }
const beam = [-.4,.4,0,.06,.4,.4,0,0]

function scene(x,y,z,velocity,endpoints = [beam]) {
  const w = 1 - z/3.1
  const e = {
    x: x/w, y: .5+(y-.5)/w, z, weight: 2.5, max: 2, life: 1.7, phase: 0,
    size: .001, bed: .06, vx: 0, vy: 0, vz: 0, ...velocity
  }
  const r = {
    time: 0, nextSpark: 1e3, particles: [e], bursts: [], endpoints,
    source: new Float32Array([0,.4,0,1]), vertices: particleVertices(),
    settings: {brightness: 100}
  }
  function tick(dt=1/90) {
    r.time += dt
    stepParticles(r,dt,air)
    assert.ok(r.vertices.every(Number.isFinite))
  }
  return { r, e, tick }
}

test('a spark can leave a log without a phantom hit and bounce on reentry', () => {
  const {e,tick} = scene(0,.4,0,{vz:2})
  tick(.04)
  assert.ok(e.z > .06 && e.vz > 0)
  assert.equal(e.flash,0)
  e.vz = -2
  tick()
  assert.ok(e.z > .061 && e.vz > 0 && e.vz < .5)
  assert.ok(e.flash > 0)
})

test('a log intercepts the falling chip only at its actual depth and within its current extent', () => {
  const hit = scene(0,.467,0,{vy:-1})
  const behind = scene(0,.467,-.18,{vy:-1})
  const pastEnd = scene(.49,.467,0,{vy:-1})
  const missing = scene(0,.467,0,{vy:-1},[[-.4,.4,0,0,.4,.4,0,0]])
  const lifted = scene(0,.467,0,{vy:-1})
  lifted.r.endpoints = [[-.4,.6,0,.06,.4,.6,0,0]]
  hit.tick()
  assert.ok(hit.e.vy > 0 && hit.e.vy < .25)
  assert.ok(hit.e.y > .461)
  for (const sample of [behind,pastEnd,missing,lifted]) {
    sample.tick()
    assert.equal(sample.e.flash,0)
    assert.ok(sample.e.vy < 0)
  }
})

test('a high speed crossing cannot tunnel through a thin bar or bounce in a grate gap', () => {
  const iron = scene(0,.196,0,{vy:-3},[])
  const gap = scene(.075,.196,0,{vy:-3},[])
  const toy = scene(0,.196,0,{vy:-3},[])
  toy.r.scene = 'toy'
  for (const sample of [iron,gap,toy]) sample.tick()
  assert.ok(iron.e.y > .191 && iron.e.vy > 1 && iron.e.vy < 1.5)
  assert.ok(iron.e.flash > 0)
  assert.ok(gap.e.y < .17 && gap.e.vy < 0)
  assert.ok(toy.e.y < .17 && toy.e.vy < 0)
})

test('a hot chip transfers heat once at its world position even if it rebounds', () => {
  for (const hz of [30,60,120]) {
    const {r,e,tick} = scene(.075,.18,.25,{vy:-1},[])
    const hits = []
    r.bed = {deposit(...hit) { hits.push(hit) }}
    for (let i=0;i<hz/2;i++) tick(1/hz)
    assert.ok(e.settled)
    assert.equal(hits.length,1)
    const [x,z,heat] = hits[0]
    assert.ok(Math.abs(x-.075)<.002 && Math.abs(z-.25)<.002)
    assert.ok(heat>.32 && heat<.65)
  }
})

test('ash, iron rebounds and Blocks leave the natural coal bed undisturbed', () => {
  const ash = scene(.075,.153,.025,{vy:-1,ash:true},[])
  const iron = scene(0,.196,0,{vy:-3},[])
  const toy = scene(.075,.062,.025,{vy:-1},[])
  toy.r.scene = 'toy'
  for (const {r,tick,e} of [ash,iron,toy]) {
    r.bed = {deposit() { assert.fail('unexpected heat transfer') }}
    tick()
    assert.ok(e.vy>=0)
  }
})

test('a glancing impact retains some momentum along the wood grain', () => {
  const {e,tick} = scene(0,.465,0,{vx:.45,vy:-.9})
  tick()
  assert.ok(e.vx > .2 && e.vx < .35)
  assert.ok(e.vy > 0 && e.vy < .2)
})

test('stoking and splitting send only a few curling flakes within the ember budget', () => {
  for (const type of ['stoke','collapse']) {
    const {r,tick} = scene(0,.48,.15,{})
    r.particles.length = 0
    queueBurst(r,type,1,0,0)
    emitSparks(r)
    assert.equal(r.particles.length,42)
    const flakes = r.particles.filter(e=>e.ash)
    assert.equal(flakes.length,2)
    tick(.01)
    const flags = r.vertices.filter((n,i)=>i%12===11 && n<0)
    assert.equal(flags.length,2)
    assert.ok(flakes.every(e=>e.flash===0))
    // Measure free fall separately from the rebound tests.
    r.endpoints = []
    for (let i=0;i<8;i++) tick(.1)
    assert.ok(flakes.every(e=>e.vy<=0 && e.flash===0))
    for (let i=0;i<18;i++) tick(.1)
    assert.equal(r.particles.length,0)
  }
})
