import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cueTimes, indexCues, summaryText } from '../recap.js'

test('filtering a speaker is exact and combines with text, time and normalized names', () => {
  const cues = [
    { start: 75, end: 2400, speaker: 'José', text: 'First vote' },
    { start: 1300, end: 2500, speaker: 'José (2)', text: 'Second vote' },
    { start: 3650123, end: 3651432, speaker: 'Alex', text: 'José voted' },
  ]
  const { names, filter } = indexCues(cues, 'es')
  assert.deepEqual([...names], ['José', 'José (2)', 'Alex'])
  assert.equal(filter('', ' '), cues)
  assert.deepEqual(filter('', '  jOsE\u0301 '), cues)
  assert.deepEqual(filter('José', 'vote'), [cues[0]])
  assert.deepEqual(filter('José (2)', '01:00:50'), [])
  assert.deepEqual(filter('Alex', '01:00:50'), [cues[2]])
  assert.deepEqual(filter('', 'first VOTE'), [cues[0]])
})

test('seeking includes all overlapping voices, even after a shorter turn ends', () => {
  const cues = [
    { start: 0, end: 4000, speaker: 'A' },
    { start: 100, end: 2000, speaker: 'B' },
    { start: 100, end: 2000, speaker: 'C' },
    { start: 2000, end: 2300, speaker: 'B' },
  ]
  const { at } = indexCues(cues, 'en')
  for (const ms of [4000, 2000, 100, 0, 3999, -1, 99, 2300]) {
    for (const name of ['', 'A', 'B', 'C', 'D']) {
      const audible = cues.filter(cue => cue.start <= ms && ms < cue.end && (!name || cue.speaker === name))
      assert.deepEqual(at(ms, name).reverse(), audible)
    }
  }
})

test('summary copy and TXT keep legacy text and strip only recognized line markers', () => {
  assert.equal(summaryText('OpenAI notes'), 'OpenAI notes')
  assert.equal(summaryText('OpenRouter notes'), 'OpenRouter notes')
  assert.equal(summaryText('## Overview\r\nA **short** line.\r\n\r\n## Action items\r\n- Review [00:00:03]'),
    'Overview\nA **short** line.\n\nAction items\n- Review [00:00:03]')
  assert.equal(summaryText('## القرارات\n• تحديث الخطة [00:04:00]'), 'القرارات\n- تحديث الخطة [00:04:00]')
  assert.equal(summaryText('**次の課題**\n* レビュー'), '次の課題\n- レビュー')
})

test('Markdown download uses the supplied titles and list items without linking provider content', () => {
  const markdown = summaryText('## Open questions\n- See [notes](https://example.org) [00:00:07]\n- ![picture](https://example.org/p.jpg)', true)
  assert.ok(markdown.startsWith('# Summary\n\n## Open questions\n\n- See '))
  assert.ok(markdown.includes('\\[00:00:07\\]'))
  assert.ok(!markdown.includes('[notes]('))
  assert.ok(!markdown.includes('![picture]('))
  assert.ok(!markdown.includes('https://'))
  const untrusted = summaryText('<iframe> <a> <img> &amp; | www.site.org test@site.org\n1. Title\n---\n~~~sh', true)
  for (const token of ['<iframe>', '<a>', '<img>', 'www.site', 'test@site', '\n1. ', '\n---', '~~~']) {
    assert.ok(!untrusted.includes(token), token)
  }
})

test('source cue map seeks the earliest overlapping voice in each cited second', () => {
  const times = cueTimes([
    { start: 6300 }, { start: 6001 }, { start: 6321 }, { start: 0 }, { start: 3600400 },
    { start: NaN }, { start: -1 }, { start: 7200000 }, { start: 7200001 }, {},
  ], 7200000)
  assert.deepEqual([...times], [['00:00:06', 6001], ['00:00:00', 0], ['01:00:00', 3600400]])
})
