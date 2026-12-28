import assert from 'node:assert/strict'
import { test } from 'node:test'
import { needsPlaybackRestart, recentlyPresented, stopPlaybackProbe } from '../camera-playback.js'

function camera(t) {
  const track = { readyState: 'live', enabled: true, muted: false }
  let callback
  const bounds = { width: 120, height: 180, top: 0, left: 0, right: 120, bottom: 180 }
  const video = {
    isConnected: true,
    srcObject: { getVideoTracks: () => [track] },
    requestVideoFrameCallback(fn) { callback = fn; return 1 },
    cancelVideoFrameCallback() { callback = null },
    getBoundingClientRect: () => bounds,
    parentElement: { parentElement: { getBoundingClientRect: () => bounds } },
  }
  globalThis.innerWidth = 390
  globalThis.innerHeight = 640
  t.after(() => { delete globalThis.innerWidth; delete globalThis.innerHeight })
  const sample = (n, decoded = n * 30) => needsPlaybackRestart(video, decoded, n * 1500)
  return { bounds, track, sample, video, paint: () => callback?.() }
}

test('advancing decoded frames with no painted frames allow one bounded restart per track', t => {
  const { sample } = camera(t)
  assert.deepEqual(Array.from({ length: 9 }, (_, i) => sample(i)),
    [false, false, false, true, false, false, false, false, false])
})

test('a restarted track reports recovered playback until hidden, replaced or stale', t => {
  const { sample, paint, video } = camera(t)
  for (let i = 0; i < 4; i++) assert.equal(sample(i), i === 3)
  assert.equal(sample(4), false)
  paint()
  assert.equal(recentlyPresented(video), true)
  assert.equal(sample(5), false)
  assert.equal(recentlyPresented(video), true)
  assert.equal(recentlyPresented(video, performance.now() + 3600), false)
  video.srcObject = { ...video.srcObject }
  assert.equal(recentlyPresented(video), false)
  stopPlaybackProbe(video)
  assert.equal(recentlyPresented(video), false)
})

test('healthy playback, paused input, missing stats and offscreen tiles do not restart', t => {
  const { sample, paint, track, bounds, video } = camera(t)
  for (let i = 0; i < 7; i++) { assert.equal(sample(i), false); paint() }
  for (let i = 7; i < 15; i++) assert.equal(sample(i, 200), false)
  for (let i = 15; i < 20; i++) assert.equal(sample(i, null), false)
  track.muted = true
  for (let i = 20; i < 25; i++) assert.equal(sample(i), false)
  track.muted = false
  bounds.left = 500
  for (let i = 25; i < 30; i++) assert.equal(sample(i), false)
  bounds.left = 0
  stopPlaybackProbe(video)
  assert.equal(sample(30), false)
  assert.equal(sample(31), false)
  assert.equal(sample(80), false)
  assert.equal(sample(81), false)
  assert.equal(sample(82), false)
  assert.equal(sample(83), true)
})
