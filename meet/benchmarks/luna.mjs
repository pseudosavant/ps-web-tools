// Opt-in, paid benchmark. Only the synthetic fixtures beside this file are sent.
// Raw replies stay outside the repository. Never write headers or API errors.
import { readFile, appendFile, realpath } from 'node:fs/promises'
import { resolve, dirname, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import assert from 'node:assert/strict'
import { clearTemporaryKeys, saveService, summarize } from '../ai-services.js'

const { values } = parseArgs({ options: {
  live: { type: 'boolean' }, lane: { type: 'string', default: 'recap' },
  output: { type: 'string' }, efforts: { type: 'string', default: 'mini,none,low,medium,high,xhigh,max' },
  repeat: { type: 'string', default: '1' }, workers: { type: 'string', default: '2' },
  extended: { type: 'boolean' }, resume: { type: 'string' },
} })
const { lane, live } = values
const efforts = values.efforts.split(',')
const repeat = Number(values.repeat), workers = Number(values.workers)
assert(efforts.every(key => ['mini','none','low','medium','high','xhigh','max'].includes(key)))
assert.equal(new Set(efforts).size, efforts.length)
assert(['recap','stress','checklist','paragraph','unpunctuated','reading','stripped','speech','holdout','meeting'].includes(lane))
assert([1,2,3].includes(repeat) && [1,2,3].includes(workers))
const isRecap = ['recap','stress','checklist'].includes(lane)
const file = lane === 'recap' ? 'recap-fixtures.json' : isRecap || lane === 'meeting' ? 'recap-stress.json' :
  lane === 'speech' ? 'paragraph-speech.json' : lane === 'holdout' ? 'paragraph-holdout.json' : 'paragraph-fixtures.json'
const fixtures = JSON.parse(await readFile(new URL(file, import.meta.url)))
if (lane === 'meeting') {
  const [talk] = JSON.parse(await readFile(new URL('paragraph-fixtures.json', import.meta.url)))
  fixtures[0].paragraphs = talk.paragraphs
}
const endpoint = 'https://api.openai.com/v1/responses'

// Obtain the production schema, instructions and token limit using a stub.
// No live credential is accessible to the app or included in the template.
async function template() {
  const original = globalThis.fetch
  let sample
  saveService('openai', 'sk-offline-benchmark-fixture', true)
  try {
    globalThis.fetch = async (url, options) => {
      assert.equal(url, endpoint)
      sample = JSON.parse(options.body)
      const text = JSON.stringify({ language: 'en', overview: [{ text: 'Example', time: '' }],
        decisions: [], actions: [], questions: [] })
      return Response.json({ output: [{ type: 'message', content: [{ type: 'output_text', text }] }] })
    }
    await summarize('openai', 'Synthetic template', new AbortController().signal)
  } finally {
    globalThis.fetch = original
    clearTemporaryKeys()
  }
  assert.equal(sample.store, false)
  return sample
}

const base = await template()
function payload(fixture, effort) {
  const req = structuredClone(base)
  req.model = effort === 'mini' ? 'gpt-5.4-mini' : 'gpt-6-luna'
  req.reasoning.effort = effort === 'mini' ? 'none' : effort
  if (values.extended) req.max_output_tokens = 16000
  req.input = fixture.transcript
  if (!isRecap) {
    const schema = req.text.format.schema
    schema.required.push('newParagraphs')
    schema.properties.newParagraphs = { type: 'array', items: { type: 'string' } }
    req.instructions += '\nSeparate from the summary, find natural reading paragraphs in the original speech. Each paragraph should cover one main topic. Keep related thoughts together. For each new topic after the first, copy just the opening 12 to 28 characters verbatim into newParagraphs, in reading order. Use enough text to be unique. Copy from the very start of a complete thought, even when punctuation is missing. Preserve the original script, spelling, case and punctuation. Do not translate these excerpts or add ellipses. Do not include the speaker or timestamp. Do not include the first paragraph. Return an empty list for a single topic.'
    const text = fixture.paragraphs.join(/^(ja|zh)/.test(fixture.language) ? '' : ' ')
    if (['reading','stripped','speech','holdout','meeting'].includes(lane)) {
      // Challenge the broad "one topic" interpretation and remove character counting.
      schema.required = ['newParagraphs', ...schema.required.slice(0, -1)]
      schema.properties = { newParagraphs: schema.properties.newParagraphs, ...schema.properties }
      req.instructions = [
        'Do two jobs on this transcript. First, lay out readable paragraphs in the original language. Second, summarize independently.',
        'The timestamp marks the start of a long speech, not a paragraph. Split a long speech into short paragraphs for reading, even if it is all about the same event. Start a new paragraph when the speaker moves to a different subtopic, task, example or concern. Prefer a few related sentences per paragraph and keep related details together. Infer thought boundaries even without punctuation.',
        'In newParagraphs return the exact opening phrase of each paragraph AFTER the first. Copy a few consecutive original words (or a short substring for languages without spaces), enough to locate the start uniquely. Start exactly at the beginning of the thought, including any transition or opening punctuation. Never translate these quotes. No labels, timestamps or ellipses.',
        'Only the summary fields below use the following instructions:', base.instructions,
      ].join('\n')
    }
    req.input = '[00:00:00] Sam: ' + (['unpunctuated','stripped'].includes(lane) ? text.replace(/[。！？.?؟!।]/gu, '') : text)
    if (lane === 'meeting') {
      req.input = fixture.transcript + '\n[00:08:10] Jo: ' + text
      req.instructions += '\nApply paragraph layout only inside long speaking turns. Speaker changes already start a new paragraph. Do not quote the first words of any turn.'
    }
  }
  if (lane === 'checklist' || lane === 'meeting') req.instructions += '\nBefore responding, check the entire timeline for every unresolved question and commitment, even when the topic changes. Include all distinct supported items and cite where each was explicitly raised. A previous answer, a tentative response or an example from a past event may leave a question unresolved.'
  assert(req.input.length <= 50000)
  return req
}

const jobs = []
for (let i = 0; i < repeat; i++) {
  for (const [j, f] of fixtures.entries()) {
    const order = i % 2 ? [...efforts].reverse() : efforts
    for (let k = 0; k < order.length; k++) {
      const effort = order[(k + j + i) % order.length]
      jobs.push({ lane, id: f.id, pass: i + 1, effort, body: payload(f, effort) })
    }
  }
}
// Only a new, explicit invocation can retry a rejected HTTP request.
if (values.resume) {
  const prior = (await readFile(values.resume, 'utf8')).trim().split(/\r?\n/).filter(Boolean).map(JSON.parse)
  for (const row of prior) {
    assert(row.lane === lane && (row.limit ?? 3500) === (values.extended ? 16000 : 3500))
    if (row.http === 503 && row.status === 'http_error') continue
    const index = jobs.findIndex(j => j.id === row.id && j.effort === row.effort && j.pass === row.pass)
    if (index !== -1) jobs.splice(index, 1)
  }
}
if (!live) {
  console.log('Dry run. No network calls.', { lane, requests: jobs.length, workers, efforts, maxOutput: jobs[0]?.body.max_output_tokens })
  process.exit(0)
}
assert(values.output && process.env.RTM_KEY_FILE, 'Specify a new output file and RTM_KEY_FILE')
const out = resolve(values.output)
const root = await realpath(fileURLToPath(new URL('../../', import.meta.url)))
assert(!(await realpath(dirname(out)) + sep).toLowerCase().startsWith((root + sep).toLowerCase()))
await appendFile(out, '', { flag: 'wx', mode: 0o600 })
const key = (await readFile(process.env.RTM_KEY_FILE, 'utf8')).trim()
if (!/^sk-[\w-]+$/.test(key)) throw Error('Unexpected key format')
let stopped = false, count = 0
async function run({ body, ...job }) {
  const start = performance.now()
  const result = { ...job, requested: body.model, limit: body.max_output_tokens }
  try {
    const r = await fetch(endpoint, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(150000),
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    result.http = r.status
    const d = await r.json()
    result.ms = Math.round(performance.now() - start)
    if (!r.ok) {
      stopped = true
      result.status = 'http_error'
      if (/^[a-z_]{1,45}$/.test(d.error?.code)) result.code = d.error.code
    } else {
      const u = d.usage
      result.model = d.model
      result.status = d.status
      if (d.status === 'incomplete') result.reason = d.incomplete_details?.reason
      result.input = u.input_tokens
      result.output = u.output_tokens
      result.reasoning = u.output_tokens_details?.reasoning_tokens || 0
      result.cached = u.input_tokens_details?.cached_tokens || 0
      if (d.status === 'completed') {
        const message = d.output.find(part => part.type === 'message')
        result.notes = JSON.parse(message.content.filter(c => c.type === 'output_text').map(c => c.text).join(''))
      }
    }
  } catch (e) {
    result.status = e.name === 'TimeoutError' ? 'timeout' : 'request_error'
    result.ms = Math.round(performance.now() - start)
    if (!result.http && result.status !== 'timeout') stopped = true
  }
  await appendFile(out, JSON.stringify(result) + '\n')
  console.log(++count, result.id, result.effort, result.status, result.http, result.code || '-', result.ms, result.reasoning)
}
async function worker() {
  while (jobs.length && !stopped) await run(jobs.shift())
}
await Promise.all(Array.from({ length: workers }, worker))
if (stopped) process.exitCode = 1
