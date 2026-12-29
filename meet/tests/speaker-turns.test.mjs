import assert from 'node:assert/strict'
import { test } from 'node:test'
import { captions, editCue, newTranscript, speakerTurns, timedCues } from '../transcript.js'

const cue = (start, end, text, speaker = 'Robin') => ({ start, end, text, speaker })
const rows = turns => turns.map(({ start, end, text, speaker }) => ({ start, end, text, speaker }))

// A continuous explanation split both by the old subtitle formatter and
// by the end of a provider request. Neither boundary marks a new speaker.
const fragments = [
  'I went down to the greenhouse early this morning to see how the',
  'tomatoes were doing. We left three trays on the windowsill and',
  'moved the other two under the lights. Did the lights help? I thought',
  'the difference would be small. It turns out the plants on the windowsill',
  'were twice as tall by Friday. The leaves were also much darker than',
  'I expected. Next week we will swap the trays and measure the height',
  'of each plant at the same time every morning. That should tell us',
  'whether the real difference was the light or the warmth of the glass.',
]
const monologue = fragments.join(' ')

test('continuous speech is a single turn in the reader and clipboard, including old caption fragments', () => {
  const legacy = fragments.map((text, i) => cue(i * 5000, (i + 1) * 5000, text))
  const fresh = [
    ...timedCues('Robin', 0, 25000, { text: fragments.slice(0, 5).join(' ') }),
    ...timedCues('Robin', 25000, 40000, { text: fragments.slice(5).join(' ') }),
  ]
  for (const source of [legacy, fresh]) {
    const before = structuredClone(source)
    assert.deepEqual(rows(speakerTurns(source)), [cue(0, 40000, monologue)])
    assert.equal(captions(source, 'txt').trim(), '[00:00:00] Robin: ' + monologue)
    const blocks = captions(source, 'srt').trim().split('\r\n\r\n')
    assert.ok(blocks.length > 1)
    const lines = blocks.map((block, i) => {
      const [number, timing, ...body] = block.split('\r\n')
      assert.equal(number, String(i + 1))
      assert.match(timing, /^\d\d:\d\d:\d\d,\d{3} --> \d\d:\d\d:\d\d,\d{3}$/)
      const line = body.join(' ')
      assert.match(line, /^Robin: .+[.?]$/)
      return line.slice('Robin: '.length)
    })
    assert.equal(lines.join(' '), monologue)
    assert.match(blocks[0], /00:00:00,000 --> /)
    assert.match(blocks.at(-1), / --> 00:00:40,000/)
    assert.deepEqual(source, before)
  }
})

test('brief hesitations stay within a turn while pauses and recording interruptions split it', () => {
  const source = [
    cue(0, 900, 'The east'),
    cue(1350, 2000, 'bed is full.'),
    cue(2451, 3200, 'The west bed is empty.'),
    cue(3200, 4400, 'We can plant there.'),
  ]
  const gaps = [{ atMs: 3200, durationMs: 12000 }]
  const expected = [cue(0, 2000, 'The east bed is full.'), source[2], source[3]]
  assert.deepEqual(rows(speakerTurns(source, gaps)), expected)
  assert.equal(speakerTurns(source).length, 2)
  assert.equal(captions(source, 'txt', gaps).trim().split('\n').length, 3)
  assert.match(captions(source, 'srt', gaps), /00:00:03,200 --> 00:00:04,400\r\nRobin: We can plant there\./)
})

test('an intervening voice keeps the surrounding turns distinct even during overlap', () => {
  const source = [cue(0, 3000, 'Would you take the blue tray?'), cue(2200, 3500, 'Sure.', 'Robin (2)'),
    cue(3000, 4200, 'Thanks.')]
  assert.deepEqual(rows(speakerTurns(source)), source)
  assert.equal(captions(source, 'txt').trim().split('\n').length, 3)
  assert.match(captions(source, 'srt'), /00:00:02,200 --> 00:00:03,500\r\nRobin \(2\): Sure\./)
})

test('overlapping subtitle blocks stay ordered, with the original simultaneous times', () => {
  const cues = [cue(0, 6000, 'We should discuss what happened yesterday with Dr. Green over lunch.'),
    cue(6000, 18000, 'Everyone else on the team is meeting at the office this afternoon. We can call from there.'),
    cue(7800, 8500, 'Yes.', 'Kit')]
  const blocks = captions(cues, 'srt').trim().split('\r\n\r\n')
  assert.equal(blocks.length, 4)
  assert.match(blocks[0], /Dr\. Green over lunch\.$/)
  assert.match(blocks[1], /00:00:06,000 --> 00:00:1/)
  assert.match(blocks[2], /^3\r\n00:00:07,800 --> 00:00:08,500\r\nKit: Yes\.$/)
  assert.match(blocks[3], /We can call from there\.$/)
})

test('mixed old and new pause markers and unspaced text survive import', () => {
  const gaps = [{ atMs: 3000, durationMs: 2000 }, { startMs: 2000, endMs: 2100 }]
  const cues = ['今朝は', '晴れです。', '今日は', '月曜日。'].map((text, i) => cue(i * 1000, i * 1000 + 1000, text))
  assert.deepEqual(speakerTurns(cues, gaps).map(row => row.text), ['今朝は晴れです。', '今日は', '月曜日。'])
  assert.equal(gaps[0].atMs, 3000)
  const word = 'x'.repeat(180)
  assert.equal(captions(timedCues('Sam', 0, 20000, { text: word }), 'txt').trim(), '[00:00:00] Sam: ' + word)
})

test('renaming preserves source timing and correcting a turn replaces only its words', () => {
  const original = [cue(0, 1100, 'Bring the'), cue(1100, 2000, 'green tray.'),
    cue(1700, 2400, 'Which one?', 'Kit'), cue(2600, 3500, 'The square one.')]
  const notes = { ...newTranscript(), cues: structuredClone(original), summary: 'Old summary', saved: 4 }
  const take = { notes, files: { microphones: [{ label: 'Robin' }, { label: 'Kit' }] } }
  const [turn] = speakerTurns(notes.cues)
  assert.equal(editCue(take, turn, 'Taylor', turn.text), false)
  notes.complete = true
  assert.equal(editCue(take, turn, 'Kit', turn.text), false)
  assert.equal(editCue(take, turn, 'Taylor', turn.text), true)
  assert.deepEqual(notes.cues, original.map(row => row.speaker === 'Robin' ? { ...row, speaker: 'Taylor' } : row))
  assert.equal(notes.summary, '')
  assert.equal(notes.unsaved, true)
  assert.equal(notes.saved, 0)
  assert.equal(take.files.microphones[0].label, 'Robin')
  const [renamed] = speakerTurns(notes.cues)
  assert.equal(editCue(take, renamed, 'Taylor', 'Bring the blue tray.'), true)
  assert.deepEqual(rows(speakerTurns(notes.cues)), [
    cue(0, 2000, 'Bring the blue tray.', 'Taylor'), original[2], cue(2600, 3500, 'The square one.', 'Taylor'),
  ])
  assert.doesNotMatch(captions(notes.cues, 'srt'), /green|Robin/)
})
