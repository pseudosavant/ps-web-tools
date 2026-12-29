import assert from 'node:assert/strict'
import { test } from 'node:test'
import { meetingArchive, openTranscript } from '../meeting-archive.js'
import { recordingPressure } from '../recording-audio.js'
import { recordingFiles } from '../recording-files.js'
import { openRecording, recordingDate } from '../recording-import.js'
import { editCue, estimateSpeech, newTranscript, transcribe } from '../transcript.js'
import { transcriptionFiles } from '../transcript-inputs.js'
import { prepareTranscript } from '../transcript-layout.js'

function sample() {
  const microphones = ['', 'Amy', 'Amy', 'A/B', 'AB'].map((label, i) => ({
    label, offsetMs: i * 100,
    blob: new Blob([Uint8Array.of(26, 69, 223, 163, 159, 66, 134, 129, i)], { type: 'audio/webm' }),
  }))
  const files = recordingFiles(microphones, 12500, [{ atMs: 1000, durationMs: 5500 }])
  const notes = { ...newTranscript(), excluded: new Set([0]), key: 'private-key', room: 'private-link' }
  return { files, notes }
}

async function* clips(blob, signal, progress, skip = () => false) {
  const mic = new Uint8Array(await blob.arrayBuffer()).at(-1)
  for (let i = 0; i < 3; i++) {
    const id = mic + '/' + (i + 1)
    yield { startMs: 2000 * i, endMs: 2000 * i + 1800, blob: skip(i + 1) ? null : id }
  }
}

const noOp = () => {}
const signal = () => new AbortController().signal
function run(take, post = (_, id) => ({ text: id })) {
  return transcribe(transcriptionFiles(take), take.notes, 'openai', signal(), noOp, clips, post)
}

async function reopen(blob) {
  const files = await openRecording(blob)
  const notes = await openTranscript(files)
  return { files, notes }
}

// Read stored entries independently of the app importer. Ensure that the
// user-visible exports actually match the editable data in the ZIP.
async function entries(blob) {
  const result = new Map()
  const bytes = Buffer.from(await blob.arrayBuffer())
  let pos = 0
  while (bytes.readUInt32LE(pos) === 0x04034b50) {
    const size = bytes.readUInt32LE(pos + 18)
    const start = pos + 30 + bytes.readUInt16LE(pos + 26)
    result.set(bytes.toString('utf8', pos + 30, start), bytes.subarray(start, start + size))
    pos = start + size
  }
  return result
}

test('a portable partial transcript resumes only outstanding clips after a failure and two late replies', async () => {
  const take = sample()
  let reject
  await assert.rejects(run(take, (_, id) => {
    if (id === '2/2') return new Promise((_, fail) => { reject = fail })
    if (id === '3/1') reject(Error('provider unavailable'))
    return { text: id }
  }), /provider unavailable/)
  assert.equal(take.notes.complete, false)
  assert.equal(take.notes.receipts.size, 2)
  const archive = await meetingArchive(take)
  const restored = await reopen(archive)
  assert.deepEqual(restored.notes.receipts, take.notes.receipts)
  assert.deepEqual(restored.notes.cues, take.notes.cues)
  assert.deepEqual(restored.notes.excluded, new Set([0]))
  assert.equal(restored.notes.verify, true)
  assert.equal(restored.notes.parallel, false)
  const files = transcriptionFiles(restored)
  assert.deepEqual(files.microphones.map(m => m.label), ['Amy (2)', 'A/B', 'AB'])
  const estimate = await estimateSpeech(files, restored.notes, signal(), noOp, clips)
  assert.equal(estimate.count, 6)
  const calls = []
  restored.notes.estimate = estimate
  await run(restored, (_, id) => {
    calls.push(id)
    return { text: id }
  })
  assert.deepEqual(calls, ['2/2', '3/2', '3/3', '4/1', '4/2', '4/3'])
  assert.equal(restored.notes.complete, true)
  assert.equal(restored.notes.cues.length, 9)
  const full = sample()
  await run(full)
  assert.deepEqual(restored.notes.cues, full.notes.cues)
  const filesInZip = await entries(archive)
  assert.equal(filesInZip.has('summary.txt'), false)
  assert.equal(filesInZip.has('transcript.srt'), true)
  assert.doesNotMatch(await archive.text(), /private-key|private-link/)
})

test('changed decoding boundaries stop the local verification of a reopened partial transcript', async () => {
  const take = sample()
  take.notes.parallel = false
  await assert.rejects(run(take, (_, id) => {
    if (id === '2/2') throw Error('stop')
    return { text: '' }
  }))
  const archive = await meetingArchive(take)
  assert.equal((await entries(archive)).has('transcript.txt'), false)
  const restored = await reopen(archive)
  assert.equal(restored.notes.clips, 1)
  assert.equal(restored.notes.cues.length, 0)
  async function* changed() { yield { startMs: 0, endMs: 1600 } }
  await assert.rejects(estimateSpeech(transcriptionFiles(restored), restored.notes, signal(), noOp, changed),
    { name: 'EncodingError' })
})

test('edits are local, invalidate summaries and update every output without changing original mic tracks', async () => {
  const take = sample()
  await run(take)
  const { notes, files } = take
  notes.summary = 'Old name'
  notes.summarySaved = true
  notes.saved = notes.cues.length
  const cue = notes.cues.find(cue => cue.speaker === 'Amy (2)')
  for (const name of ['Amy', 'AB', '\n']) assert.equal(editCue(take, cue, name, 'new'), false)
  assert.equal(editCue(take, cue, 'Valid', '  '), false)
  assert.equal(notes.summary, 'Old name')
  assert.equal(editCue(take, cue, '  Éva 🐈 ', ' A\n  line --> <tag> '), true)
  assert.equal(notes.summary, '')
  assert.equal(notes.summarySaved, false)
  assert.equal(notes.unsaved, true)
  assert.equal(notes.saved, 0)
  assert.equal(cue.text, 'A line → <tag>')
  assert.equal(notes.cues.filter(cue => cue.speaker === 'Éva 🐈').length, 3)
  notes.summary = '## Decisions\n- Approved [00:00:00] <b>today</b>'
  const archive = await meetingArchive(take)
  const contents = await entries(archive)
  assert.equal(files.microphones[1].label, 'Amy')
  assert.ok(contents.has('02-Éva.webm'))
  const output = contents.get('transcript.srt').toString()
  assert.match(output, /Éva 🐈: A line → &lt;tag&gt;/)
  assert.doesNotMatch(output, /<tag>/)
  for (const file of ['transcript.txt', 'transcript.vtt', 'summary.md']) assert.equal(contents.has(file), false)
  assert.match(contents.get('summary.txt').toString(), /Approved/)
  const restored = await reopen(archive)
  const legacy = ['transcription.json', 'transcript.txt', 'transcript.srt', 'transcript.vtt', 'summary.txt', 'summary.md']
    .map(name => ({ name, blob: new Blob([contents.get(name) ?? 'Old export']) }))
  const older = await reopen(await files.archive({}, legacy))
  assert.deepEqual(older.notes.cues, notes.cues)
  assert.equal(older.notes.summary, notes.summary)
  assert.deepEqual(restored.notes.cues, notes.cues)
  assert.deepEqual(restored.files.gaps, files.gaps)
  assert.deepEqual(restored.files.microphones.map(m => m.offsetMs), files.microphones.map(m => m.offsetMs))
  assert.equal(restored.notes.summary, notes.summary)
  assert.equal(restored.notes.verify, false)
  assert.equal(restored.notes.saved, notes.cues.length)
  assert.equal(restored.notes.unsaved, false)
  assert.equal(restored.notes.complete, true)
  assert.deepEqual((await reopen(await meetingArchive(restored))).notes.cues, notes.cues)
  assert.equal((await reopen(await files.archive())).notes, undefined)
  const date = recordingDate({ name: 'room-to-meet-2026-12-22T15-36-48-meeting.zip' })
  assert.equal(date.toISOString(), '2026-12-22T15:36:48.000Z')
})

test('a meeting ZIP preserves precise paragraph splits and rebuilds the original turn for regeneration', async () => {
  const take = sample()
  const text = 'Before the change, we had two project teams. Now we have four. 接下来我们谈预算。'
  const original = [{ speaker: 'Amy (2)', start: 1200, end: 12500, text: text + ' Further context.'.repeat(5) }]
  const plan = prepareTranscript(original, take.files.gaps)
  const cues = plan.layout(['Now we have', '接下来我们谈'])
  assert.equal(cues.length, 3)
  Object.assign(take.notes, { complete: true, track: 3, cues, summary: '## Overview\n- Four teams.' })
  const blob = await meetingArchive(take)
  const state = JSON.parse((await entries(blob)).get('transcription.json'))
  assert.deepEqual(state.paragraphs, [[1, ' '], [2, ' ']])
  const restored = await reopen(blob)
  assert.deepEqual(restored.notes.cues, cues)
  const again = prepareTranscript(restored.notes.cues, restored.files.gaps)
  assert.equal(again.input(), plan.input())
  assert.deepEqual(again.layout([]), original)
  for (const paragraphs of [[[0]], [[3]], [[1, 'extra words']], [[1], [1]], [[2], [1]]]) {
    const transcription = new Blob([JSON.stringify({ ...state, paragraphs })])
    await assert.rejects(openTranscript({ ...take.files, transcription }))
  }
})

test('malformed data, foreign members, corrupt captions and interrupted ZIP jobs fail closed', async () => {
  const take = sample()
  await run(take)
  const blob = await meetingArchive(take)
  const state = JSON.parse((await entries(blob)).get('transcription.json'))
  const files = take.files
  async function parse(extra) {
    return openTranscript({ ...files, transcription: new Blob([JSON.stringify({ ...state, ...extra })]) })
  }
  for (const bad of [{ track: -1 }, { track: 2 }, { version: 2 }, { names: ['A'] }, { names: ['A', 'A', 'B', 'C'] },
    { clips: 1 }, { excluded: [0, 7] }, { summary: {} }, { receipts: [[0, 2, 0, 1000]] },
    { cues: [[1, 0, 800, 'wrong origin']] }, { cues: [[0, 200, 800, 'excluded']] },
    { cues: [[1, 200, 14000, 'overrun']] }, { cues: [[1, 200, 500, 'bad\nline']] }]) await assert.rejects(parse(bad))
  const clean = await parse({ key: 'secret', busy: true, saved: 1234, parallel: true, room: 'secret' })
  assert.equal(clean.busy, false)
  assert.equal(clean.parallel, false)
  assert.equal(clean.saved, take.notes.cues.length)
  assert.doesNotMatch(JSON.stringify(clean), /secret/)
  const altered = Buffer.from(await blob.arrayBuffer())
  const cue = altered.indexOf(' --> ')
  assert.ok(cue > 0)
  altered[cue] ^= 1
  await assert.rejects(openRecording(new Blob([altered])))
  const extra = [{ name: 'foreign.json', blob: new Blob(['{}']) }]
  await assert.rejects(openRecording(await files.archive({}, extra)))
  const controller = new AbortController()
  await assert.rejects(meetingArchive(take, { signal: controller.signal, progress: () => controller.abort() }),
    { name: 'AbortError' })
})

test('storage warnings distinguish opted-in recovery, observed track growth and the recording limit', () => {
  const audio = { bytes: 0, microphones: 5, recovery: true }
  const low = { quota: 200000000, usage: 190000000 }
  const enough = { quota: 200000000, usage: 100000000 }
  assert.match(recordingPressure(audio, 0, low), /storage is low/)
  assert.equal(recordingPressure({ ...audio, recovery: false }, 0, low), '')
  assert.equal(recordingPressure(audio, 0, enough), '')
  assert.equal(recordingPressure(audio, 0), '')
  assert.equal(recordingPressure(audio, 0, {}), '')
  assert.match(recordingPressure({ ...audio, bytes: 20000000 }, 90000, enough), /storage is low/)
  assert.match(recordingPressure({ ...audio, failed: true }, 100000), /Could not save/)
  assert.match(recordingPressure({ ...audio, bytes: 3 * 1024 ** 3 - 1000000, recovery: false }, 40000000), /size limit/)
})
