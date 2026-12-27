import assert from 'node:assert/strict'
import test from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { cameraPacer, createBackgroundEffect } from '../background-effects.js'

// Drive the real frame scheduler and compositor with a deterministic camera and worker.
async function camera(t, { mobile = true, mode = 'blur', blurLevel, full = replyFrame, renderer = 'webgl',
  excludeRenderer, strictRenderer, outputHeight, processor, detail, onMaskChange, autoContrast, play, signal } = {}) {
  const frames = []
  const workers = []
  const drawn = []
  const errors = []
  const source = Object.assign(new EventTarget(), {
    kind: 'video', readyState: 'live', frameRate: 30,
    settingsReads: 0,
    getSettings() { this.settingsReads++; return { frameRate: this.frameRate } }
  })
  let nextFrame
  let output, snapshot
  const video = {
    videoWidth: 1920, videoHeight: 1080, readyState: 4, style: {},
    setAttribute() {}, play: play ?? (() => {}), pause() {}, remove() {},
    requestVideoFrameCallback(callback) {
      nextFrame = callback
      return 1
    },
    cancelVideoFrameCallback() { nextFrame = null }
  }
  class Canvas {
    getContext() {
      return {
        drawImage: image => {
          if (this === output) drawn.push(image)
          if (image === video) snapshot = this
        },
        fillRect() {}, createLinearGradient: () => ({ addColorStop() {} })
      }
    }
    captureStream(frameRate) {
      output = this
      const track = { frameRate, readyState: 'live', stop() { this.readyState = 'ended' } }
      return { getVideoTracks: () => [track] }
    }
  }
  class Worker extends EventTarget {
    constructor(url) {
      super()
      this.terminations = 0
      if (url.pathname.endsWith('/longpipe-support.js')) {
        queueMicrotask(() => this.reply({ webgl: true, webgpu: true, packedXL: true }))
        return
      }
      workers.push(this)
      this.strengths = []
    }
    reply(data) { this.dispatchEvent(new MessageEvent('message', { data })) }
    postMessage({ frame, backend, width, height, measure, strength }) {
      if (backend) {
        this.backend = backend
        this.shape = [width, height]
        this.measure = measure
      }
      if (frame) {
        frames.push([frame.width, frame.height])
        this.strengths.push(strength)
      }
      full(this, frame)
    }
    terminate() { this.terminations++ }
  }
  const document = Object.assign(new EventTarget(), {
    body: { append() {} },
    createElement: name => name === 'video' ? video : new Canvas()
  })
  const environment = {
    document, navigator: { userAgentData: { mobile }, gpu: {} }, Worker, MediaStream: class {},
    MediaStreamTrackProcessor: processor, VideoFrame: class {},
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
  effect = await createBackgroundEffect(source, { mode, blurLevel, renderer, excludeRenderer, strictRenderer, outputHeight, detail,
    onMaskChange, autoContrast, signal, onError: error => errors.push(error.code) })
  return {
    source, video, frames, drawn, effect, errors, workers,
    snapshotSize: () => [snapshot.width, snapshot.height],
    outputSize: () => [output.width, output.height],
    async tick(now) {
      nextFrame(now)
      await flush()
    }
  }
}

function replyFrame(worker, frame, gpuMs, packed) {
  worker.reply(frame ? { output: { width: frame.width, height: frame.height, close() { this.closed = true } }, gpuMs, packed } : { ready: true })
}

test('the camera clock only delays early frames in an uneven 30 fps stream', () => {
  for (const spacing of [1000 / 30, 1000 / 24, 1000 / 15, 1000 / 60]) {
    const wait = cameraPacer()
    for (let i = 0; i < 90; i++) assert.equal(wait(i * spacing, i * spacing + 1), 0)
  }
  const wait = cameraPacer()
  let clock = 0, delays = 0
  for (let i = 0; i < 120; i++) {
    const delay = wait(clock, clock + 1)
    assert.ok(delay >= 0 && delay <= 12)
    if (i < 30) assert.equal(delay, 0)
    if (delay > 1) delays++
    clock += (i % 5 === 4) ? 46 : 30
  }
  assert.ok(delays > 50)
  assert.equal(wait(clock + 500, clock + 501), 0)
  assert.equal(wait(0, 1), 0)
})

test('a direct camera already paced to 24 fps preserves its uneven frames and still caps 60 fps', async t => {
  let pending
  const processor = class {
    constructor() {
      this.readable = { getReader: () => ({
        read: () => new Promise(resolve => { pending = resolve }),
        async cancel() { pending({ done: true }) },
        releaseLock() {}
      }) }
    }
  }
  const { source, drawn, errors } = await camera(t, { processor, mobile: false, outputHeight: 1080 })
  async function deliver(n) {
    pending({ value: {
      width: 1920, height: 1080, displayWidth: 1920, displayHeight: 1080,
      timestamp: Math.round(n * 1000000 / 60), close() {}
    } })
    await flush()
  }
  source.frameRate = 24
  const initial = drawn.length
  // Keep four frames of each five-frame group on a 30 fps source.
  for (let n = 0; n < 30; n++) if (n % 5 !== 4) await deliver(2 * n)
  assert.equal(drawn.length - initial, 24)
  await deliver(56)
  assert.equal(drawn.length - initial, 24)
  source.frameRate = 60
  const before = drawn.length
  for (let n = 0; n < 60; n++) await deliver(n)
  assert.equal(drawn.length - before, 30)
  assert.ok(source.settingsReads <= 6)
  assert.deepEqual(errors, [])
})

test('a direct hidden preview skips effect submissions and immediately resumes full cadence for viewers', async t => {
  let pending, released = 0
  const processor = class {
    constructor() {
      this.readable = { getReader: () => ({
        read: () => new Promise(resolve => { pending = resolve }),
        async cancel() { pending({ done: true }) },
        releaseLock() {}
      }) }
    }
  }
  const { drawn, effect, workers, errors } = await camera(t, { mobile: false, processor })
  const output = effect.track
  let n = 0
  async function second() {
    const before = drawn.length
    for (let i = 0; i < 30; i++) {
      pending({ value: {
        width: 1280, height: 720, displayWidth: 1280, displayHeight: 720,
        timestamp: Math.round(n++ * 1000000 / 30), close() { released++ }
      } })
      await flush()
    }
    assert.equal(released, n)
    return drawn.length - before
  }
  effect.setPreviewOnly(true)
  assert.equal(await second(), 30)
  document.hidden = true
  document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(await second(), 5)
  effect.setPreviewOnly(false)
  assert.equal(await second(), 30)
  effect.setPreviewOnly(true)
  assert.equal(await second(), 5)
  document.hidden = false
  document.dispatchEvent(new Event('visibilitychange'))
  assert.equal(await second(), 30)
  assert.equal(effect.track, output)
  assert.equal(workers.length, 1)
  assert.deepEqual(errors, [])
})

test('hidden fallback previews resume on a new viewer without waiting for an idle timer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const { effect, drawn, tick, errors } = await camera(t, { mobile: false })
  effect.setPreviewOnly(true)
  document.hidden = true
  document.dispatchEvent(new Event('visibilitychange'))
  async function advance(ms) {
    now += ms
    t.mock.timers.tick(ms)
    await flush()
  }
  await advance(200)
  assert.equal(drawn.length, 2)
  await advance(50)
  assert.equal(drawn.length, 2)
  effect.setPreviewOnly(false)
  await advance(34)
  assert.equal(drawn.length, 3)
  await advance(34)
  assert.equal(drawn.length, 4)
  document.hidden = false
  document.dispatchEvent(new Event('visibilitychange'))
  await tick(now + 34)
  assert.equal(drawn.length, 5)
  assert.deepEqual(errors, [])
})

test('direct reader takes one frame at a time and recovers a rejected transfer without exposing raw video', async t => {
  let pending, cancelled = 0
  const processor = class {
    constructor({ track, maxBufferSize }) {
      assert.equal(track.kind, 'video')
      assert.equal(maxBufferSize, 1)
      this.readable = { getReader: () => ({
        read: () => new Promise(resolve => { pending = resolve }),
        async cancel() { cancelled++ },
        releaseLock() {}
      }) }
    }
  }
  const { effect, source, drawn, workers, errors, tick, outputSize, snapshotSize } = await camera(t, {
    processor, mobile: false, outputHeight: 1080,
    full(worker, frame) {
      if (frame?.displayWidth) throw new Error('Frame transfer rejected')
      replyFrame(worker, frame)
    }
  })
  const track = effect.track
  assert.deepEqual(outputSize(), [1920, 1080])
  assert.deepEqual(snapshotSize(), [0, 0])
  const frame = { displayWidth: 1920, displayHeight: 1080, timestamp: 0, close() { this.closed = true } }
  pending({ value: frame })
  await flush()
  assert.equal(frame.closed, true)
  assert.equal(cancelled, 1)
  assert.equal(workers[0].terminations, 1)
  assert.equal(workers.length, 2)
  assert.equal(drawn.length, 1)
  effect.setOutputHeight(720)
  await tick(0)
  assert.deepEqual(outputSize(), [1280, 720])
  assert.deepEqual(snapshotSize(), [1280, 720])
  assert.ok(drawn.length === 2 && !drawn.includes(frame))
  assert.equal(track, effect.track)
  assert.notEqual(track, source)
  assert.deepEqual(errors, [])
})

for (const backend of ['webgl', 'webgpu']) {
  test(backend + ' upgrades and downshifts a full-frame effect without replacing its video track', async t => {
    let ms = 10
    const { workers, effect, tick, frames, drawn, errors } = await camera(t, {
      mobile: false, renderer: backend,
      full(worker, frame) { replyFrame(worker, frame, ms) }
    })
    const track = effect.track
    assert.equal(effect.backend, 'longpipe-' + backend)
    assert.equal(workers[0].measure, true)
    for (let i = 0; i < 13; i++) await tick(i * 34)
    const upgraded = [640, 384]
    assert.deepEqual(workers.map(w => w.shape), [[448, 256], upgraded])
    assert.equal(workers[0].terminations, 1)
    ms = 65
    for (let i = 13; i < 27; i++) await tick(i * 34)
    const sizes = [[448, 256], upgraded, [512, 288], [448, 256]]
    assert.deepEqual(workers.map(w => w.shape), sizes)
    assert.deepEqual(workers.map(w => w.terminations), [1, 1, 1, 0])
    assert.ok(workers.every(w => w.backend === backend))
    assert.ok(frames.every(([w, h]) => w === 1280 && h === 720))
    assert.equal(drawn.length, 28)
    assert.ok(drawn.every(frame => frame.closed))
    assert.equal(effect.track, track)
    assert.equal(track.readyState, 'live')
    assert.deepEqual(errors, [])
  })
}

for (const [detail, maxWidth] of [['auto',640],['light',448],['xl',1024]]) {
  test('desktop WebGL respects the ' + detail + ' detail ceiling and can lower it', async t => {
    const { effect, tick, workers, errors } = await camera(t, {
      detail, mobile:false, full(worker, frame) { replyFrame(worker,frame,8) }
    })
    const track = effect.track
    for (let i=1; i<60; i++) await tick(i*34)
    assert.equal(effect.maskWidth, maxWidth)
    assert.equal(Math.max(...workers.map(w => w.shape[0])), maxWidth)
    if (detail === 'auto') {
      effect.setOutputHeight(1080)
      await tick(60*34)
      await tick(61*34)
      assert.equal(effect.maskWidth, 448)
    }
    assert.equal(track, effect.track)
    assert.deepEqual(errors, [])
  })
}

test('XL needs a large source and full HD output for the largest mask', async t => {
  const { effect, tick, video, workers, errors } = await camera(t, {
    detail: 'xl', mobile: false, outputHeight: 1080,
    full(worker, frame) { replyFrame(worker, frame, 8) }
  })
  const track = effect.track
  for (let i = 1; i < 40; i++) await tick(i * 34)
  assert.equal(effect.maskWidth, 1280)
  assert.deepEqual(workers.at(-1).shape, [1280, 768])
  effect.setOutputHeight(720)
  for (let i = 40; i < 44; i++) await tick(i * 34)
  assert.equal(effect.maskWidth, 1024)
  video.videoWidth = 640
  video.videoHeight = 360
  for (let i = 44; i < 48; i++) await tick(i * 34)
  assert.equal(effect.maskWidth, 512)
  assert.equal(track, effect.track)
  assert.deepEqual(errors, [])
})

for (const [mobile, renderer] of [[true, 'webgl'], [false, 'webgpu']]) {
  test('saved XL preference cannot exceed the ' + (mobile ? 'mobile' : 'WebGPU') + ' ceiling', async t => {
    const { effect, tick, workers } = await camera(t, {
      detail: 'xl', mobile, renderer, full(worker, frame) { replyFrame(worker, frame, 8) }
    })
    for (let i = 1; i < 90; i++) await tick(i * 70)
    assert.equal(effect.maskWidth, 512)
    assert.ok(workers.every(worker => Math.max(...worker.shape) <= 512))
  })
}

test('failure to load the optional XL model preserves the running effect and downshifts', async t => {
  let ms=8
  const { effect, tick, workers, errors } = await camera(t, {
    detail:'xl', mobile:false, full(worker, frame) {
      if (worker.shape[0] === 1024) worker.reply({error:'model unavailable'})
      else replyFrame(worker,frame,ms)
    }
  })
  for (let i=1;i<70;i++) await tick(i*34)
  assert.equal(effect.maskWidth,640)
  assert.equal(workers.filter(w=>w.shape[0]===1024).length,1)
  ms=55
  for (let i=70;i<82;i++) await tick(i*34)
  assert.equal(effect.maskWidth,512)
  assert.equal(effect.track.readyState,'live')
  assert.deepEqual(errors,[])
})

test('automatic WebGPU keeps a packed mask under pressure and distinguishes a requested 720p ceiling', async t => {
  let ms = 60
  const { effect, tick, workers, outputSize, errors } = await camera(t, {
    mobile: false, renderer: 'webgpu', outputHeight: 1080,
    full(worker, frame) { replyFrame(worker, frame, ms, true) }
  })
  const track = effect.track
  for (let i = 0; i < 18; i++) await tick(i * 34)
  assert.equal(effect.maskWidth, 448)
  effect.samplePressure(1)
  effect.samplePressure(1)
  ms = 5
  for (let i = 18; i < 36; i++) await tick(i * 34)
  assert.deepEqual(outputSize(), [1280, 720])
  assert.equal(effect.maskWidth, 512)
  effect.setOutputHeight(720)
  for (let i = 36; i < 54; i++) await tick(i * 34)
  assert.equal(effect.maskWidth, 640)
  assert.deepEqual(workers.map(worker => worker.shape[0]), [448, 512, 640])
  assert.equal(effect.track, track)
  assert.deepEqual(errors, [])
})

test('WebGPU XL starts protected and adjusts to HD, portrait and a small source on one track', async t => {
  const widths = []
  let clock = 0
  t.mock.method(performance, 'now', () => clock)
  const { effect, video, workers, tick, errors, source } = await camera(t, {
    mobile: false, detail: 'xl-webgpu', renderer: 'webgpu', outputHeight: 1080,
    onMaskChange: width => widths.push(width),
    full(worker, frame) { replyFrame(worker, frame, 12) }
  })
  const track = effect.track
  assert.notEqual(track, source)
  assert.equal(effect.maskWidth, 448)
  async function advance(n) {
    for (let i = 0; i < n; i++) await tick(clock += 34)
  }
  await advance(1)
  assert.equal(effect.maskWidth, 448, 'warmup must never become the camera')
  await advance(60)
  assert.deepEqual(widths, [1024, 1280])
  effect.setOutputHeight(720)
  video.videoWidth = 1080
  video.videoHeight = 1920
  await advance(2)
  assert.deepEqual(workers.at(-1).shape, [640, 1024])
  effect.setOutputHeight(1080)
  await advance(60)
  assert.deepEqual(workers.at(-1).shape, [768, 1280])
  video.videoHeight = 900
  video.videoWidth = 640
  await advance(2)
  assert.deepEqual(widths, [1024, 1280, 1024, 1280, 512])
  assert.ok(workers.every(w => w.backend === 'webgpu'))
  assert.equal(track, effect.track)
  assert.deepEqual(errors, [])
})

test('failure during the optional WebGPU XL warmup never stops or retries the protected camera', async t => {
  const { effect, workers, tick, errors, drawn } = await camera(t, {
    mobile: false, detail: 'xl-webgpu', renderer: 'webgpu', outputHeight: 1080,
    full(worker, frame) {
      if (frame && worker.shape[0] >= 1024) worker.reply({ error: 'Unsupported shader' })
      else replyFrame(worker, frame, 7)
    }
  })
  for (let i = 0; i < 90; i++) await tick(i * 34)
  assert.deepEqual(workers.map(w => w.shape[0]), [448, 1024, 512])
  assert.equal(workers[1].terminations, 1)
  assert.equal(effect.track.readyState, 'live')
  assert.equal(effect.maskWidth, 512)
  assert.equal(drawn.length, 91)
  assert.deepEqual(errors, [])
})

test('under load the requested XL mask gets a chance at 720p before another rebuild', async t => {
  let clock = 0, cost = 15
  t.mock.method(performance, 'now', () => clock)
  const { effect, workers, tick, outputSize } = await camera(t, {
    mobile: false, detail: 'xl-webgpu', renderer: 'webgpu', outputHeight: 1080,
    full(worker, frame) { replyFrame(worker, frame, cost) }
  })
  for (let i = 0; i < 4; i++) await tick(clock += 34)
  assert.equal(effect.maskWidth, 1024)
  cost = 47
  for (let i = 0; i < 28; i++) await tick(clock += 56)
  assert.deepEqual(outputSize(), [1280, 720])
  assert.equal(effect.maskWidth, 1024)
  assert.equal(workers.length, 2)
  cost = 24
  for (let i = 0; i < 510; i++) await tick(clock += 34)
  assert.deepEqual(outputSize(), [1920, 1080])
  assert.equal(effect.maskWidth, 1024)
})

test('a failed 1024 downgrade from full XL can still recover on Small', async t => {
  let clock = 0, offline = false
  t.mock.method(performance, 'now', () => clock)
  const { effect, workers, tick, errors } = await camera(t, {
    mobile: false, detail: 'xl-webgpu', renderer: 'webgpu', outputHeight: 1080,
    full(worker, frame) {
      if (offline && worker.shape[0] === 1024) worker.reply({ error: 'Model unavailable' })
      else replyFrame(worker, frame, 15)
    }
  })
  const track = effect.track
  for (let i = 0; i < 60; i++) await tick(clock += 34)
  assert.equal(effect.maskWidth, 1280)
  offline = true
  effect.setOutputHeight(720)
  for (let i = 0; i < 50; i++) await tick(clock += 34)
  assert.deepEqual(workers.map(w => w.shape[0]), [448, 1024, 1280, 1024, 512])
  assert.equal(effect.maskWidth, 512)
  assert.equal(effect.track, track)
  assert.equal(track.readyState, 'live')
  assert.deepEqual(errors, [])
})

test('a saved WebGPU XL preference cannot enable XL on mobile', async t => {
  const { workers, tick } = await camera(t, {
    detail: 'xl-webgpu', renderer: 'webgpu', outputHeight: 1080,
    full(worker, frame) { replyFrame(worker, frame, 6) }
  })
  for (let i = 0; i < 100; i++) await tick(i * 70)
  assert.ok(workers.every(w => w.shape[0] <= 512))
})

test('a malformed first WebGPU output falls back to a working WebGL composite', async t => {
  const { workers, effect, video, tick, frames, outputSize } = await camera(t, {
    renderer: 'webgpu',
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
    mobile: false,
    full(worker, frame) {
      if (frame && worker.shape[0] >= 512) worker.reply({ error: 'insufficient memory' })
      else replyFrame(worker, frame, 8)
    }
  })
  for (let i = 0; i < 30; i++) await tick(i * 34)
  assert.deepEqual(workers.map(w => w.terminations), [0, 1, 1])
  assert.equal(effect.track.readyState, 'live')
  assert.deepEqual(errors, [])
})

test('startup closes both failed renderers instead of exposing an unprocessed track', async t => {
  const attempted = []
  await assert.rejects(camera(t, {
    full(worker) { attempted.push(worker); worker.reply({ error: 'load failed' }) }
  }), { code: 'model' })
  assert.deepEqual(attempted.map(w => w.backend), ['webgl', 'webgpu'])
  assert.deepEqual(attempted.map(w => w.terminations), [1, 1])
})

test('recovery skips the broken renderer and a strict benchmark cannot change renderer', async t => {
  const { effect, workers } = await camera(t, { excludeRenderer: 'webgl' })
  assert.equal(workers.length, 1)
  assert.equal(effect.backend, 'longpipe-webgpu')
  const attempts = []
  await assert.rejects(camera(t, {
    strictRenderer: true,
    full(worker) { attempts.push(worker.backend); worker.reply({ error: 'unsupported' }) }
  }), { code: 'model' })
  assert.deepEqual(attempts, ['webgl'])
})

test('blur levels change without creating another worker or outgoing track', async t => {
  const { effect, workers, tick, drawn } = await camera(t)
  const track = effect.track
  for (const [i, level] of ['very-low', 'low', 'medium', 'high', 'very-high', 'unknown'].entries()) {
    effect.setBlurLevel(level)
    await tick(i * 67)
  }
  assert.equal(workers.length, 1)
  assert.deepEqual(workers[0].strengths, [.15, .075, .15, .35, .55, 1, .15])
  assert.equal(effect.track, track)
  assert.equal(track.readyState, 'live')
  assert.equal(drawn.length, 7)
})

test('a failed live frame stops the output without forwarding the input', async t => {
  let sent = 0
  const { effect, source, workers, tick, drawn, errors } = await camera(t, {
    full(worker, frame) {
      if (frame && ++sent > 1) worker.reply({ error: 'GPU device lost' })
      else replyFrame(worker, frame)
    }
  })
  await tick(0)
  assert.equal(workers[0].terminations, 1)
  assert.equal(effect.track.readyState, 'ended')
  assert.equal(source.readyState, 'live')
  assert.deepEqual(errors, ['processing'])
  assert.equal(drawn.length, 1)
})

test('mobile effects limit inference as well as output, and resize on rotation', async t => {
  const { source, effect, frames, video, outputSize, tick, errors } = await camera(t)
  assert.notEqual(effect.track, source)
  assert.equal(effect.track.frameRate, 15)
  assert.deepEqual(outputSize(), [852, 480])
  assert.deepEqual(frames, [[852, 480]])
  await tick(0)
  await tick(33)
  assert.equal(frames.length, 2)
  video.videoWidth = 720
  video.videoHeight = 1280
  await tick(67)
  assert.equal(frames.length, 3)
  assert.deepEqual(frames.at(-1), [480, 852])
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
  const { effect, workers, frames, video, tick, outputSize } = await camera(t, { mode: 'replace' })
  assert.equal(effect.backend, 'longpipe-webgl')
  assert.deepEqual(workers[0].shape, [384, 224])
  video.videoWidth = 720
  video.videoHeight = 1280
  await tick(0)
  assert.deepEqual(frames.at(-1), [480, 852])
  assert.deepEqual(outputSize(), [480, 852])
})

test('desktop GPU effects rotate the detailed matte and keep the camera aspect ratio', async t => {
  const { frames, workers, video, tick, outputSize } = await camera(t, { mobile: false, mode: 'replace' })
  assert.deepEqual(workers[0].shape, [448, 256])
  video.videoWidth = 900
  video.videoHeight = 1200
  await tick(0)
  assert.deepEqual(frames.at(-1), [720, 960])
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
    mobile: false,
    full(worker, frame) {
      if (worker.shape[0] !== 384 || frame) replyFrame(worker, frame, 45)
    }
  })
  for (let i = 0; i < 6; i++) await state.tick(i * 34)
  assert.equal(state.workers.length, 2)
  assert.deepEqual(state.workers[1].shape, [384, 224])
  return state
}

test('the active camera keeps streaming while a replacement worker warms up', async t => {
  const { tick, frames, workers, effect, errors } = await pendingSwitch(t)
  await tick(204)
  assert.equal(workers[0].terminations, 0)
  assert.deepEqual(frames.at(-1), [1280, 720])
  workers[1].reply({ ready: true })
  await flush()
  await tick(238)
  assert.deepEqual(frames.at(-1), [1280, 720])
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
  assert.deepEqual(frames.at(-1), [1280, 720])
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
  assert.deepEqual(frames.at(-1), [720, 1280])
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

test('a camera canceled before its first frame closes the already started color worker', async t => {
  const controller = new AbortController()
  let opening
  const effect = camera(t, {
    mode: 'off', autoContrast: true, signal: controller.signal,
    play: () => new Promise(() => {}),
    full(worker, frame) {
      assert.equal(frame, undefined)
      opening = worker
      worker.reply({ ready: true })
      setImmediate(() => controller.abort())
    }
  })
  await assert.rejects(effect, { name: 'AbortError' })
  assert.equal(opening.terminations, 1)
})

test('a failed color worker can fall back while the first camera frame is still pending', async t => {
  let show
  const ready = new Promise(resolve => { show = resolve })
  const { workers, drawn, effect } = await camera(t, {
    mode: 'off', autoContrast: true, play: () => ready,
    full(worker, frame) {
      if (worker.backend === 'webgl') {
        worker.reply({ error: 'startup failed' })
        setImmediate(show)
      } else replyFrame(worker, frame)
    }
  })
  assert.equal(effect.backend, 'longpipe-webgpu')
  assert.equal(workers[0].terminations, 1)
  assert.equal(drawn.length, 1)
})
