import test from 'node:test'
import assert from 'node:assert/strict'
import { Combustion } from '../combustion.js'
import { Fire } from '../simulation.js'
import { pile } from '../geometry.js'

function setup() {
  const fire = new Fire(undefined, () => 0.5)
  const field = new Combustion()
  const endpoints = pile.map(([x, y, z, endX, endY, endZ, r]) =>
    new Float32Array([x, y, z, r, endX, endY, endZ, 0]))
  const update = dt => field.update(dt, fire, endpoints)
  const pixel = (slot, row, column) => {
    const offset = ((slot * 16 + row) * field.width + column) * 4
    return field.data.slice(offset, offset + 4)
  }
  return {fire, field, endpoints, update, pixel}
}

test('one tightly packed texture, sealed cylindrical seams and no updates while paused', () => {
  const {fire, field, update} = setup()
  const data = field.data
  assert.ok(data instanceof Uint8Array)
  assert.equal(field.width, 48)
  assert.equal(field.height, 112)
  assert.equal(data.length, field.width * field.height * 4)
  assert.ok(update(0))
  const stride = field.width * 4
  for (let i = 0; i < 7; i++) {
    const start = i * 16 * stride
    assert.deepEqual(data.slice(start, start + stride), data.slice(start + 15 * stride, start + 16 * stride))
  }
  assert.ok(data.slice(0, 5 * 16 * stride).some(value => value > 0))
  assert.ok(data.slice(5 * 16 * stride).every(value => value === 0))
  const before = data.slice()
  assert.equal(update(0.04), false)
  fire.paused = true
  assert.equal(update(5), false)
  assert.deepEqual(data, before)
  fire.paused = false
  assert.ok(update(0.04))
  assert.equal(field.data, data)
})

test('a change of burn speed preserves partial steps and leaves the surface heat clock alone', () => {
  const {fire,field,update} = setup()
  update(0)
  assert.equal(update(.04),false)
  fire.speed = 10
  fire.paused = true
  assert.equal(update(3),false)
  fire.paused = false
  assert.ok(update(.04))
  assert.equal(field.time,.08)
  assert.equal(field.burnStep,.44)
  const phase = field.phase
  fire.addLog()
  assert.ok(update(0))
  assert.equal(field.burnStep,0)
  assert.equal(field.phase,phase)
  assert.ok(update(.1))
  assert.equal(field.burnStep,1)
  assert.notEqual(field.phase,phase)
})

test('ash deposits faster at 10x while exposed surfaces still heat in real time', () => {
  const run = speed => {
    const {fire,field,update} = setup()
    const log = fire.logs[0]
    log.char = 0
    log.burnAge = 0
    fire.speed = speed
    update(0)
    assert.equal(field.ash.slice(0,48*15).some(value => value > 0),false)
    log.char = .97
    update(.1)
    return field
  }
  const slow = run(1), fast = run(10)
  const sum = field => field.ash.slice(0,48*15).reduce((a,b) => a+b,0)
  assert.ok(sum(fast) > 9*sum(slow))
  assert.deepEqual(fast.temperature,slow.temperature)
})

test('radiant transfer heats the facing side and follows the actual length of a neighbouring split', () => {
  const {fire, endpoints, update, pixel} = setup()
  // Two parallel billets. The shorter one sits behind the right half of the first.
  endpoints[0].set([-0.35, 0.3, 0.18, 0.08, 0.35, 0.3, 0.18, 0])
  endpoints[1].set([0, 0.3, 0.01, 0.08, 0.35, 0.3, 0.01, 0])
  fire.fire = fire.coals = 0
  fire.logs.slice(2).forEach(log => { log.heat = 0 })
  fire.logs[0].settle = 0
  update(0)
  const near = pixel(0, 0, 35)
  assert.ok(near[3] > pixel(0, 0, 3)[3] + 65)
  assert.equal(pixel(0, 7, 35)[3], 0)
  fire.logs[1].heat = 0
  update(0.08)
  const cooling = pixel(0, 0, 35)
  assert.equal(cooling[3], 0)
  assert.ok(cooling[0] < near[0] && cooling[0] > near[0] - 20)
  update(5)
  const cold = pixel(0, 0, 35)
  assert.ok(cold[0] < cooling[0] - 30)
  assert.ok(cold[1] >= near[1], 'cooling must not unchar the wood')
})

test('a lone log is hotter facing the flame and bed, and sheds ash when stoked', () => {
  const {fire, endpoints, update, pixel} = setup()
  fire.update(0,{intensity:100})
  fire.logs.slice(1).forEach(log => { log.visibility = log.heat = 0 })
  Object.assign(fire.logs[0], {char: 0.95, settle: 0})
  endpoints[0].set([-0.3, 0.26, 0.17, 0.08, 0.3, 0.26, 0.17, 0])
  update(0)
  assert.ok(pixel(0, 0, 23)[3] > pixel(0, 7, 23)[3] + 45)
  assert.ok(pixel(0, 11, 23)[3] > pixel(0, 4, 23)[3])
  const top = pixel(0, 4, 23)
  assert.ok(top[2] > pixel(0, 11, 23)[2] + 55)
  fire.stoke()
  update(1)
  assert.ok(pixel(0, 4, 23)[2] < top[2] / 2)
})

test('heat evolves continuously while grain stays fixed and char never recedes', () => {
  const {field, update} = setup()
  update(0)
  const first = field.data.slice()
  const previous = first.slice()
  let largest = 0, changed = 0
  for (let step = 0; step < 25; step++) {
    update(0.08)
    for (let i = 0; i < field.data.length; i += 4) {
      largest = Math.max(largest, Math.abs(previous[i] - field.data[i]))
      assert.ok(field.data[i + 1] >= previous[i + 1])
    }
    previous.set(field.data)
  }
  for (let i = 0; i < first.length; i += 4) {
    if (Math.abs(first[i] - field.data[i]) > 8) changed++
  }
  assert.ok(changed > 750)
  assert.ok(largest < 10)
})

test('wind-down clears every channel and a replacement log inherits no residual heat or ash', () => {
  const {fire, field, update, pixel} = setup()
  const settings = {mode: 'wind', duration: 5}
  update(0)
  fire.update(300, settings)
  assert.ok(update(0))
  assert.ok(field.data.every(value => value === 0))
  assert.ok(fire.addLog())
  assert.ok(update(0))
  assert.deepEqual([...pixel(2, 3, 12).slice(0, 3)], [0, 0, 0])
  fire.update(30, settings)
  update(30)
  assert.ok(pixel(2, 3, 12)[0] > 0)
})

test('an automatic replacement can reuse a slot between updates even with the same seed', () => {
  const {fire, field, update, pixel} = setup()
  update(0)
  const old = pixel(1, 4, 26)
  assert.ok(old[0] > 75 && old[1] > 180)
  fire.update(fire.logs[1].left / fire.rate + 1)
  assert.ok(fire.logs[1].automatic)
  update(0.08)
  assert.equal(field.resetMask & 31, 2)
  const fresh = pixel(1, 4, 26)
  assert.ok(fresh[0] < 5 && fresh[1] < 10 && fresh[2] === 0)
})

test('only empty or newly placed logs clear their GPU heat history', () => {
  const {fire,field,update} = setup()
  update(0)
  assert.equal(field.resetMask, 127)
  update(.08)
  assert.equal(field.resetMask, 96)
  fire.addLog()
  update(0)
  assert.equal(field.resetMask, 96)
  update(.08)
  assert.equal(field.resetMask, 64)
  fire.restart()
  update(0)
  assert.equal(field.resetMask, 127)
  fire.update(300, {mode:'wind',duration:5})
  update(0)
  assert.equal(field.resetMask, 127)
})

test('a new log scorches in patches while most of the core is still intact', () => {
  const {fire, field, update} = setup()
  fire.addLog()
  update(0)
  for (let i = 0; i < 24; i++) {
    fire.update(2)
    update(2)
  }
  const char = field.data.slice(5 * 3072, 6 * 3072).filter((_, index) => index % 4 === 1)
  assert.ok(fire.logs[5].fuel > 0.97)
  assert.ok(Math.max(...char) > 135)
  assert.ok(Math.min(...char) < 30)
})
