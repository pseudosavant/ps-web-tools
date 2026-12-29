// Offline comparison. See clip-boundaries.md for the synthetic WAV generator.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

const folder = process.argv[2]
assert(folder, 'Pass the output directory from paragraph-audio.py --make')

// Expose the private scoring functions only in this local benchmark.
function load(source) {
  return import('data:text/javascript;base64,' +
    Buffer.from(source + '\nexport { split, addFrames }').toString('base64'))
}
const versions = {
  baseline: await load(execFileSync('git', ['show', 'c58077f:meet/speech-audio.js'], { encoding: 'utf8' })),
  // Keep both sides of this pause-selection comparison at 25 seconds.
  adaptive: await load(execFileSync('git', ['show', '19958ec:meet/speech-audio.js'], { encoding: 'utf8' })),
}
const { addFrames } = versions.adaptive
const levels = samples => addFrames(samples, 0, [], 0).energy
const strategies = Object.keys(versions)
const trials = []
let samples
globalThis.OfflineAudioContext = class {
  async decodeAudioData() {
    return { numberOfChannels: 1, getChannelData: () => samples }
  }
}

// Distance from a simulated cut to the closest clean frame above a
// selected energy threshold. Measure both sides and keep the smaller.
function clearance(clean, at, power) {
  let left = at, right = at
  while (left > 0 && clean[left - 1] < power) left--
  while (right < clean.length && clean[right] < power) right++
  return Math.min(at - left, right - at) * 20
}

for (const lang of ['en', 'es', 'zh', 'hi']) {
  const wav = await readFile(join(folder, lang + '-60.wav'))
  assert.equal(wav.length, 44 + 60 * 16000 * 2)
  assert.equal(wav.toString('ascii', 8, 16), 'WAVEfmt ')
  assert.equal(wav.readUInt16LE(20), 1)
  assert.equal(wav.readUInt16LE(22), 1)
  assert.equal(wav.readUInt32LE(24), 16000)
  assert.equal(wav.readUInt16LE(34), 16)
  assert.equal(wav.toString('ascii', 36, 40), 'data')
  const original = Float32Array.from({ length: 60 * 16000 }, (_, i) => wav.readInt16LE(44 + i * 2) / 32768)
  const clean = levels(original)
  let seed = 1
  for (const noise of [0, .001, .01, .035, .05]) {
    samples = Float32Array.from(original, v => {
      seed = seed * 16807 % 2147483647
      return v + noise * (seed / 2147483647 * 2 - 1)
    })
    const energy = levels(samples)
    for (const strategy of strategies) {
      const { split, speechRanges } = versions[strategy]
      const cuts = []
      for (let at = 1250; at < energy.length - 16; at += 13) {
        const start = at - 1250
        const cut = split(energy, start, at)
        assert(cut > start && cut <= at)
        cuts.push({
          length: (cut - start) / 50,
          normal: clearance(clean, cut, 1e-4),
          sensitive: clearance(clean, cut, 1e-5),
        })
      }
      // Separately measure actual preflight on each uninterrupted file.
      // This includes the silence gate and per-request rounding.
      const ranges = await Array.fromAsync(speechRanges(new Blob()))
      let end = 0, seconds = 0, duration = 0
      for (const { startMs, endMs } of ranges) {
        assert(startMs >= end && endMs > startMs && endMs - startMs <= 25000)
        end = endMs
        duration += endMs - startMs
        seconds += Math.ceil((endMs - startMs) / 1000)
      }
      trials.push({ lang, noise, strategy, cuts, duration, seconds, requests: ranges.length })
    }
  }
}

function summarize(strategy, level) {
  const group = trials.filter(row => row.strategy === strategy && (level === 'all' || row.noise === level))
  const cuts = group.flatMap(row => row.cuts)
  const total = key => group.reduce((sum, row) => sum + row[key], 0)
  const mean = key => cuts.reduce((sum, cut) => sum + cut[key], 0) / cuts.length
  return {
    strategy, noise: level, cuts: cuts.length,
    meanCutSec: +mean('length').toFixed(2), meanMarginMs: Math.round(mean('normal')),
    below120ms: cuts.filter(cut => cut.normal < 120).length,
    below80ms: cuts.filter(cut => cut.normal < 80).length,
    sensitiveBelow40ms: cuts.filter(cut => cut.sensitive < 40).length,
    sensitiveAdjacent: cuts.filter(cut => !cut.sensitive).length,
    requests: total('requests'), audioSec: total('duration') / 1000, roundedSec: total('seconds'),
  }
}
console.table(['all', ...new Set(trials.map(row => row.noise))].flatMap(level =>
  strategies.map(strategy => summarize(strategy, level))))
