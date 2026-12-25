import assert from 'node:assert/strict'
import test from 'node:test'
import { effectResolution, matteLimit, matteResolution } from '../background-models.js'

test('automatic HD masks require a capable desktop and a 720p output on WebGPU', () => {
  assert.equal(matteLimit(false, 'webgpu', 720, 'auto', true), 640)
  assert.equal(matteLimit(false, 'webgpu', 720, 'auto', false), 512)
  assert.equal(matteLimit(false, 'webgpu', 1080, 'auto', true), 512)
  assert.equal(matteLimit(true, 'webgpu', 720, 'auto', true), 512)
  assert.equal(matteLimit(false, 'webgpu', 720, 'light', true), 448)
  assert.equal(matteLimit(false, 'webgpu', 720, 'xl-webgpu', true), 1024)
  assert.equal(matteLimit(false, 'webgl', 720, 'auto'), 640)
  assert.equal(matteLimit(false, 'webgl', 1080, 'auto'), 448)
})

test('HD responds to sustained pressure and recovers gradually on the same output', () => {
  const limits = effectResolution(720, 1080)
  assert.equal(limits.height, 1080)
  limits.samplePressure(1, 0)
  limits.samplePressure(0, 1500)
  limits.samplePressure(1, 3000)
  assert.equal(limits.height, 1080)
  limits.samplePressure(1, 4500)
  assert.equal(limits.height, 720)
  limits.setHeight(1080)
  assert.equal(limits.height, 720)
  limits.samplePressure(0, 6000)
  for (let now = 6000; now < 19500; now += 34) limits.frame(1000 / 30, now)
  assert.equal(limits.height, 720)
  for (let now = 19500; now < 21500; now += 34) limits.frame(1000 / 30, now)
  assert.equal(limits.height, 1080)
  limits.setHeight(720)
  assert.equal(limits.height, 720)
})

test('mobile output obeys its default budget, missed delivery windows and manual changes', () => {
  const limits = effectResolution(480)
  assert.equal(limits.height, 480)
  limits.setHeight(1080)
  for (let i = 0; i <= 15; i++) limits.frame(1000 / 15, i * 67)
  assert.equal(limits.height, 1080)
  for (let i = 1; i <= 10; i++) limits.frame(1000 / 15, 1005 + i * 100)
  assert.equal(limits.height, 1080)
  for (let i = 1; i <= 10; i++) limits.frame(1000 / 15, 2005 + i * 100)
  assert.equal(limits.height, 480)
  limits.setHeight(720)
  limits.setHeight(1080)
  assert.equal(limits.height, 1080)
  limits.setHeight(2160)
  assert.equal(limits.height, 480)
})

function sample(resolution, count, ms, width = 1280, height = 720) {
  for (let i = 0; i < count; i++) resolution.sample(ms, width, height)
  return resolution.size.w
}

test('desktop uses a larger mask only after sustained GPU headroom', () => {
  const resolution = matteResolution(false)
  assert.deepEqual(resolution.size, { w: 448, h: 256 })
  for (const ms of [undefined, 0, -1, NaN, Infinity]) assert.equal(sample(resolution, 20, ms), 448)
  assert.equal(sample(resolution, 11, 10, 720, 1280), 448)
  assert.equal(sample(resolution, 1, 32), 448)
  assert.equal(sample(resolution, 11, 10, 720, 1280), 448)
  assert.equal(sample(resolution, 1, 10, 720, 1280), 512)
  assert.deepEqual(resolution.size, { w: 512, h: 288 })
  assert.equal(sample(resolution, 120, 7), 512)
})

test('desktop ignores short spikes and waits for sustained recovery after overload', () => {
  const resolution = matteResolution(false)
  assert.equal(sample(resolution, 3, 34), 448)
  assert.equal(sample(resolution, 6, 18), 448)
  assert.equal(sample(resolution, 6, 38), 384)
  assert.equal(sample(resolution, 30, 60), 384)
  assert.equal(sample(resolution, 29, 10), 384)
  assert.equal(sample(resolution, 1, 10), 448)
})

test('an active packed mask avoids the slower floating-point fallback under load', () => {
  const resolution = matteResolution(false)
  const probes = (count, ms, packed = true) => {
    for (let i = 0; i < count; i++) resolution.sample(ms, 1920, 1080, 1000 / 30, 512, packed)
    return resolution.size.w
  }
  assert.equal(probes(12, 8), 512)
  assert.equal(probes(6, 48), 448)
  assert.equal(probes(120, 48), 448)
  // A failed graph or driver fallback can still use the smaller mask.
  assert.equal(probes(6, 48, false), 384)
})

function packedFeed(cap) {
  const resolution = matteResolution(false)
  let now = 0
  return (frames, gap, gpuMs) => {
    for (let i = 0; i < frames; i++) {
      resolution.frame(1000 / 30, now += gap)
      if (i % 4 === 3) resolution.sample(gpuMs, 1280, 720, 1000 / 30, cap, true)
    }
    return resolution.size.w
  }
}

test('after 512 overload, fast probes alone cannot trigger another packed build', () => {
  for (const cap of [512, 640]) {
    const feed = packedFeed(cap)
    assert.equal(feed(80, 34, 8), cap)
    assert.equal(feed(240, 46, 55), 448)
    assert.equal(feed(640, 40, 8), 448)
    // Delivery recovers before the GPU has spare time to try a bigger mask.
    assert.equal(feed(320, 34, 28), 448)
    assert.equal(feed(96, 34, 8), 512)
    assert.equal(feed(96, 34, 8), cap)
  }
})

test('a failed packed retry waits longer only if the new graph fails quickly', () => {
  for (const [cap, smaller] of [[512, 448], [640, 512]]) {
    const feed = packedFeed(cap)
    assert.equal(feed(80, 34, 8), cap)
    assert.equal(feed(24, 46, 55), smaller)
    assert.equal(feed(240, 34, 8), cap)
    assert.equal(feed(24, 46, 55), smaller)
    assert.equal(feed(240, 34, 8), smaller)
    assert.equal(feed(120, 34, 8), cap)
    assert.equal(feed(480, 34, 8), cap)
    assert.equal(feed(24, 46, 55), smaller)
    assert.equal(feed(240, 34, 8), cap)
  }
})

test('packed mobile recovery still works without desktop delivery measurements', () => {
  const resolution = matteResolution(true)
  const probes = (count, ms) => {
    for (let i = 0; i < count; i++) {
      resolution.sample(ms, 1280, 720, 1000 / 30, 512, resolution.size.w >= 448)
    }
    return resolution.size.w
  }
  assert.equal(probes(48, 8), 512)
  for (let run = 0; run < 2; run++) {
    assert.equal(probes(6, 48), 448)
    assert.equal(probes(60, 8), 512)
  }
})

test('a smaller source still takes priority over the packed camera grid', () => {
  const resolution = matteResolution(false)
  resolution.sample(12, 224, 396, 1000 / 30, 512, true)
  assert.equal(resolution.size.w, 384)
})

test('a temporary output reduction preserves the selected ceiling for mask decisions', () => {
  const output = effectResolution(720, 1080)
  output.samplePressure(1, 20)
  output.samplePressure(1, 40)
  assert.equal(output.height, 720)
  assert.equal(output.targetHeight, 1080)
  assert.equal(matteLimit(false, 'webgpu', output.targetHeight, 'auto', true), 512)
  output.setHeight(720)
  assert.equal(output.targetHeight, 720)
  assert.equal(matteLimit(false, 'webgpu', output.targetHeight, 'auto', true), 640)
})

test('mobile starts small and needs twice as much sustained headroom for each upgrade', () => {
  const resolution = matteResolution(true)
  assert.equal(sample(resolution, 23, 4), 384)
  assert.equal(sample(resolution, 1, 4), 448)
  assert.equal(sample(resolution, 23, 4), 448)
  assert.equal(sample(resolution, 1, 4), 512)
  for (let i = 0; i < 6; i++) resolution.sample(46, 480, 852, 1000 / 15)
  assert.equal(resolution.size.w, 448)
  assert.equal(sample(resolution, 100, 80), 384)
})

test('a lower camera frame rate allows longer inference before stepping down', () => {
  const resolution = matteResolution(false)
  for (let i = 0; i < 16; i++) resolution.sample(45, 720, 1280, 1000 / 15)
  assert.equal(resolution.size.w, 448)
})

test('steady playback can reach HD despite slow fences and steps back on real frame loss', () => {
  const resolution = matteResolution(false)
  let now = 0
  function present(frames, elapsed, ms) {
    for (let i = 0; i < frames; i++) {
      resolution.frame(1000 / 30, now += elapsed)
      if (i % 4 === 3) resolution.sample(ms, 1280, 720, 1000 / 30, 640)
    }
  }
  present(90, 34, 28)
  assert.equal(resolution.size.w, 640)
  present(55, 48, 24)
  assert.equal(resolution.size.w, 512)
})

test('one slow warmup window cannot demote 640 but sustained frame loss still can', () => {
  const resolution = matteResolution(false)
  for (let i=0; i<12; i++) resolution.sample(10,1280,720,1000/30,640)
  assert.equal(resolution.size.w,640)
  let now = 0
  function present(frames, elapsed, gpuMs) {
    for(let i=0; i<frames; i++) {
      resolution.frame(1000/30, now += elapsed)
      if (i%4===3) resolution.sample(gpuMs,1280,720,1000/30,640)
    }
  }
  present(28,42,40)
  assert.equal(resolution.size.w,640)
  present(60,33,20)
  assert.equal(resolution.size.w,640)
  present(64,48,24)
  assert.equal(resolution.size.w,512)
  // An expensive but timely 512 must not immediately rebuild the HD model.
  present(400,33,29)
  assert.equal(resolution.size.w,512)
  present(48,33,18)
  assert.equal(resolution.size.w,640)
})

test('mask compilation restarts delivery windows without disabling pressure or sustained overload', () => {
  const output = effectResolution(720, 1080)
  function late(start) {
    for (let i = 0; i <= 21; i++) output.frame(1000 / 30, start + i * 50)
  }
  late(0)
  output.restartDelivery()
  late(2100)
  assert.equal(output.height, 1080)
  late(3200)
  assert.equal(output.height, 720)
  const transport = effectResolution(720, 1080)
  transport.samplePressure(1, 0)
  transport.restartDelivery()
  transport.samplePressure(1, 1000)
  transport.restartDelivery()
  assert.equal(transport.height, 720)
})

test('a reduced mask cannot qualify a packed XL pipeline for a simultaneous HD retry', () => {
  const output = effectResolution(720, 1080)
  output.preferDetail(0)
  let now = 0
  for (; now < 30000; now += 34) output.frame(1000 / 30, now, false)
  assert.equal(output.height, 720)
  for (; now < 33000; now += 34) output.frame(1000 / 30, now, true)
  assert.equal(output.height, 720)
  for (; now < 36500; now += 34) output.frame(1000 / 30, now, true)
  assert.equal(output.height, 1080)
  output.samplePressure(1, now)
  output.samplePressure(1, now + 1500)
  assert.equal(output.height, 720)
})

test('packed XL follows sustained cadence, skips the WebGL decoder and waits before recovering', () => {
  const resolution = matteResolution(false, undefined, true)
  let now = 0
  function present(n, elapsed, fence) {
    for (let i = 0; i < n; i++) {
      resolution.frame(1000 / 30, now += elapsed)
      if (i % 4 === 3) resolution.sample(fence, 1920, 1080, 1000 / 30, 1280)
      assert.notEqual(resolution.size.w, 640)
    }
  }
  present(4, 33, 15)
  assert.equal(resolution.size.w, 1024)
  present(112, 33, 25)
  assert.equal(resolution.size.w, 1024)
  present(80, 33, 15)
  assert.equal(resolution.size.w, 1280)
  present(96, 33, 55)
  assert.equal(resolution.size.w, 1280)
  present(64, 50, 29)
  assert.equal(resolution.size.w, 1024)
  present(64, 50, 29)
  assert.equal(resolution.size.w, 512)
  present(300, 33, 27)
  assert.equal(resolution.size.w, 512)
  present(80, 33, 12)
  assert.equal(resolution.size.w, 1024)
})

test('a small camera frame cannot trigger a larger network', () => {
  const resolution = matteResolution(false)
  assert.equal(sample(resolution, 80, 10, 180, 320), 384)
})
