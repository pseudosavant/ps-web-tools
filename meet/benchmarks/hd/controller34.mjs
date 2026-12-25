// Run from meet/ with node benchmarks/hd/controller34.mjs.
// Simulate model decisions only. No camera, GPU or browser timing.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { matteResolution } from '../../background-models.js'

const previous = execFileSync('git', ['show', '76451222cb87f853eba3ae52c553d45b8b80eacf:meet/background-models.js'])
const control = await import('data:text/javascript;base64,' + previous.toString('base64'))
const period = 1000 / 30

// Values are [gap between displayed camera frames, time reported by
// the GPU fence] in milliseconds. Only the last case has a 1080p ceiling.
const profiles = {
  healthy: () => [period, 10],
  lateFence: () => [period, 28],
  lateCapture: () => [40, 12],
  slow640: width => width === 640 ? [43, 33] : [period, 20],
  slow512: width => width > 448 ? [46, 41] : [40, 18],
  busy448: width => width > 448 ? [46, 41] : [period, 27],
  fast448: width => width > 448 ? [41, 38] : [period, 18],
  fullHD: width => width > 448 ? [46, 41] : [40, 10],
}

function simulate(create, name, seed) {
  const cap = name === 'fullHD' ? 512 : 640
  const height = cap === 512 ? 1080 : 720
  const mask = create(false)
  const start = 10000
  const stop = 70000 + seed * 2200
  let now = 0, frame = 0, ready = 0, active = mask.size.w
  let requests = 0, weighted = 0, total = 0, recovery
  function jitter() {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0
    return seed / 2**32 - .5
  }
  while (now < stop + 60000) {
    const loaded = now >= start && now < stop
    const [gap, time] = loaded ? profiles[name](active) : profiles.healthy()
    const dt = gap + 2 * jitter()
    now += dt
    if (loaded) {
      weighted += dt * active
      total += dt
    }
    // Keep presenting on the old graph while a new worker warms up.
    if (ready) {
      if (now >= ready) {
        active = mask.size.w
        ready = 0
      }
    } else mask.frame(period, now)
    if (now >= stop) {
      if (active !== cap || ready) recovery = undefined
      else recovery ??= now - stop
    }
    if (++frame % 4 || ready) continue
    mask.sample(time + 4 * jitter(), height * 16 / 9, height, period, cap, true)
    if (mask.size.w !== active) {
      if (now < stop) requests++
      ready = now + 850
    }
  }
  assert.ok(Number.isFinite(recovery), name)
  return { requests, meanWidth: weighted / total, recovery }
}

console.log('profile,version,runs,meanBuildRequests,meanMaskWidth,meanRecoveryMs')
for (const name of Object.keys(profiles)) {
  for (const [version, create] of [['control', control.matteResolution], ['candidate', matteResolution]]) {
    const runs = Array.from({ length: 25 }, (_, i) => simulate(create, name, i + 1))
    const mean = key => +(runs.reduce((sum, r) => sum + r[key], 0) / runs.length).toFixed(2)
    console.log([name, version, runs.length, mean('requests'), mean('meanWidth'), mean('recovery')].join(','))
  }
}
