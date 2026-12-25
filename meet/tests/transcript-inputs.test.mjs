import assert from 'node:assert/strict'
import { test } from 'node:test'
import { newTranscript, transcribe } from '../transcript.js'
import { estimateInputs, fixedInputs, setMicrophone, transcriptionFiles } from '../transcript-inputs.js'

function fixture() {
  const files = {
    durationMs: 7000,
    microphones: ['Alex', 'Alex', '', 'Alex (2)'].map((label, index) =>
      ({ label, blob: index, offsetMs: index * 25 })),
  }
  const take = { files, notes: newTranscript() }
  const scanned = []
  const signal = new AbortController().signal
  async function* clips(blob) {
    scanned.push(blob)
    if (blob === 2) return
    for (const startMs of [200, 1800, 3200, 4700]) {
      yield { startMs, endMs: startMs + 800, blob: [blob, startMs] }
    }
  }
  const estimate = (read = clips) => estimateInputs(take, signal, () => {}, read)
  return { take, notes: take.notes, signal, scanned, clips, estimate }
}

test('changing selected microphones reuses per-track totals and preserves the original speaker names', async () => {
  const { take, notes, scanned, estimate } = fixture()
  assert.equal(transcriptionFiles(take).microphones.length, 4)
  setMicrophone(take, 0, false)
  setMicrophone(take, 3, false)
  const selected = transcriptionFiles(take)
  assert.deepEqual(selected.microphones.map(row => row.label), ['Alex (2)', '#3'])
  assert.deepEqual(selected.microphones.map(row => row.blob), [1, 2])
  assert.equal(take.files.microphones[1].label, 'Alex')
  notes.estimate = await estimate()
  assert.deepEqual(notes.estimate, { count: 4, ms: 3200, seconds: 4 })
  assert.deepEqual(scanned, [1, 2])
  setMicrophone(take, 1, false)
  assert.deepEqual(notes.estimate, { count: 0, ms: 0, seconds: 0 })
  setMicrophone(take, 0, true)
  assert.equal(notes.estimate, undefined)
  setMicrophone(take, 3, true)
  notes.estimate = await estimate()
  assert.deepEqual(scanned, [1, 2, 0, 3])
  setMicrophone(take, 1, true)
  assert.deepEqual(notes.estimate, { count: 12, ms: 9600, seconds: 12 })
  assert.deepEqual(transcriptionFiles(take).microphones.map(row => row.label), ['Alex', 'Alex (2)', '#3', 'Alex (2) (2)'])
  for (let i = 0; i < 4; i++) setMicrophone(take, i, false)
  assert.equal(notes.estimate, undefined)
  assert.throws(() => transcriptionFiles(take), /No microphones/)
  await assert.rejects(estimate(), /No microphones/)
  setMicrophone(take, 'all', true)
  assert.equal(notes.estimate.count, 12)
  setMicrophone(take, 'all', false)
  assert.throws(() => transcriptionFiles(take), /No microphones/)
})

test('a stopped local scan caches only completed microphones', async () => {
  const { take, notes, estimate, clips, scanned } = fixture()
  await assert.rejects(estimate(async function* (blob) {
    if (blob === 1) throw Error('Stopped')
    yield* clips(blob)
  }), /Stopped/)
  assert.equal(notes.scans.length, 1)
  assert.equal(fixedInputs(notes), false)
  setMicrophone(take, 1, false)
  assert.deepEqual(await estimate(), { count: 8, ms: 6400, seconds: 8 })
  assert.deepEqual(scanned, [0, 2, 3])
})

test('retry cannot add an excluded microphone or resubmit an out-of-order success', async () => {
  const { take, notes, signal, estimate, clips } = fixture()
  setMicrophone(take, 0, false)
  setMicrophone(take, 3, false)
  notes.estimate = await estimate()
  const sent = []
  let fail = true
  async function recognize(provider, [mic, time]) {
    assert.equal(mic, 1)
    if (time === 1800 && fail) {
      fail = false
      await new Promise(resolve => setImmediate(resolve))
      throw Error('Try later')
    }
    sent.push(time)
    return { text: String(time) }
  }
  const run = () => transcribe(transcriptionFiles(take), notes, 'openai', signal, () => {}, clips, recognize)
  await assert.rejects(run(), /Try later/)
  assert.equal(fixedInputs(notes), true)
  assert.ok(notes.receipts.size)
  setMicrophone(take, 0, true)
  setMicrophone(take, 1, false)
  assert.deepEqual(transcriptionFiles(take).microphones.map(row => row.blob), [1, 2])
  assert.deepEqual(await estimate(), { count: 1, ms: 800, seconds: 1 })
  await run()
  assert.deepEqual(sent.sort((a, b) => a - b), [200, 1800, 3200, 4700])
  assert.deepEqual(notes.cues.map(cue => cue.start), [225, 1825, 3225, 4725])
  assert.ok(notes.cues.every(cue => cue.speaker === 'Alex (2)'))
  assert.equal(notes.estimate.count, 0)
})
