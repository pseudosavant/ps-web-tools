// Print aggregate metrics only. Neither text nor audio belongs in the report.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { score } from './clip-accuracy.mjs'

const [folder, ...files] = process.argv.slice(2)
assert(files.length, 'Pass the fixture directory followed by one or more trial JSONL files')
const fixture = JSON.parse(await readFile(join(folder, 'meeting.json')))
const median = a => {
  const v = a.toSorted((a, b) => a - b)
  return (v[Math.floor(v.length/2)] + v[Math.floor((v.length - 1)/2)]) / 2
}
const p95 = a => a.toSorted((a, b) => a - b)[Math.ceil(a.length * .95) - 1]
const sum = a => a.reduce((s, n) => s + n, 0)
// Replay eight consecutive copies of the measured request durations on
// three workers. Serialize the first request only once per transcription.
// This illustrates queue geometry. It cannot predict future service load.
function replay(clips) {
  const lanes = Array(3).fill(clips[0].doneMs)
  for (let i = 1; i < clips.length * 8; i++) {
    const c = clips[i % clips.length]
    const free = lanes.indexOf(Math.min(...lanes))
    lanes[free] += c.doneMs - c.sentMs
  }
  return Math.max(...lanes)
}
const groups = new Map()
for (const file of files) {
  for (const line of (await readFile(file, 'utf8')).trim().split(/\r?\n/).filter(Boolean)) {
    const row = JSON.parse(line)
    assert.equal(row.sha256, fixture.sha256)
    const { cap, clips } = row
    assert.equal(row.count, clips.length)
    assert.equal(row.billed, sum(clips.map(c => c.billed)))
    assert(clips.every((c, i) => c.endMs > c.startMs && c.startMs >= (clips[i - 1]?.endMs || 0)))
    const scored = score(fixture.sentences, clips)
    if (!groups.has(cap)) groups.set(cap, [])
    groups.get(cap).push({ ...row, ...scored })
  }
}
for (const cap of [...groups.keys()].sort((a,b) => a - b)) {
  const group = groups.get(cap)
  const pick = key => group.map(r => r[key])
  const { count, audioMs, billed, words, joins, peak, clips } = group[0]
  for (const key of ['count', 'audioMs', 'billed', 'words', 'joins']) assert.equal(new Set(pick(key)).size, 1)
  const timings = group.flatMap(r => r.timingMs)
  const result = {
    cap, durationMs: fixture.durationMs, runs: group.length, count, audioMs, billed, peak,
    usd: +(billed * .0045 / 60).toFixed(6),
    longestMs: Math.max(...clips.map(c => c.endMs - c.startMs)),
    wallMs: pick('wallMs'), firstMs: pick('firstMs'), words, edits: pick('edits'),
    medianWallMs: median(pick('wallMs')), medianFirstMs: median(pick('firstMs')),
    replayEightMs: median(group.map(r => replay(r.clips))),
    werPercent: +(sum(pick('edits')) / (words * group.length) * 100).toFixed(3),
    cleanJoins: sum(pick('cleanJoins')), joins: joins * group.length,
    medianDriftMs: median(timings), p95DriftMs: p95(timings), alignedStarts: timings.length,
  }
  console.log(JSON.stringify(result))
}
