import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { createBackgroundEffect } from '../background-effects.js'

// Drive the real frame scheduler and compositor with a deterministic camera and worker.
async function camera(t, { mobile = true, gpu = false, mode = 'blur' } = {}) {
  const frames = []
  const errors = []
  const source = Object.assign(new EventTarget(), {
    kind: 'video', readyState: 'live', frameRate: 30,
    getSettings() { return { frameRate: this.frameRate } }
  })
  let nextFrame
  let output
  const video = {
    videoWidth: 1920, videoHeight: 1080, readyState: 4, style: {},
    setAttribute() {}, play() {}, pause() {}, remove() {},
    requestVideoFrameCallback(callback) {
      nextFrame = callback
      return 1
    },
    cancelVideoFrameCallback() { nextFrame = null }
  }
  class Canvas {
    getContext() {
      return {
        drawImage() {}, fillRect() {}, putImageData() {},
        createLinearGradient: () => ({ addColorStop() {} }),
        createImageData: (width, height) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) })
      }
    }
    captureStream(frameRate) {
      output = this
      const track = { frameRate, readyState: 'live', stop() { this.readyState = 'ended' } }
      return { getVideoTracks: () => [track] }
    }
  }
  class Worker extends EventTarget {
    postMessage({ frame }) {
      if (frame) frames.push([frame.width, frame.height])
      const mask = { width: 1, height: 1, alpha: [1] }
      const data = frame ? { mask } : { ready: true }
      this.dispatchEvent(new MessageEvent('message', { data }))
    }
    terminate() {}
  }
  const document = Object.assign(new EventTarget(), {
    body: { append() {} },
    createElement: name => name === 'video' ? video : new Canvas()
  })
  const environment = {
    document, navigator: { userAgentData: { mobile } }, Worker, MediaStream: class {},
    HTMLCanvasElement: Canvas, OffscreenCanvas: Canvas,
    createImageBitmap: ({ width, height }) => ({ width, height, close() {} })
  }
  let effect
  t.after(() => effect?.stop())
  for (const [name, value] of Object.entries(environment)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original)
      else delete globalThis[name]
    })
  }
  effect = await createBackgroundEffect(source, { mode, gpu, onError: error => errors.push(error.code) })
  return {
    source, video, frames, effect, errors,
    outputSize: () => [output.width, output.height],
    async tick(now) {
      nextFrame(now)
      await flush()
    }
  }
}

test('mobile effects limit inference as well as output, and resize on rotation', async t => {
  const { source, effect, frames, video, outputSize, tick, errors } = await camera(t)
  assert.notEqual(effect.track, source)
  assert.equal(effect.track.frameRate, 15)
  assert.deepEqual(outputSize(), [852, 480])
  assert.deepEqual(frames, [[256, 144]])
  await tick(0)
  await tick(33)
  assert.equal(frames.length, 2)
  video.videoWidth = 720
  video.videoHeight = 1280
  await tick(67)
  assert.equal(frames.length, 3)
  assert.deepEqual(frames.at(-1), [144, 256])
  assert.deepEqual(outputSize(), [480, 852])
  source.frameRate = 5
  video.videoWidth = 320
  video.videoHeight = 240
  await tick(134)
  await tick(201)
  assert.equal(frames.length, 4)
  assert.deepEqual(outputSize(), [320, 240])
  source.dispatchEvent(new Event('ended'))
  assert.equal(effect.track.readyState, 'ended')
  assert.deepEqual(errors, ['camera-frame'])
})

test('GPU replacement keeps the Longpipe input shape on mobile', async t => {
  const { effect, frames, video, tick, outputSize } = await camera(t, { gpu: true, mode: 'replace' })
  assert.equal(effect.backend, 'longpipe-webgl')
  assert.deepEqual(frames, [[384, 216]])
  video.videoWidth = 720
  video.videoHeight = 1280
  await tick(0)
  assert.deepEqual(frames.at(-1), [224, 384])
  assert.deepEqual(outputSize(), [480, 852])
})

test('desktop keeps the 720p ceiling and 30 fps cadence', async t => {
  const { source, effect, frames, tick, outputSize } = await camera(t, { mobile: false })
  assert.equal(effect.track.frameRate, 30)
  assert.deepEqual(outputSize(), [1280, 720])
  await tick(0)
  await tick(33)
  assert.equal(frames.length, 3)
  effect.stop()
  assert.equal(effect.track.readyState, 'ended')
  assert.equal(source.readyState, 'live')
})
