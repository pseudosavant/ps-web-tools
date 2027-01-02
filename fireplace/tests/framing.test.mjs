import { test } from 'node:test'
import assert from 'node:assert/strict'
import { frame } from '../architecture.js'
import { gestureFrame, nudgeFrame, wheelZoom } from '../controls.js'
import { defaults, readSettings, sceneURL } from '../settings.js'

// Project the original point through the renderer's camera after the
// gesture. The subject should end up under the moving finger or midpoint.
function checkAnchor(width, height, start, end) {
  const next = gestureFrame(start, end, width, height)
  const before = [], after = []
  frame(before, [], width, height, start, 'brick')
  frame(after, [], width, height, next, 'brick')
  const x = before[2] + before[0] * start.x / width
  const y = before[3] + before[1] * (1 - start.y / height)
  const screenX = width * (x - after[2]) / after[0]
  const screenY = height * (1 - (y - after[3]) / after[1])
  assert.ok(Math.abs(screenX - end.x) < 1)
  assert.ok(Math.abs(screenY - end.y) < 1)
  return next
}

test('small pans at maximum zoom move the subject precisely on TV and phone', () => {
  const start = { ...defaults, zoom: 450, x: 100, y: 100, distance: 0 }
  const end = { x: 111, y: 93 }
  checkAnchor(3840, 2160, start, end)
  checkAnchor(390, 844, start, end)
})

test('a moving pinch midpoint stays on its subject, including rounded zoom levels', () => {
  const tv = checkAnchor(3840, 2160, { ...defaults, x: 900, y: 710, distance: 1000 },
    { x: 1345, y: 845, distance: 2448 })
  assert.equal(tv.zoom, 245)
  const phone = checkAnchor(390, 844, { ...defaults, x: 150, y: 452, distance: 100 },
    { x: 230, y: 415, distance: 310 })
  assert.equal(phone.zoom, 310)
})

test('gestures respect crop edges and preserve axes that do not overflow', () => {
  const start = { ...defaults, x: 200, y: 400, distance: 100 }
  const pan = gestureFrame(start, { x: 5000, y: 0, distance: 65 }, 390, 844)
  assert.deepEqual(pan, { zoom: 100, frameX: 0, frameY: defaults.frameY })
  const edge = gestureFrame(start, { x: -20000, y: 20000, distance: 700 }, 3840, 2160)
  assert.deepEqual(edge, { zoom: 450, frameX: 100, frameY: 100 })
})

test('D-pad taps have a consistent screen distance with faster holds and fine keyboard steps', () => {
  for (const [width, height] of [[3840,2160], [390,844]]) {
    for (const zoom of [245, 450]) {
      const s = { ...defaults, zoom }
      const scale = Math.max(width / 16, height / 9) * zoom / 100
      for (const [axis, ratio] of [['frameX', 16 * scale / width], ['frameY', 9 * scale / height]]) {
        const travel = (held, keys) =>
          (nudgeFrame(s, axis, 1, width, height, held, keys) - s[axis]) * (ratio - 1)
        assert.ok(Math.abs(travel(false, false) - 1) < .1)
        assert.ok(Math.abs(travel(true, false) - 5) < .1)
        assert.ok(Math.abs(travel(false, true) - .5) < .1)
      }
    }
  }
})

test('trackpad deltas accumulate like a mouse wheel notch and respect zoom limits', () => {
  let zoom = 200
  for (let i = 0; i < 100; i++) zoom = wheelZoom(zoom, -1, 0)
  assert.equal(Math.round(zoom), 205)
  assert.equal(wheelZoom(200, -100, 0), 205)
  assert.equal(wheelZoom(200, -3, 1), 205)
  assert.equal(wheelZoom(101, 1, 2), 100)
  assert.equal(wheelZoom(448, -120, 0), 450)
})

test('bookmarks keep fractional framing without adding trailing zeros or numeric noise', () => {
  const base = 'https://example.org/fireplace/'
  const url = sceneURL({ ...defaults, frameX: 53.246, frameY: 28 }, base)
  assert.equal(url, base + '?preset=1&scene=evergreen&frameX=53.25&frameY=28')
  assert.deepEqual(readSettings(url), { ...defaults, frameX: 53.25, frameY: 28 })
  assert.equal(sceneURL({ ...defaults, frameY: 36.99999 }, base), base + '?preset=1&scene=evergreen')
  assert.deepEqual(readSettings(base + '?preset=1&frameX=-3&frameY=101&zoom=143.9'),
    { ...defaults, scene:'brick', frameX: 0, frameY: 100, zoom: 144 })
})
