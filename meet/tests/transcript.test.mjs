import assert from 'node:assert/strict'
import { test } from 'node:test'
import { configured, removeKey, saveService, selectedService, transcribeClip, summarize } from '../ai-services.js'
import { captions, newTranscript, timedCues, transcribe } from '../transcript.js'

const signal = new AbortController().signal

function store(t) {
  const data = new Map()
  const localStorage = {
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key),
    getItem: key => data.get(key) ?? null,
  }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: localStorage })
  t.after(() => { delete globalThis.localStorage })
  return data
}

test('keys are bound to a known provider and never reused for the other service', t => {
  const data = store(t)
  const openai = 'sk-' + 'a'.repeat(24)
  const router = 'sk-or-v1-' + 'r'.repeat(24)
  assert.equal(selectedService(), 'openai')
  saveService('openai', ' ' + openai + ' ')
  assert.equal(configured('openai'), true)
  assert.equal(configured('openrouter'), false)
  assert.throws(() => saveService('openrouter', openai))
  assert.throws(() => saveService('openai', router))
  assert.throws(() => saveService('https://example.com/', router))
  saveService('openrouter', router)
  assert.equal(selectedService(), 'openrouter')
  saveService('openai', '')
  assert.equal(selectedService(), 'openai')
  removeKey('openai')
  assert.equal(configured('openai'), false)
  assert.equal(configured('openrouter'), true)
  assert.ok(![...data.values()].includes(openai))
  data.set('ps-web-tools-meeting-ai-provider', 'https://other.example/')
  assert.equal(selectedService(), 'openai')
  data.set('ps-web-tools-meeting-ai-openai', router)
  assert.equal(configured('openai'), false)
})

test('errors are redacted and requests avoid redirects, referrers, caching and cookies', async t => {
  store(t)
  const key = 'sk-' + 'k'.repeat(24)
  saveService('openai', key)
  let requests = 0
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests++
    assert.equal(url, 'https://api.openai.com/v1/audio/transcriptions')
    assert.equal(options.redirect, 'error')
    assert.equal(options.credentials, 'omit')
    assert.equal(options.referrerPolicy, 'no-referrer')
    assert.equal(options.cache, 'no-store')
    assert.equal(options.body.get('file').name, 'voice.wav')
    assert.equal(options.headers.Authorization, 'Bearer ' + key)
    return new Response(JSON.stringify({ error: { message: key } }), { status: 429 })
  })
  await assert.rejects(transcribeClip('openai', new Blob(['sample']), signal), { message: 'Check your API credits or rate limit and try again later.' })
  await assert.rejects(summarize('openrouter', 'unshared', signal), /valid API key/)
  await assert.rejects(summarize('custom', 'unshared', signal), /valid API key/)
  assert.equal(requests, 1)
})

test('subtitles merge different microphones by their offset and retain overlapping turns', async () => {
  const notes = newTranscript()
  const files = { durationMs: 7000, microphones: [
    { label: 'Alex', offsetMs: 4100, blob: 'first' },
    { label: 'Alex', offsetMs: 0, blob: 'second' },
  ] }
  async function* clips(blob) {
    yield { startMs: 600, endMs: 5900, blob }
  }
  await transcribe(files, notes, 'openai', signal, () => {}, clips, async (_, blob) => ({ text: blob }))
  assert.deepEqual(notes.cues.map(c => [c.speaker, c.start, c.end]), [['Alex (2)', 600, 5900], ['Alex', 4700, 7000]])
  assert.equal(notes.complete, true)
  assert.match(captions(notes.cues, 'txt'), /^\[00:00:00\] Alex \(2\): second/)
  assert.match(captions(notes.cues, 'srt'), /00:00:04,700 --> 00:00:07,000\r\nAlex: first/)
  assert.match(captions(notes.cues, 'vtt'), /^WEBVTT\n\n00:00:00.600 --> 00:00:05.900/)
})

test('timestamp fields stay within the source, text-only captions split and markup stays inert', () => {
  const segments = [{ start: .125, end: 5, text: '<script>\n  1 --> 2' }]
  const cues = timedCues('<b>Sam', 3600100, 3600850, { segments })
  const vtt = captions(cues, 'vtt')
  assert.match(vtt, /01:00:00.225 --> 01:00:00.850/)
  assert.match(vtt, /&lt;b&gt;Sam: &lt;script&gt; 1 → 2/)
  assert.equal(vtt.split('-->').length, 2)
  const long = timedCues('Sam', 0, 20000, { text: '你好世界'.repeat(50) })
  assert.equal(long.length, 3)
  assert.equal(long[0].start, 0)
  assert.equal(long.at(-1).end, 20000)
  assert.equal(long.map(c => c.text).join(''), '你好世界'.repeat(50))
  assert.deepEqual(timedCues('Sam', 0, 1000, { text: ' ' }), [])
})

test('after a failure only unfinished clips are retried, and cancellation prevents network calls', async () => {
  const notes = newTranscript()
  const files = { durationMs: 2000, microphones: [{ label: 'A', offsetMs: 0, blob: 'local' }] }
  async function* clips() {
    yield { startMs: 0, endMs: 500, blob: 'a' }
    yield { startMs: 800, endMs: 1800, blob: 'b' }
  }
  const calls = []
  async function recognize(_, blob) {
    calls.push(blob)
    if (calls.length === 2) throw Error('service unavailable')
    return { text: blob }
  }
  const start = signal => transcribe(files, notes, 'openai', signal, () => {}, clips, recognize)
  await assert.rejects(start(AbortSignal.abort()), { name: 'AbortError' })
  assert.equal(calls.length, 0)
  await assert.rejects(start(signal), /service unavailable/)
  assert.equal(notes.complete, false)
  assert.equal(notes.cues.length, 1)
  await start(signal)
  assert.deepEqual(calls, ['a', 'b', 'b'])
  assert.equal(notes.cues.length, 2)
})
