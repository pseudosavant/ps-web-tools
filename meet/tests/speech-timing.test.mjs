import { test } from 'node:test'
import assert from 'node:assert/strict'
import { captions, speakerTurns, timedCues } from '../transcript.js'
import { prepareTranscript } from '../transcript-layout.js'

const energy = (n = 600) => new Float32Array(n).fill(.02).fill(.00001, 270, 290)

test('a measured pause improves seeks, recap citations, paragraphs and SRT without adding a speaker turn', () => {
  const a = 'First we discussed the new playground.'
  const b = 'Next we voted on the park entrance.'
  const text = a + ' ' + b
  const cues = timedCues('Sam', 7000, 19000, { text }, energy())
  assert.deepEqual(cues.map(c => [c.start, c.end, c.text]), [[7000, 12630, a], [12630, 19000, b]])
  assert.equal(speakerTurns(cues).length, 1)
  const plan = prepareTranscript(cues)
  assert.equal(plan.input(), '[00:00:07] Sam: ' + text + '\n')
  assert.equal(plan.sourceTime('00:00:07', 'Next we voted'), '00:00:12')
  const paragraphs = plan.layout(['Next we voted'])
  assert.equal(speakerTurns(paragraphs)[1].start, 12630)
  assert.match(captions(paragraphs, 'srt'), /00:00:12,630 --> 00:00:19,000\r\nSam: Next we voted/)
})

test('speech timing recognizes punctuation in multiple writing systems and keeps spacing intact', () => {
  for (const [a, space, b] of [
    ['昨日の予算を確認した。', '', '明日の予定を確認する。'],
    ['昨天的会议结束了。', '', '明天的会议开始了。'],
    ['هل نبدأ الاجتماع؟', ' ', 'هل ننهي الاجتماع؟'],
    ['आज का काम पूरा हुआ।', ' ', 'कल का काम शुरू हुआ।'],
    ['¿Empezamos ahora?', ' ', '¡Terminamos luego!'],
  ]) {
    const text = a + space + b
    const cues = timedCues('A', 0, 12000, { text }, energy())
    assert.deepEqual(cues.map(c => c.text), [a, b], text)
    assert.equal(cues[1].start, 5630)
    assert.equal(speakerTurns(cues)[0].text, text)
  }
})

test('segments take priority and an incomplete provider response still keeps every word', () => {
  const result = { text: 'Opening words. Closing words.', segments: [
    { start: .25, end: 4, text: 'Opening words.' },
    { start: 7, end: 11.5, text: 'Closing words.' },
  ] }
  const timed = () => timedCues('A', 1000, 13000, result, energy())
  assert.deepEqual(timed().map(c => [c.start, c.end]), [[1250, 5000], [8000, 12500]])
  result.segments.pop()
  assert.equal(speakerTurns(timed())[0].text, result.text)
  assert.equal(timed()[1].start, 6630)
})

test('silent, steady, short and unreliable audio leave the original estimates alone', () => {
  const result = { text: 'First item here. Second item here.' }
  for (const [n, levels] of [
    [12000, new Float32Array(600)], [12000, new Float32Array(600).fill(.01)],
    [2000, energy(100)], [12000, energy(300)], [12000, energy().fill(NaN, 0, 1)],
    [12000, new Float32Array(600).fill(1, 10, 20).fill(1, 580, 590)],
  ]) {
    assert.deepEqual(timedCues('A', 0, n, result, levels), timedCues('A', 0, n, result))
  }
  for (const text of ['nothing to split in this example', 'Price is 12.75 today only', '左边的文字。Right side text.']) {
    assert.equal(speakerTurns(timedCues('A', 0, 12000, { text }, energy()))[0].text, text)
  }
})

test('a steady background can fill a pause, but a weak dip alone is insufficient', () => {
  const result = { text: 'First item here. Second item here.' }
  const timing = floor => timedCues('A', 0, 12000, result, energy().fill(floor, 270, 290))
  assert.equal(timing(.004)[1].start, 5630)
  assert.deepEqual(timing(.012), timedCues('A', 0, 12000, result))
})

test('extra encoder padding cannot push a cue outside the recording', () => {
  const levels = energy(850).fill(0, 730, 800)
  const input = { text: 'First item here. Second item here.' }
  const cues = timedCues('A', 1234, 13233, input, levels)
  assert.deepEqual(cues, timedCues('A', 1234, 13233, input, levels.slice(0, 600)))
  assert.equal(cues.at(-1).end, 13233)
  assert.ok(cues.every((c, i) => c.end > c.start && (!i || cues[i - 1].end === c.start)))
})
