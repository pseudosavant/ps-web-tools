import test from 'node:test'
import assert from 'node:assert/strict'
import { architecture, frame, rooms } from '../architecture.js'
import { Visitor } from '../visitor.js'
import { mouseMesh } from '../mouse.js'

function camera(scene,zoom=100,width=1920,height=1080) {
  const lens = new Float32Array(4)
  frame(lens,[],width,height,{zoom,frameX:50,frameY:37},scene)
  return lens
}

test('the shadow quad and mouse fit within one short index buffer', () => {
  const {vertices,indices} = mouseMesh()
  assert.equal(vertices.length%8,0)
  assert.ok(vertices.every(Number.isFinite))
  assert.ok(vertices.length/8 < 65536)
  assert.equal(indices.length%3,0)
  assert.ok(indices.slice(0,6).every(i=>i<4))
  assert.ok(indices.slice(6).every(i=>i>=4 && i<vertices.length/8))
  const legs = new Set()
  for (let i=32;i<vertices.length;i+=8) {
    const [x,y,z,nx,ny,nz,part,leg] = vertices.subarray(i,i+8)
    assert.ok(x>=-180 && x<=76 && y>=0 && y<50 && Math.abs(z)<20)
    assert.ok(Math.abs(Math.hypot(nx,ny,nz)-1)<.0001)
    assert.ok(part>=0)
    legs.add(leg)
  }
  assert.deepEqual(legs,new Set([0,-2,2,1,-1]))
})

test('each visit starts after five active seconds and resets on disable or room change', () => {
  const visitor = new Visitor(() => .25)
  const update = (dt,enabled=true,scene='brick') =>
    visitor.update(dt,enabled,rooms[scene],camera(scene))
  assert.equal(update(100,false),null)
  assert.equal(update(4.9),null)
  assert.equal(update(0),null)
  const pose = {...update(.2)}
  assert.deepEqual(update(0),pose)
  assert.equal(update(0,false),null)
  assert.equal(update(4),null)
  assert.ok(update(1))
  assert.equal(update(0,true,'stone'),null)
  assert.ok(update(5,true,'stone'))
})

test('feet follow the modeled floor beyond each hearth on TV and phone', () => {
  for (const [scene,room] of Object.entries(rooms)) {
    const toy = scene === 'toy'
    const y = toy ? 0 : architecture(scene).vertices[1]
    for (const lens of [camera(scene),camera(scene,100,390,844)]) {
      for (const seed of [.25,.9]) {
        const visitor = new Visitor(() => seed)
        const enter = visitor.update(5,true,room,lens)
        const w = 1-enter.z/3.1
        const row = room.floor-room.unit*(.5+(enter.y-.5)/w)
        assert.ok(Math.abs(enter.y-y)<1e-6)
        assert.ok(row < 941)
        if (toy) assert.ok(enter.z > 13.5*.074+.03)
        else assert.ok(row > room.step[3])
        const left = lens[2]*w, right = left+lens[0]*w
        assert.equal(enter.dir,seed < .5 ? 1 : -1)
        assert.ok(enter.dir > 0 ? enter.x < left : enter.x > right)
        for (let i=0;i<500;i++) {
          if (!visitor.update(1/60,true,room,lens)) break
        }
        assert.ok(enter.dir > 0 ? enter.x > right+.18 : enter.x < left-.18)
      }
    }
  }
})

test('cropped views defer entry and changing the lens never slides a grounded visitor', () => {
  for (const [scene,room] of Object.entries(rooms)) {
    let calls = 0
    const visitor = new Visitor(() => { calls++; return .5 })
    const full = camera(scene), hearth = camera(scene,162)
    assert.equal(visitor.update(5,true,room,hearth),null)
    assert.equal(visitor.update(600,true,room,hearth),null)
    assert.equal(calls,0)
    const pose = {...visitor.update(1,true,room,full)}
    assert.equal(visitor.update(0,true,room,hearth),null)
    assert.deepEqual(visitor.update(0,true,room,full),pose)
  }
})

test('stride follows travel, briefly stops to sniff and resumes without foot slip', () => {
  const visitor = new Visitor(() => .45)
  const lens = camera('brick')
  const update = dt => visitor.update(dt,true,rooms.brick,lens)
  const start = update(5), origin = start.x
  const planted = [null,null]
  let transfers = 0
  let frozen, frames = 0, resumed = false, previous = origin
  for (let pose=update(1/60);pose;pose=update(1/60)) {
    assert.equal(pose,start)
    assert.ok(pose.speed >= 0 && pose.speed <= 1)
    assert.ok(pose.curiosity >= 0 && pose.curiosity <= 1)
    assert.ok(Math.abs(pose.bend) <= 1)
    assert.ok(pose.x >= previous && pose.x-previous <= .72/60)
    assert.ok(Math.abs(pose.x-origin-.12*pose.phase)<1e-8)
    assert.equal(pose.look,0)
    assert.equal(pose.flick,0)
    for (let i=0;i<2;i++) {
      const reach = pose.paws[i*2], lift = pose.paws[i*2+1]
      assert.ok(lift >= 0 && lift <= .0071)
      const x = pose.x+pose.dir*reach
      if (!lift && planted[i] !== null) {
        assert.ok(Math.abs(x-planted[i])<1e-8)
        if (pose.speed > 0 && pose.speed < 1) transfers++
      }
      planted[i] = lift ? null : x
    }
    if (pose.speed === 0) {
      frozen ??= pose.x
      assert.equal(pose.x,frozen)
      assert.ok(pose.curiosity > .7)
      frames++
    } else if (frames && pose.speed === 1) resumed = true
    previous = pose.x
  }
  assert.ok(frames >= 20 && frames <= 43)
  assert.ok(transfers > 8)
  assert.ok(resumed)
})

test('braking and departure ease into both rest and cruise', () => {
  const visitor = new Visitor(() => .4)
  const lens = camera('brick')
  const update = dt => visitor.update(dt,true,rooms.brick,lens)
  update(5)
  const start = visitor.stop/visitor.cruise-.12
  assert.ok(update(start+.01).speed > .99)
  assert.ok(Math.abs(update(.11).speed-.5)<1e-8)
  assert.ok(update(0).lean < 0)
  assert.ok(update(.11).speed < .01)
  assert.equal(update(.02).speed,0)
  assert.ok(update(visitor.hold).speed < .01)
  assert.ok(Math.abs(update(.11).speed-.5)<1e-8)
  assert.ok(update(0).lean > 0)
  assert.ok(update(.11).speed > .99)
})

test('an occasional glance faces the camera once and ends before the first step', () => {
  const lens = camera('brick')
  for (const first of [.25,.75]) {
    const picks = [first,.4,.3,.25,.5]
    const visitor = new Visitor(() => picks.shift() ?? .5)
    const update = dt => visitor.update(dt,true,rooms.brick,lens)
    let turns = 0, last = 0, peak = 0, resumed = false
    for (let p=update(5);p;p=update(1/60)) {
      assert.ok(Math.abs(p.look-last)<.1)
      if (p.look > 0) {
        if (!last) turns++
        assert.equal(p.speed,0)
        assert.ok(p.paws.every(x=>Math.abs(x)<1e-8))
        if (p.look === 1) {
          peak++
          const target = Math.atan2(3.1-p.z,-p.dir*p.x-.025)
          assert.ok(Math.abs(p.yaw-target)<1e-8)
        }
      } else if (turns && p.speed) resumed = true
      last = p.look
    }
    assert.equal(turns,1)
    assert.ok(peak > 15 && peak < 35)
    assert.ok(resumed)
  }
})

test('the head steadies while the nose sniffs and one ear flicks during eye contact', () => {
  const lens = camera('brick')
  for (const span of [0,.99]) {
    const picks = [.25,.4,.3,.25,span]
    const visitor = new Visitor(() => picks.shift() ?? .5)
    const update = dt => visitor.update(dt,true,rooms.brick,lens)
    let flicks = 0, previous = 0, duration = 0, peak = 0, low = 1, high = -1
    for (let p=update(5);p;p=update(1/60)) {
      if (p.flick > 0) {
        assert.equal(p.look,1)
        if (!previous) flicks++
        duration += 1/60
        peak = Math.max(peak,p.flick)
      }
      if (p.look === 1) {
        assert.ok(Math.abs(p.curiosity-.88)<.009)
        low = Math.min(low,p.sniff)
        high = Math.max(high,p.sniff)
      }
      previous = p.flick
    }
    assert.equal(flicks,1)
    assert.ok(duration >= .15 && duration <= .19 && peak > .94)
    assert.ok(low < -.9 && high > .9)
  }
})

test('only a stationary glance tilts the head and breathing leaves the feet planted', () => {
  const lens = camera('brick')
  for (const behavior of [.1,.48,.9]) for (const direction of [.25,.75]) {
    const picks = [direction,.43,.49,behavior,.26]
    const visitor = new Visitor(()=>picks.shift() ?? .5)
    const tick = dt => visitor.update(dt,true,rooms.brick,lens)
    let peak = 0, inhale = 0, exhale = 0
    for (let p=tick(5);p;p=tick(1/60)) {
      if (p.tilt) {
        assert.equal(p.speed,0)
        assert.ok(p.look>0 && p.dir*p.tilt>0)
        peak = Math.max(peak,Math.abs(p.tilt))
      }
      if (p.speed === 0) {
        assert.ok(p.paws.every(x=>Math.abs(x)<1e-6))
        inhale = Math.max(inhale,p.breath)
        exhale = Math.min(exhale,p.breath)
      }
      if (p.speed === 1) assert.ok(p.breath===0)
      const {tilt,breath} = p
      tick(0)
      assert.equal(p.tilt,tilt)
      assert.equal(p.breath,breath)
    }
    assert.ok(behavior < .3 ? peak>.11 && peak<.14 : peak===0)
    assert.ok(behavior < .75 ? inhale>.95 && exhale<-.95 : inhale===0 && exhale===0)
  }
})

test('off-center phone views preserve the stop and allow the neck to face the camera', () => {
  for (const side of [-1,1]) for (const zoom of [100,450]) {
    const lens = new Float32Array(4)
    frame(lens,[],390,844,{zoom,frameX:side>0 ? 100 : 0,frameY:0},'steel')
    const picks = [side>0 ? .2 : .8,.4,.9,.25,.5]
    const visitor = new Visitor(() => picks.shift() ?? .5)
    const update = dt => visitor.update(dt,true,rooms.steel,lens)
    const entry = update(5)
    assert.equal(entry.dir,-side)
    const p = update(visitor.stop/visitor.cruise+.12+visitor.hold*.5)
    const w = 1-p.z/3.1
    const fraction = (p.x/w-lens[2])/lens[0]
    assert.ok(Math.abs(fraction-(.5+side*.144)) < 1e-8)
    assert.equal(p.look,1)
    assert.ok(p.yaw<=1.9)
    assert.ok(Math.abs(p.yaw-Math.atan2(3.1-p.z,-p.dir*p.x-.025)) < 1e-8)
  }
})

test('the tail settles after the paws and follows the next push-off', () => {
  const lens = camera('brick')
  for (const seed of [.12,.54]) {
    const v = new Visitor(()=>seed)
    const tick = dt=>v.update(dt,true,rooms.brick,lens)
    tick(5)
    const stop = v.stop/v.cruise+.12
    assert.equal(tick(stop-.22).tail,0)
    const planted = tick(.245)
    assert.equal(planted.speed,0)
    assert.ok(planted.tail>.999)
    assert.ok(tick(.34).tail<.001)
    tick(v.hold+.18-.365)
    assert.ok(planted.tail>.47 && planted.tail<.49)
    assert.ok(planted.speed>0)
    assert.equal(tick(.18).tail,0)
  }
})

test('subsequent visits wait five to ten minutes of playback', () => {
  for (const seed of [0,.5,.99]) {
    const visitor = new Visitor(() => seed)
    const lens = camera('stone')
    const update = dt => visitor.update(dt,true,rooms.stone,lens)
    assert.ok(update(5))
    assert.equal(update(8),null)
    assert.equal(update(299+300*seed),null)
    assert.equal(update(0),null)
    assert.ok(update(1))
  }
})
