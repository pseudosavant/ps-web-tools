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
  const visitor = new Visitor(() => .25)
  const lens = camera('brick')
  const update = dt => visitor.update(dt,true,rooms.brick,lens)
  const start = update(5), origin = start.x
  let frozen, frames = 0, resumed = false, previous = origin
  for (let pose=update(1/60);pose;pose=update(1/60)) {
    assert.equal(pose,start)
    assert.ok(pose.speed >= 0 && pose.speed <= 1)
    assert.ok(pose.curiosity >= 0 && pose.curiosity <= 1)
    assert.ok(Math.abs(pose.bend) <= 1)
    assert.ok(pose.x >= previous && pose.x-previous <= .72/60)
    assert.ok(Math.abs(pose.x-origin-.12*pose.phase)<1e-8)
    if (pose.speed === 0) {
      frozen ??= pose.x
      assert.equal(pose.x,frozen)
      assert.ok(pose.curiosity > .7)
      frames++
    } else if (frames && pose.speed === 1) resumed = true
    previous = pose.x
  }
  assert.ok(frames >= 20 && frames <= 43)
  assert.ok(resumed)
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
