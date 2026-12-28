import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chatMatches, chatText } from '../chat-history.js'

test('chat exports are plain text with original Markdown, UTC timestamps and indented lines', () => {
  assert.equal(chatText([{ name: 'Ana\nB', date: '2030-01-01T00:00:00.000Z', message: '**Ready**\r\n\nhttps://example.test/\u2028<svg/>' }]),
    '[2030-01-01T00:00:00.000Z] Ana B\n  **Ready**\n  \n  https://example.test/\n  <svg/>\n')
})

test('chat search matches literal characters and normalized Unicode without a regular expression', () => {
  const rows = [{ search: 'ana\n[.*' }, { search: 'tom\nhello' }, { search: 'こんにちは' }]
  assert.deepEqual(chatMatches(rows, '  ＨＥＬＬＯ '), [rows[1]])
  assert.deepEqual(chatMatches(rows, 'Ana'), [rows[0]])
  assert.deepEqual(chatMatches(rows, '[.*'), [rows[0]])
  assert.deepEqual(chatMatches(rows, 'こん'), [rows[2]])
  assert.deepEqual(chatMatches(rows, '  '), [])
})
