// Optional, paid second stage on the generated meeting. Never resend audio.
// Takes the same transcript that the timed recognition pass produced.
import assert from 'node:assert/strict'
import { readFile, appendFile, realpath } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { clearTemporaryKeys, saveService, summarize } from '../ai-services.js'
import { timedCues, speakerTurns } from '../transcript.js'
import { prepareTranscript } from '../transcript-layout.js'

const { values, positionals: [folder, log] } = parseArgs({ allowPositionals: true, options: {
  live: { type: 'boolean' }, out: { type: 'string' },
} })
const fixture = JSON.parse(await readFile(join(folder, 'meeting.json')))
const trials = (await readFile(log, 'utf8')).trim().split(/\r?\n/).map(line => JSON.parse(line))
assert(trials.length > 0 && trials.length <= 16)
const turns = trials.map(({ clips, sha256 }) => {
  assert.equal(sha256, fixture.sha256)
  const cues = clips.flatMap(c => timedCues('Test 0', c.startMs, c.endMs, c))
  const plan = prepareTranscript(cues)
  assert.equal(speakerTurns(cues).length, 1)
  return plan
})
if (!values.live) {
  console.log('Offline verification. Requests prepared:', turns.length)
  process.exit(0)
}
assert(values.out && process.env.RTM_KEY_FILE)
const root = await realpath(fileURLToPath(new URL('../../', import.meta.url)))
const target = await realpath(dirname(resolve(values.out)))
assert(!(target + sep).toLowerCase().startsWith((root + sep).toLowerCase()))
await appendFile(values.out, '', { flag: 'wx', mode: 0o600 })
const request = globalThis.fetch
let receipt
try {
  saveService('openai', await readFile(process.env.RTM_KEY_FILE, 'utf8'), true)
  globalThis.fetch = async (url, options) => {
    assert.equal(url, 'https://api.openai.com/v1/responses')
    const body = JSON.parse(options.body)
    assert.equal(body.model, 'gpt-6-luna')
    assert.equal(body.reasoning.effort, 'low')
    assert.equal(body.store, false)
    const response = await request(url, options)
    if (response.ok) receipt = response.clone()
    return response
  }
  for (const [i, plan] of turns.entries()) {
    const { cap, pass, wallMs, billed } = trials[i]
    receipt = null
    let quotes
    const start = performance.now()
    await summarize('openai', plan.input(), new AbortController().signal, v => { quotes = v }, plan.sourceTime)
    const paragraphs = speakerTurns(plan.layout(quotes)).length
    const recapMs = Math.round(performance.now() - start)
    const { usage: u } = await receipt.json()
    const cached = u.input_tokens_details?.cached_tokens || 0
    const recapUSD = ((u.input_tokens - cached * .9) * .1 + u.output_tokens * .5) / 1e6
    const result = { cap, pass, wallMs, recapMs, totalMs: recapMs + wallMs, paragraphs,
      input: u.input_tokens, cached, output: u.output_tokens,
      recapUSD: +recapUSD.toFixed(8), totalUSD: +(recapUSD + billed * .0045 / 60).toFixed(8) }
    await appendFile(values.out, JSON.stringify(result) + '\n')
    console.log(cap, pass, recapMs, paragraphs)
  }
} finally {
  globalThis.fetch = request
  clearTemporaryKeys()
}
