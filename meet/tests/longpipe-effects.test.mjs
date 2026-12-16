import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { startCompositeWorker } from '../longpipe-effects.js'
import { gaussian } from '../longpipe-kernel.js'
import { blurStrength } from '../background-settings.js'

test('all blur presets yield normalized, bounded, finite GPU texture samples', () => {
  for (const strength of Object.values(blurStrength)) {
    for (const radius of [2, 5, 8]) {
      const weights = gaussian(strength * radius)
      assert.ok(weights.every(Number.isFinite))
      const pairs = weights[1]
      assert.ok(pairs >= 1 && pairs <= 12)
      let sum = weights[0]
      for (let i = 1; i <= pairs; i++) {
        const offset = weights[i * 4 + 1]
        assert.ok(offset >= i * 2 - 1 && offset <= i * 2)
        sum += 2 * weights[i * 4]
      }
      assert.ok(Math.abs(sum - 1) < .000001)
    }
  }
})

function fixture(t, options = {}) {
  const controller = new AbortController()
  const requests = []
  const bitmaps = []
  let worker
  function replace(name, value) {
    const old = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { value, configurable: true })
    t.after(() => old ? Object.defineProperty(globalThis, name, old) : delete globalThis[name])
  }
  replace('Worker', class extends EventTarget {
    constructor() { super(); worker = this }
    postMessage(data) {
      requests.push(data)
      if (data.backend && !options.stall) this.reply({ ready: true })
    }
    terminate() { this.stopped = true }
    reply(data) { this.dispatchEvent(new MessageEvent('message', { data })) }
  })
  function bitmap({ width, height }) {
    const result = { width, height, close() { this.closed = true } }
    bitmaps.push(result)
    return result
  }
  replace('createImageBitmap', bitmap)
  t.after(() => controller.abort())
  return {
    start: () => startCompositeWorker({ signal: controller.signal, backend: 'webgl', mode: 'blur',
      width: 448, height: 256, timeout: options.timeout }),
    get worker() { return worker },
    controller, bitmap, requests, bitmaps
  }
}

const landscape = { width: 1280, height: 720 }
const portrait = { width: 720, height: 1280 }

test('full frames stay paired through rotation and live strength changes with a single worker', async t => {
  const f = fixture(t)
  const renderer = await f.start()
  for (const [frame, strength] of [[landscape, .15], [portrait, .55]]) {
    const result = renderer.render(frame, strength)
    await assert.rejects(renderer.render(frame, strength), /still processing/)
    assert.equal(f.requests.at(-1).strength, strength)
    const sent = f.requests.at(-1).frame
    const output = f.bitmap(frame)
    f.worker.reply({ output })
    assert.equal(await result, output)
    assert.ok(sent.closed)
    assert.ok(!output.closed)
    output.close()
  }
  renderer.close()
  assert.ok(f.worker.stopped)
})

test('bad dimensions stop the effect without forwarding the source or issuing further requests', async t => {
  const f = fixture(t)
  const renderer = await f.start()
  const result = renderer.render(portrait, .15)
  await flush()
  f.worker.reply({ output: f.bitmap(landscape) })
  await assert.rejects(result, /Invalid background frame/)
  await assert.rejects(renderer.render(portrait, .15))
  assert.equal(f.requests.length, 2)
  assert.ok(f.worker.stopped && f.bitmaps.every(b => b.closed))
})

test('startup cannot wait forever for graphics support', async t => {
  const f = fixture(t, { timeout: 10, stall: true })
  await assert.rejects(f.start(), /timed out/)
  assert.ok(f.worker.stopped)
})

test('abort discards late frames', async t => {
  const live = fixture(t)
  const renderer = await live.start()
  const result = renderer.render(landscape, .15)
  await flush()
  live.controller.abort()
  await assert.rejects(result, { name: 'AbortError' })
  live.worker.reply({ output: live.bitmap(landscape) })
  assert.ok(live.worker.stopped && live.bitmaps.every(b => b.closed))
})
