import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { prepareTranscript } from '../transcript-layout.js'
import { captions, clean, editCue, speakerTurns, timedCues } from '../transcript.js'

const cue = (start, end, text, speaker = 'Ava') => ({ start, end, text, speaker })
const lines = cues => speakerTurns(cues).map(row => row.text)

test('authored paragraph starts survive across scripts, missing punctuation and repeated summaries', async () => {
  for (const file of ['paragraph-fixtures', 'paragraph-holdout', 'paragraph-speech']) {
    const fixtures = JSON.parse(await readFile(new URL('../benchmarks/' + file + '.json', import.meta.url)))
    for (const { id, language, paragraphs } of fixtures) {
      for (const stripped of [false, true]) {
        const parts = paragraphs.map(p => clean(stripped ? p.replace(/[。！？.?؟!।]/gu, '') : p))
        const text = parts.join(/^(ja|zh)/.test(language) ? '' : ' ')
        const raw = [cue(0, 60000, text)]
        const plan = prepareTranscript(raw)
        assert.equal(plan.input(), '[00:00:00] Ava: ' + text + '\n')
        const quotes = parts.slice(1).map(p => p.slice(0, 32).trim())
        const result = plan.layout(quotes)
        assert.deepEqual(lines(result), parts, id)
        assert.ok(result.every((row, i) => row.end > row.start && (!i || row.start === result[i-1].end)))
        assert.equal(result.at(-1).end, 60000)
        assert.equal(prepareTranscript(result).input(), plan.input())
        assert.deepEqual(prepareTranscript(result).layout(quotes), result)
        assert.deepEqual(raw, [cue(0, 60000, text)])
      }
    }
  }
})

test('quotes spanning acoustic anchors and cuts use original timing, including nonzero track offsets', () => {
  const cues = [
    cue(3500, 7700, 'One uninterrupted thought continues across'),
    cue(7700, 16000, 'the boundary of the last clip. Our next topic is'),
    cue(16000, 21500, 'about the garden.'),
    cue(21500, 25000, 'Finally, let’s call the library.'),
  ]
  const plan = prepareTranscript(cues)
  assert.equal(plan.sourceTime('00:00:03', 'the garden.'), '00:00:16')
  assert.equal(plan.sourceTime('00:00:00', 'the garden.'), '00:00:00')
  const layout = plan.layout(['Our next topic is about the', 'Finally, let’s call'])
  const rows = speakerTurns(layout)
  assert.equal(rows.length, 3)
  assert.equal(rows[1].start, 7700 + Math.round(8300 * cues[1].text.indexOf('Our') / cues[1].text.length))
  assert.equal(rows[0].end, rows[1].start)
  assert.equal(rows[2].start, 21500)
  assert.equal(rows[1].text, 'Our next topic is about the garden.')
  assert.ok(layout.some(part => part.start === 16000))
  assert.match(captions(layout, 'txt'), /\n\[00:00:21\] Ava: Finally/)
  assert.match(captions(layout, 'srt'), /00:00:21,500 --> 00:00:25,000\r\nAva: Finally/)
  assert.deepEqual(prepareTranscript(layout).layout([]), cues)
})

test('speaker changes, overlaps, pauses and recording gaps stay separate under regeneration', () => {
  const cues = [cue(0, 5000, 'Before the interruption.'), cue(3600, 4700, 'Yes.', 'Luis'),
    cue(5000, 9000, 'After the interruption.'), cue(9500, 12000, 'Another idea.'), cue(12000, 16000, 'After a recording gap.')]
  const gaps = [{ atMs: 12000 }]
  const plan = prepareTranscript(cues, gaps)
  assert.equal(plan.input().trim().split('\n').length, 5)
  assert.deepEqual(speakerTurns(plan.layout(['Yes.', 'After a recording gap.']), gaps), cues)
  const overlap = [cue(0, 18000, 'A long thought. Later, a separate one.'), cue(2000, 3900, 'I agree.', 'Luis')]
  assert.deepEqual(prepareTranscript(overlap).layout(['Later, a separate']), overlap)
})

test('missing, repeated, out of order, embedded and non-grapheme excerpts cannot corrupt text', () => {
  const text = 'First words. Repeat me. Repeat me. Tomorrow brings sunshine. A café and 🌦️. Last words.'
  const raw = [cue(0, 22000, text)]
  const plan = prepareTranscript(raw)
  const wrong = ['First words', 'Never mentioned', 'Repeat me', 'sunshine.\nA', 'morrow brings', '́ and', '️. Last']
  assert.deepEqual(plan.layout(wrong), raw)
  const later = cue(23000, 27000, 'Another speaker.', 'Luis')
  const valid = prepareTranscript([...raw, later]).layout(['Another speaker.', 'Tomorrow brings'])
  assert.deepEqual(lines(valid), ['First words. Repeat me. Repeat me.', text.slice(text.indexOf('Tomorrow')), later.text])
  const layout = plan.layout(['Last words.', 'Tomorrow brings', 'Last words.'])
  assert.deepEqual(lines(layout), [text.slice(0, text.indexOf('Last')).trim(), 'Last words.'])
  assert.equal(prepareTranscript(layout).input(), plan.input())
  const colliding = prepareTranscript([cue(0, 22000, text), cue(500, 24000, text, 'Luis')])
  assert.equal(colliding.sourceTime('00:00:00', 'Last words.'), '00:00:00')
  assert.equal(colliding.layout(['Last words.']).length, 2)
})

test('local fallback uses sentences only for long turns and keeps both sides of clip joins intact', () => {
  const paragraph = 'The next report starts here. Please review the original figures. We can meet again tomorrow. '
  const text = paragraph.repeat(10).trim()
  const raw = timedCues('Ava', 0, 80000, { text })
  const layout = prepareTranscript(raw).layout()
  const paragraphs = lines(layout)
  assert.ok(paragraphs.length > 1)
  assert.ok(paragraphs.every(part => part.endsWith('.')))
  assert.equal(paragraphs.join(' '), text)
  assert.equal(prepareTranscript(layout).input(), prepareTranscript(raw).input())
  const noStops = [cue(0, 90000, text.replaceAll('.', ''))]
  assert.deepEqual(prepareTranscript(noStops).layout(), noStops)
  const short = [cue(0, 3000, 'It is time. Go now.')]
  assert.deepEqual(prepareTranscript(short).layout(['Go now.']), short)
})

test('editing a single paragraph leaves its neighbors, timing and speaker intact', () => {
  const text = 'One thought is over. Two thoughts now. Three is the final number.'
  const cues = prepareTranscript([cue(0, 20000, text)]).layout(['Two thoughts', 'Three is'])
  const take = { notes: { cues, complete: true, summary: 'Old' }, files: { microphones: [{ label: 'Ava' }] } }
  const [, middle] = speakerTurns(cues)
  const starts = cues.map(row => row.start)
  assert.ok(editCue(take, middle, 'Ava', 'A corrected thought.'))
  assert.deepEqual(cues.map(row => row.start), starts)
  assert.deepEqual(lines(cues), ['One thought is over.', 'A corrected thought.', 'Three is the final number.'])
  assert.equal(take.notes.summary, '')
  assert.equal(prepareTranscript(cues).input(), '[00:00:00] Ava: ' + lines(cues).join(' ') + '\n')
})
