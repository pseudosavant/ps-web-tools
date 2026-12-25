// Offline load test. No credentials, network, files or microphone required.
// Use BENCH_CLIPS and BENCH_SPEED to change the count or replay rate.
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { transcribe, estimateSpeech, newTranscript } from '../transcript.js'

const count = Number(process.env.BENCH_CLIPS || 112)
const speed = Number(process.env.BENCH_SPEED || 20)
assert.ok(Number.isInteger(count) && count >= 5 && count <= 100000 && speed > 0)
// Observed service times in milliseconds for one sequential pass of the
// public conversation.
const durations = [716, 310, 567, 400, 414, 472, 421, 327, 618, 964, 296, 324, 343, 902]
const files = {
  durationMs: Math.ceil(count / 5) * 10000,
  microphones: Array.from({ length: 5 }, (_, i) => ({ label: 'Mic ' + i, blob: i, offsetMs: 0 })),
}
async function* clips(mic) {
  for (let id = mic, startMs = 0; id < count; id += 5, startMs += 10000) {
    yield { startMs, endMs: startMs + 1000 * (1 + id % 8), blob: id }
  }
}
let reference, serialMs
async function run(width, withErrors = false) {
  const notes = newTranscript()
  const completed = new Set(), failures = new Set()
  let peak = 0, active = 0, attempts = 0, canceled = 0, resumed = 0, highWater = 0
  let stop, at, maxLag = 0
  const start = performance.now()
  const beginCPU = process.cpuUsage()
  async function recognize(_, id, signal) {
    assert.ok(!completed.has(id))
    attempts++
    const cancel = withErrors && attempts % 143 === 0
    peak = Math.max(peak, ++active)
    try {
      await delay(durations[id % durations.length] / speed, null, { signal })
      if (cancel) stop.abort()
      signal.throwIfAborted()
      if (withErrors && id % 89 === 9 && !failures.has(id)) {
        failures.add(id)
        throw Error('temporary')
      }
      completed.add(id)
      highWater = Math.max(highWater, process.memoryUsage().heapUsed)
      return { text: 'Clip ' + id }
    } catch (error) {
      if (signal.aborted) canceled++
      throw error
    } finally { active-- }
  }
  function progress(i, n, within) {
    const now = i - 1 + within
    assert.ok(now >= at && now <= n)
    at = now
    maxLag = Math.max(maxLag, notes.receipts.size)
  }
  while (!notes.complete) {
    stop = new AbortController()
    at = 0
    const estimate = await estimateSpeech(files, notes, stop.signal, () => {}, clips)
    assert.equal(estimate.count, count - completed.size)
    if (notes.estimate) assert.deepEqual(estimate, notes.estimate)
    notes.estimate = estimate
    try {
      // Each iteration simulates an explicit click to resume at the requested width.
      await transcribe(files, notes, 'openai', stop.signal, progress, clips, recognize, width)
    } catch (error) {
      if (!withErrors || (!stop.signal.aborted && error.message !== 'temporary')) throw error
      resumed++
      assert.ok(resumed < count)
    }
    assert.equal(active, 0)
    assert.equal(notes.cues.length, completed.size)
  }
  const elapsed = Math.round(performance.now() - start)
  const cpu = process.cpuUsage(beginCPU)
  serialMs ??= elapsed
  reference ??= notes.cues
  assert.deepEqual(notes.cues, reference)
  assert.equal(notes.estimate.count, 0)
  assert.equal(completed.size, count)
  assert.equal(attempts, count + failures.size + canceled)
  assert.equal(notes.receipts.size, 0)
  assert.ok(peak <= width)
  console.log(JSON.stringify({ count, width, speed, withErrors, elapsed, peak,
    speedup: +(serialMs / elapsed).toFixed(2), attempts, failures: failures.size, canceled, resumed,
    maxLag, heapMB: +(highWater / 1e6).toFixed(2), cpuMs: Math.round((cpu.user + cpu.system) / 1000) }))
}
for (const width of [1, 2, 3, 4]) await run(width)
await run(3, true)
