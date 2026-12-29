// Replay saved API responses over the original public/synthetic audio.
// Only aggregate errors leave this process. No network or API key required.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { captions, speakerTurns, timedCues } from '../transcript.js'
import { prepareTranscript } from '../transcript-layout.js'
import { score } from './clip-accuracy.mjs'

const [folder, log] = process.argv.slice(2)
const fixture = JSON.parse(await readFile(join(folder, 'meeting.json')))
const wav = await readFile(join(folder, 'meeting.wav'))
assert.equal(createHash('sha256').update(wav).digest('hex'), fixture.sha256.toLowerCase())
const trials = (await readFile(log, 'utf8')).trim().split(/\r?\n/).map(line => JSON.parse(line))
const samples = Float32Array.from({ length: (wav.length - 44) / 2 }, (_, i) => wav.readInt16LE(44 + 2 * i) / 32768)
const power = samples.reduce((sum, v) => sum + v * v, 0) / samples.length
// Keep recognition and clip boundaries fixed. Change only the signal
// supplied to the timing step, with reproducible additive white noise.
function powerTrack(snr) {
  const amplitude = Math.sqrt(3 * power) / 10 ** (snr / 20)
  let seed = 27
  const frames = new Float32Array(Math.ceil(samples.length / 320))
  for (let i = 0; i < frames.length; i++) {
    const at = i * 320, end = Math.min(samples.length, at + 320)
    let total = 0
    for (let j = at; j < end; j++) {
      seed = seed * 16807 % 2147483647
      total += (samples[j] + amplitude * (seed / 2147483647 * 2 - 1)) ** 2
    }
    frames[i] = total / 320
  }
  return frames
}
const levels = new Map([Infinity, 20, 10, 5, 0].map(snr => [snr, powerTrack(snr)]))
function energy({ startMs, endMs }, snr = Infinity) {
  assert.equal(startMs % 20, 0)
  return levels.get(snr).subarray(startMs / 20, Math.ceil(endMs / 20))
}

function stats(values) {
  values.sort((a,b) => a - b)
  const count = values.length
  if (!count) return { count }
  return { count, median: (values[(count - 1) >> 1] + values[count >> 1]) / 2,
    p95: values[Math.ceil(count * .95) - 1], within250: values.filter(x => x <= 250).length }
}

function srtRows(cues) {
  const time = s => s.split(/[:,]/).reduce((ms, x, i) => ms * (i === 3 ? 1000 : 60) + Number(x), 0)
  return captions(cues, 'srt').trim().split('\r\n\r\n').map(row => {
    const [, span, line] = row.split('\r\n')
    const [startMs, endMs] = span.split(' --> ').map(time)
    return { startMs, endMs, text: line.slice('Mic: '.length) }
  })
}
const rows = cues => cues.map(({ text, start, end }) => ({ text, startMs: start, endMs: end }))
function check(cues) {
  const plan = prepareTranscript(cues)
  const timed = score(fixture.sentences, rows(cues))
  const srt = score(fixture.sentences, srtRows(cues))
  // Hold paragraph openings constant without asking for another summary.
  const paragraphs = score(fixture.sentences, rows(speakerTurns(plan.layout([]))))
  return { input: plan.input(), edits: timed.edits, onsets: timed.timingMs,
    subtitles: srt.rowTimingMs, paragraphs: paragraphs.rowTimingMs }
}

for (const cap of new Set(trials.map(t => t.cap))) {
  const runs = trials.filter(t => t.cap === cap)
  const before = [], after = [], costs = []
  const noise = { 20: [], 10: [], 5: [], 0: [] }
  for (const trial of runs) {
    assert.equal(trial.sha256, fixture.sha256)
    const clips = trial.clips.map(c => ({ ...c, energy: energy(c) }))
    const render = (c, enabled) => timedCues('Mic', c.startMs, c.endMs, { text: c.text }, enabled ? c.energy : undefined)
    const old = check(clips.flatMap(c => render(c, false)))
    const current = check(clips.flatMap(c => render(c, true)))
    assert.equal(current.input, old.input)
    assert.equal(current.edits, old.edits)
    assert.equal(current.onsets.length, old.onsets.length)
    before.push(old)
    after.push(current)
    for (const [snr, errors] of Object.entries(noise)) {
      const noisy = clips.flatMap(c => render({ ...c, energy: energy(c, Number(snr)) }, true))
      assert.equal(prepareTranscript(noisy).input(), old.input)
      errors.push(...score(fixture.sentences, rows(noisy)).timingMs)
    }
    for (let i = 0; i < 10; i++) {
      for (const c of clips) {
        const start = performance.now()
        render(c, true)
        if (i) costs.push(Math.round((performance.now() - start) * 1000))
      }
    }
  }
  const output = { cap, runs: runs.length, cueMicroseconds: stats(costs) }
  output.noise = Object.fromEntries(Object.entries(noise).map(([snr, errors]) => [snr, stats(errors)]))
  for (const key of ['onsets', 'subtitles', 'paragraphs']) {
    output[key] = { text: stats(before.flatMap(r => r[key])), aligned: stats(after.flatMap(r => r[key])) }
  }
  console.log(JSON.stringify(output))
}
