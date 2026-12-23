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
  replace('createImageBitmap', options.convert || bitmap)
  t.after(() => controller.abort())
  return {
    start: settings => startCompositeWorker({ signal: controller.signal, backend: 'webgl', mode: 'blur',
      width: 448, height: 256, timeout: options.timeout, ...settings }),
    get worker() { return worker },
    controller, bitmap, requests, bitmaps
  }
}

const landscape = { width: 1280, height: 720 }
const portrait = { width: 720, height: 1280 }

test('direct frame ownership goes straight to the worker and validates the scaled output', async t => {
  const f = fixture(t, { convert() { throw Error('Unnecessary bitmap conversion') } })
  const renderer = await f.start()
  const source = { displayWidth: 1080, displayHeight: 1920 }
  const result = renderer.render(source, .15, 5000, true, portrait)
  assert.equal(f.requests.at(-1).frame, source)
  assert.deepEqual(f.requests.at(-1).size, portrait)
  const frame = f.bitmap(portrait)
  f.worker.reply({ output: frame })
  assert.equal(await result, frame)
  frame.close()
  const mismatch = renderer.render(source, .15, 5000, true, portrait)
  f.worker.reply({ output: f.bitmap(landscape) })
  await assert.rejects(mismatch, /Invalid background frame/)
  assert.ok(f.worker.stopped && f.bitmaps.every(bitmap => bitmap.closed))
})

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

test('periodic GPU timings are exposed only on frames with a new sample', async t => {
  const f = fixture(t)
  const renderer = await f.start({ measure: true })
  assert.equal(f.requests[0].measure, true)
  assert.equal(f.requests[0].benchmark, false)
  for (const ms of [13.25, undefined, -5, NaN, 24, undefined]) {
    const result = renderer.render(landscape, .15)
    assert.equal(renderer.gpuMs, undefined)
    await flush()
    f.worker.reply({ output: f.bitmap(landscape), gpuMs: ms })
    const bitmap = await result
    assert.equal(renderer.gpuMs, ms >= 0 ? ms : undefined)
    bitmap.close()
  }
  renderer.close()
})

test('benchmark mode requests a completion time for every frame on both GPU APIs', async t => {
  const f = fixture(t)
  for (const backend of ['webgl', 'webgpu']) {
    const renderer = await f.start({ backend, benchmark: true })
    assert.equal(f.requests.at(-1).benchmark, true)
    assert.equal(renderer.backend, 'longpipe-' + backend)
    for (const ms of [420, 11.8, 12.2]) {
      const result = renderer.render(landscape, .15)
      await flush()
      f.worker.reply({ output: f.bitmap(landscape), gpuMs: ms })
      const bitmap = await result
      assert.equal(renderer.gpuMs, ms)
      bitmap.close()
    }
    renderer.close()
  }
})

test('a benchmark burst defers completion until its final frame', async t => {
  const f = fixture(t)
  const renderer = await f.start({ benchmark: true })
  for (let i = 1; i <= 6; i++) {
    const finish = i === 6
    const result = renderer.render(landscape, .15, 5000, finish)
    await flush()
    assert.equal(f.requests.at(-1).finishBatch, finish)
    f.worker.reply({ output: f.bitmap(landscape), gpuMs: finish ? 96 : undefined })
    const bitmap = await result
    assert.equal(renderer.gpuMs, finish ? 96 : undefined)
    bitmap.close()
  }
  renderer.close()
})

test('cancelling during background conversion releases the late bitmap without posting', async t => {
  let finish
  const f = fixture(t, { convert: () => new Promise(resolve => { finish = resolve }) })
  const loading = f.start({ mode: 'replace', image: landscape })
  f.controller.abort()
  await assert.rejects(loading, { name: 'AbortError' })
  assert.ok(f.worker.stopped)
  const late = f.bitmap(landscape)
  finish(late)
  await flush()
  assert.ok(late.closed)
  assert.equal(f.requests.length, 0)
})

test('the frame deadline includes a stalled source conversion and releases it on return', async t => {
  let finish
  const f = fixture(t, { convert: () => new Promise(resolve => { finish = resolve }) })
  const renderer = await f.start()
  await assert.rejects(renderer.render(landscape, .15, 10), /timed out/)
  assert.ok(f.worker.stopped)
  const late = f.bitmap(landscape)
  finish(late)
  await flush()
  assert.ok(late.closed)
  assert.equal(f.requests.length, 1)
})

test('abort while presenting a completed frame discards that output too', async t => {
  const f = fixture(t)
  const renderer = await f.start()
  const pending = renderer.render(landscape, .15)
  await flush()
  const output = f.bitmap(landscape)
  f.worker.reply({ output })
  f.controller.abort()
  await assert.rejects(pending, { name: 'AbortError' })
  assert.ok(output.closed)
})

test('only standalone WebGPU grain reduction can request camera color history', async t => {
  const f = fixture(t)
  for (const [backend, mode, denoise, temporalDenoise, allowed] of [
    ['webgpu', 'off', true, true, true],
    ['webgl', 'off', true, true, false],
    ['webgpu', 'off', true, false, false],
    ['webgpu', 'off', false, true, false],
    ['webgpu', 'blur', true, true, false],
    ['webgpu', 'replace', true, true, false],
  ]) {
    const worker = await f.start({ backend, mode, denoise, autoContrast: true, temporalDenoise, image: landscape })
    assert.equal(f.requests.at(-1).temporalDenoise, allowed)
    worker.close()
  }
})
