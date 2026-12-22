import { test } from 'node:test'
import assert from 'node:assert/strict'
import { landmarks } from './webcam-probes.js'

test('VCD probes balance foreground and background and ignore all unmarked frames', () => {
  const mask = new Uint8ClampedArray(1920 * 1080 * 4)
  let count = 0
  for (let scene = 1; scene <= 4; scene++) {
    for (let frame = 0; frame < 16; frame++) {
      const [error, pixels] = landmarks(scene, frame, mask)
      assert.equal(pixels, [0, 3, 7].includes(frame) ? 24 * 16 : 0)
      assert.equal(error, pixels * 255 / 2)
      count += pixels
    }
  }
  assert.equal(count, 4608)
  assert.throws(() => landmarks(1, 0, new Uint8ClampedArray(1280 * 720 * 4)), /1080p/)
  // One foreground and one background center pixel. Only red encodes the matte.
  const pixel = (x,y) => (y * 1920 + x) * 4
  mask[pixel(732,552)] = 239
  mask[pixel(450,574)] = 71
  mask[pixel(732,552) + 3] = 128
  assert.deepEqual(landmarks(1, 0, mask), [384 * 255 / 2 - 239 + 71, 384])
})
