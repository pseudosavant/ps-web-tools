import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { createFraming } from '../framing.js'
import { detector } from '../framing-network.js'
import { fieldOfView, positionAt, schedule } from '../framing-motion.js'

const face = x => ({ x, l: x - .08, r: x + .08, score: .93 })
const solo = x => () => [face(x)]
const empty = () => []

test('framing requires a substantial horizontal crop of a large enough landscape camera', () => {
  assert.deepEqual(fieldOfView(1920, 1080, 360, 360), { width: .5625, ratio: .5625 })
  assert.equal(fieldOfView(1280, 720, 600, 400).width, .84375)
  for (const dimensions of [[320, 180, 160, 160], [720, 1280, 360, 360], [640, 360, 220, 480],
    [1920, 1080, 640, 360], [0, 0, 480, 480], [640, 360, NaN, 240]]) {
    assert.equal(fieldOfView(...dimensions), null)
  }
})

test('a wider center stays quiet at any crop width and after a pan', () => {
  for (const width of [.45, .5625, .75, .88]) for (const initial of [0, .5, 1]) {
    const follow = schedule(width, initial)
    const center = width / 2 + (1 - width) * initial
    let checks = 0
    for (let t = 0; t < 16;) {
      const target = solo(center + .229 * width * Math.cos(t))
      const plan = follow(t, target, () => { checks++; return target() })
      assert.equal(plan.motion, null)
      assert.ok(Math.abs(plan.position - initial) < 1e-6)
      t += plan.next
    }
    assert.equal(checks, 0)
  }
})

test('larger offsets shorten both confirmation and travel, easing at both ends', () => {
  let speed = 0
  for (const [initial, x, wait, glide] of [[.5, .64, 1.2, 1.59], [.5, .68, 1, 1.43],
    [.5, .75, .4, .95], [0, .91, .4, .95]]) {
    const follow = schedule(.5625, initial)
    const target = solo(x)
    let now = 0, plan, began
    while (now <= 1.3) {
      plan = follow(now, target, target)
      assert.deepEqual(Object.keys(plan).sort(), ['at', 'motion', 'next', 'position'])
      if (plan.motion) break
      now += plan.next
    }
    began = now
    const { from, to, duration } = plan.motion
    assert.ok(Math.abs(duration - glide) < .01)
    assert.ok(Math.abs(began - wait) < 1e-6)
    const positions = [from]
    for (let i = 1; i <= 10; i++) {
      const at = began + i * duration / 10
      if (at - now >= plan.next) {
        now += plan.next
        const before = positionAt(plan, now)
        plan = follow(now, target, target)
        assert.ok(Math.abs(plan.position - before) < 1e-6)
      }
      positions.push(positionAt(plan, at))
    }
    const deltas = positions.slice(1).map((p, i) => p - positions[i])
    assert.ok(deltas.every(n => n > 0))
    assert.ok(deltas[0] < .1 * deltas[4] && deltas[9] < .1 * deltas[5])
    assert.ok(Math.abs(positions[10] - to) < 1e-6)
    const peak = Math.max(...deltas) * 10 / duration
    assert.ok(peak > speed)
    speed = peak
  }
})

test('a sustained face at either edge becomes fully visible without overshoot or sudden motion', () => {
  for (const width of [.45, .5625, .75, .88]) for (const side of [0, 1]) {
    const follow = schedule(width)
    const target = solo(side ? .909 : .091)
    let now = 0, previous = .5
    while (now < 9) {
      const plan = follow(now, target, target)
      for (let step = 0; step < plan.next - 1e-5; step += .025) {
        const x = positionAt(plan, now + step)
        assert.ok(x >= 0 && x <= 1)
        if (now + step < .4) assert.equal(x, .5)
        assert.ok((x - previous) * (side ? 1 : -1) >= -1e-6)
        // The longest centered-to-edge move covers 27.5% of the source
        // over 950 ms. The quintic's peak velocity is 1.875 times the mean.
        assert.ok(Math.abs(x - previous) * (1 - width) < .014)
        previous = x
      }
      now += plan.next
    }
    assert.ok(Math.abs(previous - side) < .001)
  }
})

test('a cheek near the edge takes priority even with centered eyes', () => {
  const follow = schedule(.5625)
  const close = () => [{ x: .6, l: .36, r: .795, score: .94 }]
  let final
  for (let t = 0; t < 5;) {
    final = follow(t, close, close)
    t += final.next
  }
  const center = .28125 + .4375 * final.position
  assert.ok(center + .28125 >= .795 && center - .28125 <= .36)
  assert.equal(final.motion, null)
})

test('edge flashes, reversals and uncertain detections cannot launch a crossing', () => {
  const follow = schedule(.5625)
  for (const [index, x] of [.8, .8, .5, .2, .2, .8, .8, .5].entries()) {
    const plan = follow(index * .2, solo(x), solo(x))
    assert.equal(plan.position, .5)
    assert.equal(plan.motion, null)
  }
  const shifting = schedule(.5625)
  for (let i = 0; i < 4; i++) shifting(i * .2, solo(.9), solo(.9))
  const end = shifting(.8, solo(.1), solo(.1))
  assert.equal(end.motion, null)
  assert.ok(end.position > .5 && end.position < 1)
  const again = shifting(1, solo(.1), solo(.1))
  assert.equal(again.position, end.position)
  assert.ok(shifting(1.2, solo(.1), solo(.1)).motion.to < .001)
})

test('framing reaches both sides after a crossing and clears a clipped cheek within the dead band', () => {
  const follow = schedule(.5625, .06)
  let t = 0, left = 0, right = 0, returned = 0
  while (t < 12) {
    const x = t < 4 || t >= 8 ? .081 : .919
    const plan = follow(t, solo(x), solo(x))
    if (t < 4) left = plan.position
    else if (t < 8) right = plan.position
    else returned = plan.position
    t += plan.next
  }
  assert.ok(left < .001 && right > .999 && returned < .001)
})

test('a short lean, uncertain confirmation or group never authorizes a move', () => {
  const follow = schedule(.5625)
  for (let i = 0; i < 24; i++) {
    const low = i === 2 ? empty : solo(.68)
    const high = i < 3 ? low : i < 10 ? solo(.41) : () => [face(.68), face(.33)]
    const plan = follow(i * .4, low, high)
    assert.equal(plan.motion, null)
    assert.equal(plan.position, .5)
  }
  const moving = schedule(.5625)
  let plan
  for (let i = 0; i < 6; i++) plan = moving(i * .4, solo(.68), solo(.68))
  assert.ok(plan.motion)
  const late = moving(3, empty, empty)
  assert.equal(late.motion, null)
  assert.ok(Math.abs(late.position - positionAt(plan, 3)) < 1e-6)
})

test('the shipped CPU model matches its integrity values and clears between input sizes', async () => {
  const code = await readFile(new URL('../framing-worker.js', import.meta.url), 'utf8')
  async function read(name) {
    const bytes = await readFile(new URL('../vendor/framing/' + name, import.meta.url))
    assert.ok(code.includes('sha256-' + createHash('sha256').update(bytes).digest('base64')))
    return bytes
  }
  const binary = await read('yunet.wasm')
  const weights = await read('yunet.bin')
  assert.deepEqual(WebAssembly.Module.imports(new WebAssembly.Module(binary)), [])
  const cpu = await detector(binary, weights)
  for (const [width, height] of [[160, 90], [320, 180], [320, 320], [160, 64]]) {
    const input = new Uint8ClampedArray(width * height * 4).fill(65)
    assert.deepEqual(cpu.detect(input, width, height), [])
    cpu.clear()
  }
  assert.throws(() => cpu.detect(new Uint8Array(1), 160, 90))
  await assert.rejects(detector(binary, weights.subarray(8)))
})

// Drive the browser-facing lifecycle with a fake clock and a disposable worker.
function setup(t, bitmap) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 0, count = 0, resized, reads = 0
  const frames = new Map()
  const workers = []
  const reduced = Object.assign(new EventTarget(), { matches: false })
  const globals = {
    window: new EventTarget(), document: new EventTarget(), performance: { now: () => now },
    matchMedia: () => reduced, getComputedStyle: video => { reads++; return video.style },
    requestAnimationFrame: fn => { frames.set(++count, fn); return count },
    cancelAnimationFrame: key => frames.delete(key),
    ResizeObserver: class {
      constructor(fn) { resized = fn }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    IntersectionObserver: class {
      constructor(fn) { this.fn = fn }
      observe(target) { this.fn([{ target, intersectionRatio: 1 }]) }
      unobserve() {}
      disconnect() {}
    },
    Worker: class {
      constructor() { workers.push(this) }
      postMessage(message) { this.message = message }
      terminate() { this.terminated = true }
      plan(position) {
        this.onmessage({ data: { type: 'view', view: { at: now / 1000, position, next: .8 } } })
      }
    },
    OffscreenCanvas: class {},
    HTMLVideoElement: class extends EventTarget {
      requestVideoFrameCallback(fn) { this.callback = fn; return 1 }
      cancelVideoFrameCallback() { this.callback = undefined }
    },
    VideoFrame: bitmap ? undefined : class {},
    createImageBitmap: bitmap,
  }
  for (const [name, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original)
      else delete globalThis[name]
    })
  }
  function tick(ms = 0) {
    now += ms
    t.mock.timers.tick(ms)
    const batch = [...frames.values()]
    frames.clear()
    for (const fn of batch) fn(now)
  }
  function camera() {
    const track = Object.assign(new EventTarget(), { readyState: 'live', enabled: true })
    const stream = Object.assign(new EventTarget(), { getVideoTracks: () => [track] })
    const video = Object.assign(new HTMLVideoElement(), { readyState: 4, srcObject: stream,
      style: { objectPosition: '', objectFit: 'cover' }, isConnected: true,
      videoWidth: 1280, videoHeight: 720, clientWidth: 400, clientHeight: 400 })
    return { kind: 'camera', self: false, video, track, element: { classList: { contains: () => false } },
      pendingStream: stream, connected: true }
  }
  return { tick, camera, workers, reduced, viewer: createFraming(), reads: () => reads, resize: target => resized([{ target }]) }
}

test('speaker changes reuse crop measurements until the tile or incoming video resizes', t => {
  const { tick, camera, viewer, workers, reads, resize } = setup(t)
  const a = camera(), b = camera()
  const tiles = new Map([['a', a], ['b', b]])
  viewer.update(tiles)
  tick()
  assert.equal(reads(), 2)
  b.speakingActive = true
  viewer.refresh()
  tick()
  tick(1600)
  assert.ok(workers[0].terminated)
  assert.equal(reads(), 2)
  b.video.clientWidth = 710
  resize(b.video)
  tick()
  assert.ok(workers[1].terminated)
  assert.equal(reads(), 2)
  b.video.clientWidth = 400
  resize(b.video)
  tick()
  assert.equal(reads(), 3)
  a.video.videoHeight = 1280
  a.video.dispatchEvent(new Event('resize'))
  tick()
  assert.ok(workers[2].terminated)
  assert.equal(workers.length, 4)
  a.video.videoHeight = 720
  a.video.dispatchEvent(new Event('resize'))
  tick()
  assert.equal(reads(), 4)
  viewer.close()
})

test('only one camera runs, brief interruptions leave it alone and a returning speaker resumes smoothly', t => {
  const { tick, camera, workers, viewer } = setup(t)
  const a = camera(), b = camera()
  const tiles = new Map([['a', a], ['b', b]])
  viewer.update(tiles)
  tick()
  workers[0].plan(.64)
  const held = a.video.style.objectPosition
  b.speakingActive = true
  viewer.refresh()
  tick()
  tick(1200)
  assert.equal(workers.length, 1)
  tick(400)
  assert.equal(workers[0].terminated, true)
  assert.equal(workers.length, 2)
  assert.equal(a.video.style.objectPosition, held)
  workers[1].plan(.34)
  b.speakingActive = false
  a.speakingActive = true
  viewer.refresh()
  tick()
  tick(1600)
  assert.equal(workers[1].terminated, true)
  assert.equal(workers[2].message.initial, .64)
  viewer.close()
  assert.ok(workers.every(w => w.terminated))
  assert.ok(!a.video.style.objectPosition && !b.video.style.objectPosition)
})

test('no self, screen, full-frame, hidden, disconnected or reduced-motion sampling', t => {
  const { tick, camera, workers, reduced, viewer } = setup(t)
  const remote = camera()
  const tiles = new Map([['self', { ...camera(), self: true }], ['share', { ...camera(), kind: 'screen' }],
    ['guest', remote]])
  remote.fullFrame = true
  viewer.update(tiles)
  tick()
  remote.fullFrame = false
  viewer.update(tiles, 'share')
  tick()
  assert.equal(workers.length, 0)
  viewer.update(tiles)
  tick()
  workers[0].plan(.64)
  reduced.matches = true
  reduced.dispatchEvent(new Event('change'))
  assert.equal(workers[0].terminated, true)
  assert.equal(remote.video.style.objectPosition, '')
  reduced.matches = false
  reduced.dispatchEvent(new Event('change'))
  tick()
  workers[1].plan(.38)
  document.hidden = true
  document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(workers[1].terminated, true)
  remote.connected = false
  document.hidden = false
  document.dispatchEvent(new Event('visibilitychange'))
  viewer.update(tiles)
  tick()
  assert.equal(workers.length, 2)
  assert.equal(remote.video.srcObject, remote.pendingStream)
  assert.equal(remote.track.readyState, 'live')
  viewer.close()
})

test('a paused or replaced track invalidates queued frames and old worker messages', t => {
  const { tick, camera, workers, viewer } = setup(t)
  const remote = camera()
  const tiles = new Map([['guest', remote]])
  viewer.update(tiles)
  tick()
  const first = workers[0]
  first.onmessage({ data: { type: 'ready' } })
  tick()
  const capture = remote.video.callback
  const deliver = first.onmessage
  assert.equal(typeof capture, 'function')
  remote.track.muted = true
  remote.track.dispatchEvent(new Event('mute'))
  tick()
  assert.ok(first.terminated)
  assert.equal(remote.video.callback, undefined)
  remote.track.muted = false
  remote.track.dispatchEvent(new Event('unmute'))
  tick()
  capture()
  deliver({ data: { type: 'view', view: { position: .33 } } })
  assert.equal(first.message.type, 'setup')
  assert.equal(remote.video.style.objectPosition, '')
  workers[1].plan(.6)
  remote.pendingStream = remote.video.srcObject = camera().pendingStream
  viewer.update(tiles)
  tick()
  assert.equal(workers[1].terminated, true)
  assert.equal(workers[2].message.initial, .5)
  assert.equal(remote.video.style.objectPosition, '')
  viewer.close()
})

test('a detector failure restores the crop and leaves the original media running', t => {
  const { tick, camera, workers, viewer } = setup(t)
  const remote = camera()
  remote.video.style.objectPosition = '48% 50%'
  const tiles = new Map([['guest', remote]])
  viewer.update(tiles)
  tick()
  workers[0].plan(.64)
  workers[0].onerror()
  viewer.update(tiles)
  tick()
  assert.equal(remote.video.style.objectPosition, '48% 50%')
  assert.equal(remote.video.srcObject, remote.pendingStream)
  assert.equal(remote.track.readyState, 'live')
  assert.equal(workers[0].terminated, true)
  assert.equal(workers.length, 1)
  viewer.close()
})

test('a delayed bitmap from a stopped viewer is closed without submitting it', async t => {
  const capture = Promise.withResolvers()
  const { tick, camera, workers, viewer } = setup(t, () => capture.promise)
  const remote = camera()
  viewer.update(new Map([['guest', remote]]))
  tick()
  workers[0].onmessage({ data: { type: 'ready' } })
  tick(2300)
  const pending = remote.video.callback()
  viewer.close()
  let closed = false
  capture.resolve({ close() { closed = true } })
  await pending
  assert.ok(closed)
  assert.equal(workers[0].message.type, 'setup')
  assert.equal(workers[0].terminated, true)
})
