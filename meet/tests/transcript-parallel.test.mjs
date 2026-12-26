import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as tick } from 'node:timers/promises'
import { newTranscript, transcribe, estimateSpeech, possibleCrosstalk } from '../transcript.js'
import { ServiceError } from '../ai-services.js'

function simulation(counts = [5], provider = 'openai', concurrency) {
  const files = { durationMs: 120000, microphones: counts.map((count, index) =>
    ({ offsetMs: 0, label: 'Mic ' + index, blob: Array.from({ length: count }, (_, i) =>
      ({ startMs: i * 1000, endMs: i * 1000 + 900, blob: index + '/' + i })) })) }
  const notes = newTranscript()
  const calls = [], progress = []
  const pending = new Map()
  async function* clips(items) { yield* items }
  function recognize(service, id, signal) {
    assert.equal(service, provider)
    signal.throwIfAborted()
    assert.ok(!pending.has(id))
    calls.push(id)
    return new Promise((resolve, reject) => {
      const cancel = () => close(signal.reason)
      function close(error) {
        signal.removeEventListener('abort', cancel)
        pending.delete(id)
        if (error) reject(error)
        else resolve({ text: id })
      }
      pending.set(id, close)
      signal.addEventListener('abort', cancel, { once: true })
    })
  }
  function start(signal = new AbortController().signal) {
    progress.length = 0
    return transcribe(files, notes, provider, signal, (i, n, part) => progress.push((i - 1 + part) / n),
      clips, recognize, concurrency)
  }
  async function estimate() {
    return estimateSpeech(files, notes, new AbortController().signal, () => {}, clips)
  }
  return { files, notes, calls, progress, pending, start, estimate }
}

test('first upload gates the pool and overlapping cues keep microphone order across races', async () => {
  const { start, pending, calls, progress, notes, estimate } = simulation([2, 0, 2, 2])
  notes.estimate = await estimate()
  const work = start()
  await tick()
  assert.deepEqual(calls, ['0/0'])
  pending.get('0/0')()
  await tick()
  assert.deepEqual([...pending.keys()], ['0/1', '2/0', '2/1'])
  pending.get('2/1')()
  pending.get('2/0')()
  await tick()
  assert.equal(notes.track, 0)
  assert.equal(notes.clips, 1)
  assert.equal(notes.receipts.size, 2)
  assert.deepEqual([...pending.keys()], ['0/1', '3/0', '3/1'])
  pending.get('3/1')()
  pending.get('0/1')()
  pending.get('3/0')()
  await work
  assert.equal(notes.receipts.size, 0)
  assert.equal(notes.complete, true)
  assert.equal(notes.track, 4)
  assert.deepEqual(notes.estimate, { count: 0, ms: 0, seconds: 0 })
  assert.deepEqual(notes.cues.map(c => c.text), ['0/0', '2/0', '3/0', '0/1', '2/1', '3/1'])
  assert.ok(progress.every((v, i) => !i || v >= progress[i - 1]))
})

test('a rate limit stops new work and manual resume skips late successes across tracks', async () => {
  const { start, pending, notes, estimate, calls } = simulation([2, 2, 2])
  notes.estimate = await estimate()
  const work = start()
  await tick()
  pending.get('0/0')()
  await tick()
  const error = new ServiceError('rate limit')
  const failed = assert.rejects(work, e => e === error)
  pending.get('0/1')(error)
  await tick()
  assert.deepEqual(calls, ['0/0', '0/1', '1/0', '1/1'])
  pending.get('1/1')()
  pending.get('1/0')()
  await failed
  assert.equal(notes.complete, false)
  assert.equal(notes.parallel, false)
  assert.equal(notes.receipts.size, 2)
  assert.deepEqual(notes.estimate, { count: 3, ms: 2700, seconds: 3 })
  assert.deepEqual(await estimate(), notes.estimate)
  const resumed = start()
  for (const id of ['0/1', '2/0', '2/1']) {
    await tick()
    assert.deepEqual([...pending.keys()], [id])
    pending.get(id)()
  }
  await resumed
  assert.equal(notes.receipts.size, 0)
  assert.equal(notes.cues.length, 6)
  assert.equal(notes.estimate.count, 0)
  assert.equal(new Set(notes.cues.map(c => c.text)).size, 6)
})

test('cancel aborts all outstanding requests and preserves a sparse receipt even when timing changes', async () => {
  const { start, files, pending, notes, calls, estimate } = simulation([6])
  const stop = new AbortController()
  const work = start(stop.signal)
  await tick()
  pending.get('0/0')()
  await tick()
  pending.get('0/3')()
  await tick()
  assert.equal(pending.size, 3)
  stop.abort()
  await assert.rejects(work, { name: 'AbortError' })
  assert.equal(pending.size, 0)
  assert.equal(notes.receipts.size, 1)
  assert.equal(notes.clips, 1)
  assert.equal(notes.unsaved, true)
  assert.deepEqual(await estimate(), { count: 4, ms: 3600, seconds: 4 })
  const items = files.microphones[0].blob
  items[3].endMs++
  await assert.rejects(estimate, { name: 'EncodingError' })
  items[3].endMs--
  files.microphones[0].blob = items.slice(0, 3)
  await assert.rejects(estimate, { name: 'EncodingError' })
  files.microphones[0].blob = items
  const resume = start()
  for (const id of ['0/1', '0/2', '0/4', '0/5']) {
    await tick()
    pending.get(id)()
  }
  await resume
  assert.equal(calls.filter(id => id === '0/3').length, 1)
  assert.equal(notes.cues.length, 6)
})

test('no speculative requests on a bad key, a serial provider or a serial user preference', async () => {
  for (const provider of ['openai', 'openrouter']) {
    const { start, pending, calls, notes } = simulation([5], provider)
    const failed = assert.rejects(start(), ServiceError)
    await tick()
    pending.get('0/0')(new ServiceError('bad key'))
    await failed
    assert.equal(calls.length, 1)
    assert.equal(notes.cues.length, 0)
    notes.parallel = provider === 'openrouter'
    const work = start()
    for (let i = 0; i < 5; i++) {
      await tick()
      assert.deepEqual([...pending.keys()], ['0/' + i])
      pending.get('0/' + i)()
    }
    await work
  }
})

test('look ahead just one local clip after validation, even across a microphone change', async () => {
  for (const width of [1, 3]) {
    const { files, notes } = simulation([width + 1, 3])
    const prepared = [], sent = [], pending = []
    async function* prepare(items) {
      for (const clip of items) {
        prepared.push(clip.blob)
        yield clip
      }
    }
    const controller = new AbortController()
    const work = transcribe(files, notes, 'openai', controller.signal, () => {}, prepare,
      (_, id) => new Promise((resolve, reject) => {
        sent.push(id)
        pending.push({ resolve: () => resolve({ text: id }), reject })
      }), width)
    await tick()
    assert.deepEqual(prepared, ['0/0'])
    assert.deepEqual(sent, ['0/0'])
    pending.shift().resolve()
    await tick()
    assert.equal(sent.length, width + 1)
    assert.deepEqual(prepared, [...sent, '1/0'])
    const failed = assert.rejects(work, ServiceError)
    pending.shift().reject(new ServiceError('rate limited'))
    await tick()
    pending.forEach(job => job.resolve())
    await failed
    assert.equal(sent.length, width + 1)
    assert.equal(notes.cues.length, width)
    assert.equal(notes.track, 0)
    assert.equal(notes.clips, 1)
  }
})

test('bound metadata behind a slow clip and cap requested width', async () => {
  const { start, pending, calls } = simulation([100], 'openai', 100)
  const stop = new AbortController()
  const work = start(stop.signal)
  await tick()
  pending.get('0/0')()
  await tick()
  assert.equal(pending.size, 4)
  for (let n = 0; n < 32; n++) {
    for (const [id, finish] of pending) if (id !== '0/1') finish()
    await tick()
    assert.ok(pending.size <= 4)
  }
  assert.ok(calls.length < 27)
  stop.abort()
  await assert.rejects(work, { name: 'AbortError' })
})

test('warn only for substantial shared phrases near the same time on separate mics', () => {
  const cue = { speaker: 'A', start: 0, end: 1000, text: 'Can we finish reviewing this design?' }
  const other = { speaker: 'B', start: 700, end: 5000, text: 'Yes. Can we finish reviewing this design.' }
  assert.equal(possibleCrosstalk([cue, other]), true)
  for (const delta of [{ speaker: 'A' }, { start: 4000 }, { text: 'Yes.' }]) {
    assert.equal(possibleCrosstalk([cue, { ...other, ...delta }]), false)
  }
})

test('a crosstalk warning survives different cue boundaries without stitching separate turns', () => {
  const phrase = '一二三四五六七八九十一二三四五六七八九十一二'
  const pair = (speaker, at, gap = 0) => [
    { speaker, start: 0, end: 450, text: phrase.slice(0, at) },
    { speaker, start: 450 + gap, end: 1500, text: phrase.slice(at) },
  ]
  for (let i = 1; i < phrase.length; i++) {
    for (let j = 1; j < phrase.length; j++) {
      const cues = [...pair('A', i), ...pair('B', j)].sort((a, b) => a.start - b.start)
      assert.ok(possibleCrosstalk(cues))
      cues[3].text = cues[3].text.slice(0, -1) + '三'
      assert.equal(possibleCrosstalk(cues), false)
    }
  }
  assert.equal(possibleCrosstalk([...pair('A', 10), ...pair('B', 12, 800)].sort((a, b) => a.start - b.start)), false)
})

test('the 22-character threshold applies at every offset, including repeated near matches', () => {
  const text = 'abcdefghijklmnopqrstuv'
  for (let i = 0; i < 17; i++) {
    for (let j = 0; j < 17; j++) {
      const a = { start: 0, end: 950, speaker: 'A', text: 'x'.repeat(i) + text + 'y' }
      const b = { start: 0, end: 950, speaker: 'B', text: ('z'.repeat(j) + text + 'w').toUpperCase() }
      assert.equal(possibleCrosstalk([a, b]), true)
      b.text = b.text.replace('V', 'Z')
      assert.equal(possibleCrosstalk([a, b]), false)
      b.text += text
      assert.equal(possibleCrosstalk([a, b]), true)
    }
  }
})

test('in-flight uploads are reserved against both estimated clip and duration limits', async () => {
  for (const delta of [{ count: 2 }, { ms: 1800 }, { seconds: 2 }]) {
    const { start, pending, notes, calls, estimate } = simulation([5])
    notes.estimate = { ...await estimate(), ...delta }
    const failed = assert.rejects(start(), { name: 'EncodingError' })
    await tick()
    pending.get('0/0')()
    await tick()
    assert.deepEqual([...pending.keys()], ['0/1'])
    pending.get('0/1')()
    await failed
    assert.deepEqual(calls, ['0/0', '0/1'])
    assert.equal(notes.complete, false)
    assert.equal(notes.clips, 2)
    assert.equal(notes.cues.length, 2)
  }
})

test('a stop racing the last response can finish without another request', async () => {
  const { start, pending, notes, calls, estimate } = simulation([1])
  notes.estimate = await estimate()
  const stop = new AbortController()
  const failed = assert.rejects(start(stop.signal), { name: 'AbortError' })
  await tick()
  pending.get('0/0')()
  stop.abort()
  await failed
  assert.equal(notes.estimate.count, 0)
  assert.equal(notes.cues.length, 1)
  await start()
  assert.equal(notes.complete, true)
  assert.deepEqual(calls, ['0/0'])
})
