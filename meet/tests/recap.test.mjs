import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cueTimes, summaryText } from '../recap.js'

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
