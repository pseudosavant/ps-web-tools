import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createAudioRecording } from '../recording-audio.js'

function environment(t, blocked = false) {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: 1000 })
  const page = new EventTarget()
  const encoders = [], inputs = [], changes = []
  const wait = () => new Promise(() => {})
  let context, failures = 0
  class Context {
    constructor() { context = this }
    state = blocked ? 'suspended' : 'running'
    currentTime = 0
    change(state) { this.state = state; this.onstatechange?.() }
    resume() { return blocked ? wait() : Promise.resolve() }
    close() { this.change('closed'); return wait() }
    createConstantSource() { return { connect() {}, offset: {}, start() {}, stop() {} } }
    createMediaStreamDestination() { return { stream: { getTracks: () => [] } } }
    createDynamicsCompressor() { return { connect() {}, threshold: {}, knee: {}, ratio: {}, attack: {}, release: {} } }
    createMediaStreamSource({ track }) {
      const source = { track, connect() {}, disconnect() { this.disconnected = true } }
      inputs.push(source)
      return source
    }
  }
  class Encoder {
    constructor() { encoders.push(this) }
    static isTypeSupported() { return true }
    start() { this.state = 'recording' }
    pause() { assert.equal(this.state, 'recording'); this.state = 'paused' }
    resume() { assert.equal(this.state, 'paused'); this.state = 'recording' }
    requestData() {
      this.ondataavailable({ data: new Blob([Uint8Array.of(26, 69, 223, 163, 159, 66, 134, 129)], { type: 'audio/webm' }) })
    }
    stop() { this.state = 'inactive'; this.requestData(); this.onstop() }
  }
  const globals = {
    AudioContext: Context, MediaRecorder: Encoder, document: page,
    MediaStream: class { constructor([track]) { this.track = track } },
  }
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { configurable: true, value })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original)
      else delete globalThis[key]
    })
  }
  const audio = createAudioRecording(() => failures++, { onInterruption: value => changes.push(value) })
  const mic = { readyState: 'live', stop: assert.fail }
  const update = (track = mic) => audio.update([{ isSelf: true, userId: 'a', name: 'Host' }], {
    remote: new Map(), localMicrophoneOn: true, local: { audio: { getAudioTracks: () => [track] } },
  })
  function hide(hidden) {
    page.hidden = hidden
    page.dispatchEvent(new Event('visibilitychange'))
  }
  return { audio, update, tick: ms => t.mock.timers.tick(ms), page, hide, context, encoders, inputs,
    changes, failures: () => failures }
}

test('manual resume can supersede a pending auto resume after a mobile interruption', async t => {
  const { audio, update, tick, context, inputs, changes, encoders, failures } = environment(t)
  await audio.ready
  update()
  context.currentTime = 2.5
  context.change('interrupted')
  context.change('suspended')
  assert.deepEqual(changes, [true])
  assert.ok(inputs.every(source => source.disconnected))
  assert.ok(encoders.every(track => track.state === 'paused'))
  let attempts = 0
  context.resume = () => {
    if (++attempts === 1) return new Promise(() => {})
    context.change('running')
    return Promise.resolve()
  }
  tick(1200)
  update()
  assert.equal(inputs.length, 1)
  assert.equal(attempts, 1)
  audio.resume()
  assert.equal(attempts, 2)
  assert.deepEqual(changes, [true, false])
  assert.ok(encoders.every(track => track.state === 'recording'))
  assert.equal(inputs.length, 1)
  update()
  assert.equal(inputs.length, 2)
  tick(21000)
  assert.equal(failures(), 0)
  context.currentTime = 23.5
  const result = await audio.finish()
  assert.equal(result.failed, false)
  assert.equal(result.interrupted, true)
  assert.equal(result.files.durationMs, 23500)
  assert.deepEqual(result.files.gaps, [{ atMs: 2500, durationMs: 1200 }])
  assert.ok(inputs.every(source => source.disconnected))
})

test('foreground resume timeout salvages partial audio without expiring in the background', async t => {
  const { audio, update, hide, context, tick, failures, changes } = environment(t)
  await audio.ready
  update()
  context.currentTime = 3
  hide(true)
  context.change('interrupted')
  let attempts = 0
  context.resume = async () => { attempts++; throw Error('Gesture required') }
  tick(60000)
  audio.resume()
  assert.equal(attempts, 0)
  assert.equal(failures(), 0)
  hide(false)
  tick(19999)
  assert.equal(attempts, 1)
  assert.equal(failures(), 0)
  tick(1)
  assert.equal(failures(), 1)
  const result = await audio.finish()
  assert.equal(result.failed, true)
  assert.equal(result.interrupted, true)
  assert.equal(result.files.durationMs, 3000)
  assert.deepEqual(result.files.gaps, [{ atMs: 3000, durationMs: 80000 }])
  context.change('running')
  hide(false)
  audio.resume()
  tick(60000)
  assert.equal(attempts, 1)
  assert.deepEqual(changes, [true])
  assert.equal(failures(), 1)
})

test('freezing a running context excludes elapsed wall time and keeps prior track positions', async t => {
  const { audio, update, hide, page, tick, context, encoders, changes } = environment(t)
  await audio.ready
  update()
  context.currentTime = 4
  hide(true)
  page.dispatchEvent(new Event('freeze'))
  page.dispatchEvent(new Event('freeze'))
  context.currentTime = 15
  tick(11000)
  page.dispatchEvent(new Event('resume'))
  assert.deepEqual(changes, [true])
  assert.equal(audio.elapsed(), 4000)
  hide(false)
  assert.deepEqual(changes, [true, false])
  context.currentTime = 16
  update()
  assert.equal(encoders.length, 2)
  const { files, failed } = await audio.finish()
  assert.equal(failed, false)
  assert.equal(files.durationMs, 5000)
  assert.deepEqual(files.gaps, [{ atMs: 4000, durationMs: 11000 }])
  assert.equal(files.microphones[0].offsetMs, 0)
})

test('device loss and replacement retain the track and never stop call media', async t => {
  const { audio, update, inputs, encoders, context } = environment(t)
  await audio.ready
  update()
  context.currentTime = 2
  inputs[0].track.readyState = 'ended'
  update()
  assert.ok(inputs[0].disconnected)
  assert.equal(inputs.length, 1)
  update({ readyState: 'live', stop: assert.fail })
  assert.equal(inputs.length, 2)
  assert.equal(encoders.length, 2)
  context.currentTime = 4
  const { files, failed, interrupted } = await audio.finish()
  assert.equal(failed, false)
  assert.equal(interrupted, false)
  assert.equal(files.count, 1)
  assert.equal(files.durationMs, 4000)
})

test('a broken encoder and a stuck context close still allow other tracks to finish', async t => {
  const { audio, update, context, encoders } = environment(t)
  await audio.ready
  update()
  context.currentTime = 3
  encoders[0].requestData()
  encoders[0].stop = () => { throw Error('Device unavailable') }
  const { files, failed } = await audio.finish()
  assert.equal(encoders[1].state, 'inactive')
  assert.equal(failed, true)
  assert.equal(files.count, 1)
  assert.equal(files.durationMs, 3000)
  assert.equal(context.state, 'closed')
})

test('a context stuck during startup fails once and opens no sources', async t => {
  const { audio, tick, inputs, failures } = environment(t, true)
  tick(10000)
  await assert.rejects(audio.ready, /did not start/)
  assert.equal(failures(), 1)
  assert.equal(inputs.length, 0)
  assert.deepEqual(await audio.finish(), { files: null, failed: true })
})

test('unannounced clock stalls preserve the audio timeline and mark missing time once', async t => {
  let time = 0
  t.mock.method(performance, 'now', () => time)
  const { audio, update, context, encoders, changes, tick } = environment(t)
  await audio.ready
  update()
  time = 3000
  context.currentTime = 3
  encoders[0].requestData()
  // JavaScript and the audio device sleep together. No freeze event arrives.
  time += 617000
  context.currentTime = 5
  encoders.forEach(track => track.requestData())
  // A suspended device with a running document can still receive updates.
  for (let n = 0; n < 10; n++) {
    time += 1000
    update()
  }
  context.currentTime = 8
  time += 3000
  context.change('interrupted')
  time += 15000
  tick(15000)
  context.change('running')
  context.currentTime = 9
  time += 1000
  const { files, interrupted } = await audio.finish()
  assert.equal(interrupted, true)
  assert.equal(files.durationMs, 9000)
  assert.deepEqual(files.gaps, [
    { atMs: 3000, durationMs: 615000 },
    { atMs: 5000, durationMs: 10000 },
    { atMs: 8000, durationMs: 15000 },
  ])
  assert.deepEqual(changes, [true, false])
})

test('delayed callbacks and clock corrections alone do not create a missing segment', async t => {
  let time = 100
  t.mock.method(performance, 'now', () => time)
  const { audio, update, context, encoders, tick } = environment(t)
  await audio.ready
  update()
  time += 900000
  tick(4500000)
  context.currentTime = 899.9
  encoders[0].requestData()
  context.currentTime = 902
  time += 2400
  const { files, interrupted } = await audio.finish()
  assert.equal(interrupted, false)
  assert.deepEqual(files.gaps, [])
})
