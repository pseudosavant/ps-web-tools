import assert from 'node:assert/strict'
import test from 'node:test'
import { tracker, visibleSpan } from './framing20.js'

const face = x=>({ x, l:x-.08, r:x+.08, score:.9 })

test('short leans and camera jitter do not cause a pan', () => {
  const track = tracker()
  for (let i=0; i<300; i++) {
    const x = (i>=30 && i<57) ? .7 : .5 + .01*Math.sin(i)
    const { center, position } = track(i/30, i%6 ? undefined : [face(x)])
    assert.equal(center, .5)
    assert.equal(position, .5)
  }
})

test('gentle tracking waits, follows slowly and stays inside the source', () => {
  for (const hz of [24,30,60]) {
    const track = tracker()
    let before = .5
    for (let i=0; i<hz*10; i++) {
      const { center, position } = track(i/hz, [face(.9)])
      if (i/hz < 1.2) assert.equal(center,.5)
      assert.ok(center >= before && center-before <= .06/hz+1e-9)
      assert.ok(center <= 1-9/32 && position >= 0 && position <= 1)
      before = center
    }
    assert.ok(before > .7)
  }
})

test('no movement on a full frame and no jumping between faces or stale samples', () => {
  assert.throws(()=>tracker({ width:0 }))
  const full = tracker({ width:1 }), track = tracker()
  let frozen
  for (let i=0; i<300; i++) {
    const faces = i<90 ? [face(.68)] : i<120 ? [face(.66),face(.32)] : undefined
    const { center } = track(i/30,faces)
    assert.equal(full(i/30,faces).center, .5)
    if (i===89) {
      frozen = center
      assert.ok(frozen>.54)
    }
    if (i>=90) assert.equal(center,frozen)
  }
  assert.throws(()=>track(0,[]))
})

test('ROI includes every crop with padding and fails closed on unknown views', () => {
  const square = {width:9/16}, wide = {width:27/32}
  assert.equal(visibleSpan([square]),9/16)
  assert.equal(visibleSpan([square,wide]),27/32)
  assert.equal(visibleSpan([square],{ halo:48/1920, bins:16 }),10/16)
  assert.equal(visibleSpan([square,wide],{ halo:48/1920, bins:16 }),1)
  assert.equal(visibleSpan([{...square,center:.3},{...square,center:.7}],{ bins:16 }),1)
  for (const item of [{width:1},null,{width:-1},{width:NaN}, {width:.5, center:.15}, {width:'0.6'}]) {
    assert.equal(visibleSpan([square,item]),1)
  }
  assert.equal(visibleSpan([]),1)
})
