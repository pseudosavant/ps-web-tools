import { test } from 'node:test'
import assert from 'node:assert/strict'
import { FrameTest } from '../frame-test.js'

test('the 30 second TV test ignores warmup and reports the range of actual drawing buffers', () => {
  const f = new FrameTest()
  f.start()
  assert.equal(f.sample(2,400,200),false)
  for (let i = 0; i < 900; i++) f.sample(1/60,3840,2160)
  for (let i = 0; i < 449; i++) assert.equal(f.sample(1/30,1920,1080),false)
  assert.equal(f.sample(1/30,1920,1080),true)
  assert.equal(f.message, '45.0 fps average · 33.3 ms p95 · 1920 × 1080 to 3840 × 2160. 0 of 1350 frames over 33.5 ms.')
  assert.equal(f.running,false)
  assert.equal(f.samples,null)
})

test('slow frames and cancellation leave no stale data in a new test', () => {
  const f = new FrameTest()
  f.start()
  f.sample(2.01,80,50)
  f.sample(1,80,50)
  f.stop('Stopped')
  assert.equal(f.running,false)
  assert.equal(f.sample(5,960,540),false)
  assert.equal(f.message,'Stopped')
  f.start()
  f.sample(2,960,540)
  for (let i = 0; i < 600; i++) f.sample(.05,960,540)
  assert.equal(f.message, '20.0 fps average · 50.0 ms p95 · 960 × 540. 600 of 600 frames over 33.5 ms.')
})

test('fast displays can exceed the initial buffer size', () => {
  const f = new FrameTest()
  f.start()
  f.sample(2,960,540)
  for (let i = 0; i < 10800; i++) f.sample(1/360,960,540)
  assert.equal(f.running,false)
  assert.match(f.message,/360.0 fps average.*0 of 10800 frames/)
})
