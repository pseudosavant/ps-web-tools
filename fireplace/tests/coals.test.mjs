import test from 'node:test'
import assert from 'node:assert/strict'
import { CoalBed } from '../coals.js'

function setup() {
  const bed = new CoalBed()
  const axis = [-.35,.22,.15,.08,.35,.23,.15,0]
  const source = {axis,heat:1,bx:.7,by:.01,bz:0,square:.7**2+.01**2}
  const burn = {sources:[source],sourceCount:1,burnStep:0}
  const fire = {fire:.75,coals:.8,boost:0}
  const pixel = (x,z) => Math.floor((.55-z)*bed.height)*bed.width+Math.floor((.5+x/1.29)*bed.width)
  const advance = (dt,speed=1) => {
    burn.burnStep = dt*speed
    bed.update(burn,fire,dt)
  }
  advance(0)
  return {bed,axis,burn,fire,advance,near:pixel(0,.15),far:pixel(.47,-.28)}
}

test('the bed stores heat beneath each log after the support moves', () => {
  const {bed,near,far,burn,advance} = setup()
  const initial = bed.heat[near]
  assert.ok(initial > bed.heat[far]+.3)
  burn.sourceCount = 0
  advance(.1)
  assert.ok(bed.heat[near] < initial && bed.heat[near] > initial-.01)
  assert.equal(bed.flux[near],0)
  advance(250)
  assert.ok(Math.abs(bed.heat[near]-bed.heat[far])<.001)
})

test('landing clears nearby ash, then the exposed chips fade on the motion clock', () => {
  const {bed,axis,advance,near,far} = setup()
  const dust = bed.ash.slice()
  bed.scatter(axis,.5,.85)
  advance(.1)
  assert.ok(bed.ash[near] < dust[near]*.25)
  assert.equal(bed.ash[far],dust[far])
  assert.ok(bed.flash[near] > .6)
  assert.equal(bed.flash[far],0)
  assert.ok(bed.data[4*near+2] > 150)
  advance(3)
  assert.ok(bed.flash[near] < .01)
  assert.ok(bed.ash[near] < dust[near]*.5)
  advance(300)
  assert.ok(Math.abs(bed.ash[near]-dust[near]) < .01)
})

test('the fuel clock accelerates cooling and deposition without speeding up an impact', () => {
  const a = setup(), b = setup(), c = setup()
  for (const f of [a,b,c]) {
    f.burn.sourceCount = 0
    f.bed.scatter(f.axis,.5,.7)
  }
  a.advance(1,10)
  b.advance(10)
  c.advance(1)
  assert.equal(a.bed.heat[a.near],b.bed.heat[b.near])
  assert.equal(a.bed.ash[a.near],b.bed.ash[b.near])
  assert.equal(a.bed.flash[a.near],c.bed.flash[c.near])
  assert.ok(a.bed.heat[a.near] < c.bed.heat[c.near])
})

test('falling fragments expose a few chips and leave warmth after the flash', () => {
  const {bed,advance} = setup()
  const ash = bed.ash.slice(), heat = bed.heat.slice()
  bed.deposit(.58,.35,1)
  assert.ok(bed.flash.every(v=>v===0))
  bed.deposit(0,.30,1)
  const warmed = Array.from(bed.flash.keys()).filter(k=>bed.flash[k] > 0)
  assert.equal(warmed.length,4)
  for (const k of warmed) {
    assert.ok(bed.ash[k]<ash[k] && bed.heat[k]>heat[k])
    assert.ok(bed.flash[k]<=.53)
    assert.ok(Math.abs(k%bed.width-15.5)<1 && Math.abs(Math.floor(k/bed.width)-5.5)<1)
  }
  advance(3)
  assert.ok(bed.flash.every(v=>v<.01))
  assert.ok(warmed.every(k=>bed.heat[k] > heat[k]))
  assert.ok(bed.ash.every((v,k)=>warmed.includes(k) || v===ash[k]))
})

test('chips burn down faster under a hot log and fresh debris refills only the impact site', () => {
  const {bed,near,far,axis,advance} = setup()
  const before = bed.data.slice()
  assert.ok(bed.loss.every(v=>v===0))
  advance(45)
  const warm = bed.loss[near]
  assert.ok(warm>bed.loss[far] && bed.loss[far]>0)
  assert.equal(bed.data[near*4+3],Math.round(255*warm))
  const undisturbed = bed.loss[far]
  bed.scatter(axis,.5,.85)
  assert.equal(bed.loss[near],warm)
  advance(.5)
  assert.ok(bed.loss[near] < warm*.72)
  assert.ok(bed.loss[far]>=undisturbed)
  bed.ready = false
  advance(0)
  assert.deepEqual(bed.data,before)
})

test('consumption follows burn time and stops on a cold hearth', () => {
  const a = setup(), b = setup()
  a.advance(9,10)
  b.advance(90)
  assert.deepEqual(a.bed.loss,b.bed.loss)
  b.fire.coals = 0
  b.advance(300)
  assert.deepEqual(a.bed.loss,b.bed.loss)
  a.advance(60000)
  assert.ok(a.bed.loss.every(v=>v>=0 && v<=1))
})

test('stoking sweeps away dust and restart leaves no stale hot spots', () => {
  const {bed,fire,axis,advance,near} = setup()
  const before = bed.data.slice()
  fire.boost = 1
  advance(.6)
  assert.ok(bed.data[4*near+1] < before[4*near+1])
  bed.scatter(axis,.5,.9)
  fire.boost = 0
  bed.ready = false
  advance(0)
  assert.deepEqual(bed.data,before)
})
