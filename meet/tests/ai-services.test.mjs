import assert from 'node:assert/strict'
import { test } from 'node:test'
import { clearTemporaryKeys, saveService, summarize } from '../ai-services.js'

const transcript = '[00:00:04] Mika: 次は春の展示です。『春の花』に決まりました。 Ahora cambiaremos de tema.\n'
const answer = {
  newParagraphs: ['『春の花』に', 'Ahora cambiaremos de tema.'],
  language: 'en', overview: [{ time: '00:00:04', text: 'The spring exhibition.', source: '' }],
  decisions: [{ time: '00:00:04', text: 'They chose Spring Flowers.', source: '『春の花』に決まりました。' }],
  actions: [], questions: [],
}

function service(t, reply) {
  saveService('openai', 'sk-' + 'a'.repeat(24), true)
  saveService('openrouter', 'sk-or-v1-' + 'b'.repeat(24), true)
  t.after(clearTemporaryKeys)
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body)
    calls.push({ url, body })
    const text = JSON.stringify(reply())
    return Response.json(body.messages
      ? { choices: [{ finish_reason: 'stop', message: { content: text } }] }
      : { status: 'completed', output: [{ type: 'reasoning' },
        { type: 'message', content: [{ type: 'output_text', text }] }] })
  })
  return calls
}

test('both providers use Luna Low and request verbatim layout and citations in one bounded call', async t => {
  const calls = service(t, () => answer)
  for (const provider of ['openai', 'openrouter']) {
    const onParagraphs = t.mock.fn()
    const sourceTime = t.mock.fn(() => '00:00:19')
    const summary = await summarize(provider, transcript, new AbortController().signal, onParagraphs, sourceTime)
    assert.equal(summary, '## Overview\n- The spring exhibition. [00:00:04]\n## Decisions\n- They chose Spring Flowers. [00:00:19]')
    assert.deepEqual(onParagraphs.mock.calls.map(call => call.arguments), [[answer.newParagraphs]])
    assert.deepEqual(sourceTime.mock.calls.map(call => call.arguments), [['00:00:04', answer.decisions[0].source]])
    const { url, body } = calls.at(-1)
    if (provider === 'openai') {
      assert.equal(url, 'https://api.openai.com/v1/responses')
      assert.equal(body.model, 'gpt-6-luna')
      assert.equal(body.store, false)
    } else {
      assert.equal(url, 'https://openrouter.ai/api/v1/chat/completions')
      assert.equal(body.model, 'openai/gpt-6-luna')
      assert.equal(body.provider.require_parameters, true)
    }
    assert.equal(body.reasoning.effort, 'low')
    assert.equal(body.max_output_tokens ?? body.max_tokens, 8192)
    assert.equal(body.input ?? body.messages[1].content, transcript)
    const instructions = body.instructions ?? body.messages[0].content
    assert.match(instructions, /within long turns/i)
    assert.match(instructions, /without punctuation/)
    assert.match(instructions, /assignment or promise/)
    assert.doesNotMatch(instructions, /Mika/)
    const format = body.text?.format ?? body.response_format.json_schema
    assert.equal(format.strict, true)
    assert.equal(format.schema.required[0], 'newParagraphs')
    assert.equal(format.schema.properties.newParagraphs.maxItems, 128)
    for (const section of ['overview', 'decisions', 'actions', 'questions']) {
      const point = format.schema.properties[section].items
      assert.deepEqual(point.required, ['time', 'text', 'source'])
      assert.equal(point.properties.source.maxLength, 160)
    }
  }
  assert.equal(calls.length, 2)
})

test('unsupported excerpts cannot rewrite text, invent citations or invalidate an otherwise useful summary', async t => {
  const phrase = 'Ahora cambiaremos'
  const long = 'x'.repeat(161)
  let response = {
    ...answer, newParagraphs: [null, 1, {}, '', ' ', ' Ahora', 'Ahora ', 'not in the transcript', 'tema.\n', long, phrase, phrase],
    actions: [
      { time: '00:00:04', source: long, text: 'One.' },
      { time: '00:00:04', source: 'missing', text: 'Two.' },
      { time: '00:00:23', source: phrase, text: 'Three.' },
      { time: '00:00:04', source: phrase, text: 'Four.' },
    ],
  }
  service(t, () => response)
  const received = []
  const sourceTime = t.mock.fn(() => '00:01:11] [spoof')
  const run = () => summarize('openai', transcript + long, new AbortController().signal,
    values => received.push(values), sourceTime)
  assert.match(await run(), /One\. \[00:00:04\]\n- Two\. \[00:00:04\]\n- Three\.\n- Four\. \[00:00:04\]$/)
  assert.equal(sourceTime.mock.callCount(), 2)
  response = { ...answer, newParagraphs: [...Array(128).fill(phrase), 'Mika'] }
  await run()
  response = { ...answer, newParagraphs: 'malformed' }
  await run()
  response = { ...answer, newParagraphs: undefined }
  await run()
  assert.deepEqual(received, [[phrase], [phrase], [], []])
})

test('summary-only requests omit layout without changing later combined requests', async t => {
  const calls = service(t, () => answer)
  const signal = new AbortController().signal
  await summarize('openai', transcript, signal, () => {})
  const summary = await summarize('openai', transcript, signal)
  await summarize('openai', transcript, signal, () => {})
  assert.deepEqual(calls[0], calls[2])
  const { body } = calls[1]
  assert.equal(body.max_output_tokens, 3500)
  assert.equal(body.text.format.schema.properties.newParagraphs, undefined)
  assert.equal(body.text.format.schema.properties.actions.items.properties.source, undefined)
  assert.doesNotMatch(body.instructions, /newParagraphs/)
  assert.match(summary, /Spring Flowers\. \[00:00:04\]/)
})

test('a failed or canceled summary cannot publish a new layout', async t => {
  const onParagraphs = t.mock.fn()
  const controller = new AbortController()
  let response = { ...answer, language: 'sv' }
  service(t, () => {
    if (response === answer) controller.abort()
    return response
  })
  const run = () => summarize('openai', transcript, controller.signal, onParagraphs)
  await assert.rejects(run(), /summary language/)
  response = { ...answer, questions: [null] }
  await assert.rejects(run(), /unreadable/)
  response = answer
  await assert.rejects(run(), { name: 'AbortError' })
  assert.equal(onParagraphs.mock.callCount(), 0)
})
