import assert from 'node:assert/strict'
import test from 'node:test'
import { matteResolution } from '../background-models.js'

function sample(resolution, count, ms, width = 1280, height = 720) {
  for (let i = 0; i < count; i++) resolution.sample(ms, width, height)
  return resolution.size.w
}

test('desktop uses a larger mask only after sustained GPU headroom', () => {
  const resolution = matteResolution(false)
  assert.deepEqual(resolution.size, { w: 448, h: 256 })
  for (const ms of [undefined, 0, -1, NaN, Infinity]) assert.equal(sample(resolution, 20, ms), 448)
  assert.equal(sample(resolution, 11, 10, 720, 1280), 448)
  assert.equal(sample(resolution, 1, 32), 448)
  assert.equal(sample(resolution, 11, 10, 720, 1280), 448)
  assert.equal(sample(resolution, 1, 10, 720, 1280), 512)
  assert.deepEqual(resolution.size, { w: 512, h: 288 })
  assert.equal(sample(resolution, 120, 7), 512)
})

test('desktop ignores short spikes and waits for sustained recovery after overload', () => {
  const resolution = matteResolution(false)
  assert.equal(sample(resolution, 3, 34), 448)
  assert.equal(sample(resolution, 6, 18), 448)
  assert.equal(sample(resolution, 6, 38), 384)
  assert.equal(sample(resolution, 30, 60), 384)
  assert.equal(sample(resolution, 29, 10), 384)
  assert.equal(sample(resolution, 1, 10), 448)
})

test('mobile starts small and needs twice as much sustained headroom for each upgrade', () => {
  const resolution = matteResolution(true)
  assert.equal(sample(resolution, 23, 4), 384)
  assert.equal(sample(resolution, 1, 4), 448)
  assert.equal(sample(resolution, 23, 4), 448)
  assert.equal(sample(resolution, 1, 4), 512)
  for (let i = 0; i < 6; i++) resolution.sample(46, 480, 852, 1000 / 15)
  assert.equal(resolution.size.w, 448)
  assert.equal(sample(resolution, 100, 80), 384)
})

test('a lower camera frame rate allows longer inference before stepping down', () => {
  const resolution = matteResolution(false)
  for (let i = 0; i < 16; i++) resolution.sample(45, 720, 1280, 1000 / 15)
  assert.equal(resolution.size.w, 448)
})

test('a small camera frame cannot trigger a larger network', () => {
  const resolution = matteResolution(false)
  assert.equal(sample(resolution, 80, 10, 180, 320), 448)
})
