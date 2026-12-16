import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { createBackgroundEffect } from '../background-effects.js'

// Drive the real frame scheduler and compositor with a deterministic camera and worker.
async function camera(t, { mobile = true, gpu = false, mode = 'blur', blurLevel, filter = false, makeMask,
  full, renderer = 'webgl' } = {}) {
  const frames = []
  const workers = []
  const blurs = []
  const exclusions = []
  const errors = []
  const mattes = []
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
    transferToImageBitmap() {}
    getContext() {
      const canvas = this
      return {
        ...(filter ? { filter: 'none' } : {}),
        drawImage(image) {
          if (this.globalCompositeOperation === 'destination-in') mattes.push(image)
          if (this.globalCompositeOperation === 'destination-out') exclusions.push(image)
          if (this.imageSmoothingQuality === 'high') {
            blurs.push({ size: [canvas.width, canvas.height], filter: this.filter })
          }
        },
        fillRect() {}, putImageData() {},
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
    constructor() {
      super()
      workers.push(this)
      this.terminations = 0
    }
    reply(data) { this.dispatchEvent(new MessageEvent('message', { data })) }
    postMessage({ frame, backend, bitmapMasks, warmup, width, height, measure }) {
      if (backend) {
        this.backend = backend
        this.bitmapMasks = bitmapMasks
        if (backend === 'webgl' || backend === 'webgpu') {
          this.shape = [width, height]
          this.measure = measure
        }
        if (warmup) {
          this.warmup = warmup
          return
        }
      }
      if (this.shape) {
        if (frame) frames.push([frame.width, frame.height])
        full(this, frame)
        return
      }
      if (frame) frames.push([frame.width, frame.height])
      const mask = frame && makeMask ? makeMask(this, frames.length) : this.bitmapMasks
        ? { width: 1, height: 1, bitmap: { width: 1, height: 1, close() {} } }
        : { width: 1, height: 1, alpha: [1] }
      const data = frame ? { mask } : { ready: true }
      this.reply(data)
    }
    terminate() { this.terminations++ }
  }
  const document = Object.assign(new EventTarget(), {
    body: { append() {} },
    createElement: name => name === 'video' ? video : new Canvas()
  })
  const environment = {
    document, navigator: { userAgentData: { mobile }, gpu: {} }, Worker, MediaStream: class {},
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
  effect = await createBackgroundEffect(source, { mode, gpu, blurLevel, renderer, canvasOnly: !full,
    onError: error => errors.push(error.code) })
  return {
    source, video, frames, blurs, effect, errors, mattes, workers, exclusions,
    outputSize: () => [output.width, output.height],
    async tick(now) {
      nextFrame(now)
      await flush()
    }
  }
}

function replyFrame(worker, frame, gpuMs) {
  worker.reply(frame ? { output: { width: frame.width, height: frame.height, close() {} }, gpuMs } : { ready: true })
}

for (const backend of ['webgl', 'webgpu']) {
  test(backend + ' upgrades and downshifts a full-frame effect without replacing its video track', async t => {
    let ms = 10
    const { workers, effect, tick, frames, mattes, errors } = await camera(t, {
      gpu: true, mobile: false, renderer: backend,
      full(worker, frame) { replyFrame(worker, frame, ms) }
    })
    const track = effect.track
    assert.equal(effect.backend, 'longpipe-' + backend)
    assert.equal(workers[0].measure, true)
    for (let i = 0; i < 13; i++) await tick(i * 34)
    assert.deepEqual(workers.map(w => w.shape), [[448, 256], [512, 288]])
    assert.equal(workers[0].terminations, 1)
    ms = 45
    for (let i = 13; i < 27; i++) await tick(i * 34)
    assert.deepEqual(workers.map(w => w.shape), [[448, 256], [512, 288], [448, 256], [384, 224]])
    assert.deepEqual(workers.map(w => w.terminations), [1, 1, 1, 0])
    assert.ok(workers.every(w => w.backend === backend))
    assert.ok(frames.every(([w, h]) => w === 1280 && h === 720))
    assert.equal(mattes.length, 0)
    assert.equal(effect.track, track)
    assert.equal(track.readyState, 'live')
    assert.deepEqual(errors, [])
  })
}

test('a malformed first WebGPU output falls back to a working WebGL composite', async t => {
  const { workers, effect, video, tick, frames, outputSize } = await camera(t, {
    renderer: 'webgpu', gpu: true,
    full(worker, frame) {
      if (frame && worker.backend === 'webgpu') worker.reply({ output: { width: 0, close() {} } })
      else replyFrame(worker, frame)
    }
  })
  assert.deepEqual(workers.map(w => w.backend), ['webgpu', 'webgl'])
  assert.equal(workers[0].terminations, 1)
  assert.equal(effect.backend, 'longpipe-webgl')
  assert.equal(workers[1].measure, true)
  video.videoWidth = 720
  video.videoHeight = 1280
  await tick(0)
  assert.deepEqual(frames.at(-1), [480, 852])
  assert.deepEqual(outputSize(), [480, 852])
})

test('a failed warmup frame leaves the proven full-frame worker running', async t => {
  const { workers, effect, errors, tick } = await camera(t, {
    gpu: true, mobile: false,
    full(worker, frame) {
      if (frame && worker.shape[0] === 512) worker.reply({ error: 'insufficient memory' })
      else replyFrame(worker, frame, 8)
    }
  })
  for (let i = 0; i < 30; i++) await tick(i * 34)
  assert.deepEqual(workers.map(w => w.terminations), [0, 1])
  assert.equal(effect.track.readyState, 'live')
  assert.deepEqual(errors, [])
})

test('only after both full-frame renderers fail does GPU mode try mask transfer', async t => {
  const { workers, effect, mattes } = await camera(t, {
    gpu: true, full(worker) { worker.reply({ error: 'unsupported' }) }
  })
  assert.deepEqual(workers.map(w => w.backend), ['webgl', 'webgpu', 'longpipe-webgl'])
  assert.equal(effect.backend, 'longpipe-canvas')
  assert.equal(mattes.length, 1)
})

for (const gpu of [false, true]) {
  test('live blur changes keep the same ' + (gpu ? 'GPU' : 'CPU') + ' model and output track', async t => {
    const { effect, blurs, frames, tick, mattes, exclusions } = await camera(t, { filter: true, gpu, mobile: !gpu })
    const track = effect.track
    assert.equal(effect.backend, gpu ? 'longpipe-canvas' : 'mediapipe-cpu')
    const levels = ['very-low', 'low', 'medium', 'high', 'very-high']
    for (const [i, level] of levels.entries()) {
      effect.setBlurLevel(level)
      await tick(i * 67)
    }
    assert.deepEqual(blurs.map(blur => blur.filter), gpu
      ? ['blur(1.2px)', 'blur(0.6px)', 'blur(1.2px)', 'blur(2.8px)', 'blur(4.4px)', 'blur(8px)']
      : ['blur(0.75px)', 'blur(0.375px)', 'blur(0.75px)', 'blur(1.75px)', 'blur(2.75px)', 'blur(5px)'])
    assert.deepEqual(frames, Array(6).fill(gpu ? [448, 256] : [256, 144]))
    assert.equal(exclusions.length, 12)
    for (const [i, image] of exclusions.entries()) assert.equal(image, mattes[Math.floor(i / 2)])
    assert.equal(effect.track, track)
    assert.equal(track.readyState, 'live')
  })
}

test('GPU blur draws each transferred mask once and closes it even on invalid output', async t => {
  const images = []
  const closed = []
  const { effect, mattes, errors, tick } = await camera(t, {
    gpu: true,
    makeMask(worker, index) {
      assert.equal(worker.bitmapMasks, true)
      const bitmap = { width: 2, height: 1, close() { closed.push(index) } }
      images.push(bitmap)
      return { width: index === 3 ? 0 : 2, height: 1, bitmap }
    }
  })
  assert.deepEqual(closed, [1])
  await tick(0)
  assert.deepEqual(mattes, images)
  await tick(67)
  assert.equal(mattes.length, 2)
  assert.deepEqual(errors, ['processing'])
  assert.deepEqual(closed, [1, 2, 3])
  assert.equal(effect.track.readyState, 'ended')
})

test('five blur levels also work without Canvas filter support', async t => {
  const { effect, blurs, tick, exclusions } = await camera(t)
  assert.equal(exclusions.length, 0)
  const levels = ['very-low', 'low', 'medium', 'high', 'very-high', 'invalid']
  for (const [i, level] of levels.entries()) {
    effect.setBlurLevel(level)
    await tick(i * 67)
  }
  assert.deepEqual(blurs.map(blur => blur.size), [[142, 80], [284, 160], [142, 80], [61, 34], [39, 22], [21, 12], [142, 80]])
})

test('GPU blur uses MediaPipe when a worker can only return floating-point masks', async t => {
  const { effect, frames } = await camera(t, {
    gpu: true, mobile: false, makeMask: () => ({ width: 1, height: 1, alpha: [1] })
  })
  assert.equal(effect.backend, 'mediapipe-gpu')
  assert.deepEqual(frames, [[448, 256], [256, 144]])
})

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
  assert.equal(effect.backend, 'longpipe-canvas')
  assert.deepEqual(frames, [[384, 224]])
  video.videoWidth = 720
  video.videoHeight = 1280
  await tick(0)
  assert.deepEqual(frames.at(-1), [224, 384])
  assert.deepEqual(outputSize(), [480, 852])
})

test('desktop GPU effects rotate the detailed matte and keep the camera aspect ratio', async t => {
  const { frames, video, tick, outputSize } = await camera(t, { gpu: true, mobile: false, mode: 'replace' })
  assert.deepEqual(frames, [[448, 256]])
  video.videoWidth = 900
  video.videoHeight = 1200
  await tick(0)
  assert.deepEqual(frames.at(-1), [256, 448])
  assert.deepEqual(outputSize(), [720, 960])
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

async function pendingSwitch(t) {
  const state = await camera(t, {
    gpu: true, mobile: false,
    makeMask() { return { width: 1, height: 1, bitmap: { width: 1, height: 1, close() {} }, gpuMs: 45 } }
  })
  for (let i = 0; i < 6; i++) await state.tick(i * 34)
  assert.equal(state.workers.length, 2)
  assert.deepEqual(state.workers[1].warmup, { w: 384, h: 224 })
  return state
}

test('the active camera keeps streaming while a replacement worker warms up', async t => {
  const { tick, frames, workers, effect, errors } = await pendingSwitch(t)
  await tick(204)
  assert.equal(workers[0].terminations, 0)
  assert.deepEqual(frames.at(-1), [448, 256])
  workers[1].reply({ ready: true })
  await flush()
  await tick(238)
  assert.deepEqual(frames.at(-1), [384, 224])
  assert.equal(workers[0].terminations, 1)
  assert.equal(workers[1].terminations, 0)
  assert.equal(effect.track.readyState, 'live')
  effect.stop()
  assert.equal(workers[1].terminations, 1)
  assert.deepEqual(errors, [])
})

test('one failed warmup keeps the existing worker alive without further attempts', async t => {
  const { tick, frames, workers, errors } = await pendingSwitch(t)
  workers[1].reply({ error: 'No additional graphics context' })
  await flush()
  for (let i = 6; i < 18; i++) await tick(i * 34)
  assert.equal(workers.length, 2)
  assert.equal(workers[1].terminations, 1)
  assert.equal(workers[0].terminations, 0)
  assert.deepEqual(frames.at(-1), [448, 256])
  assert.deepEqual(errors, [])
})

test('camera rotation discards a warmed worker with the wrong orientation', async t => {
  const { tick, frames, workers, video } = await pendingSwitch(t)
  workers[1].reply({ ready: true })
  await flush()
  video.videoWidth = 720
  video.videoHeight = 1280
  await tick(204)
  assert.equal(workers[1].terminations, 1)
  assert.equal(workers[0].terminations, 0)
  assert.deepEqual(frames.at(-1), [256, 448])
})

test('stopping while a new worker is starting releases both workers', async t => {
  const { effect, workers, errors } = await pendingSwitch(t)
  effect.stop()
  await flush()
  assert.equal(workers[0].terminations, 1)
  assert.equal(workers[1].terminations, 1)
  workers[1].reply({ ready: true })
  await flush()
  assert.equal(effect.track.readyState, 'ended')
  assert.deepEqual(errors, [])
})
