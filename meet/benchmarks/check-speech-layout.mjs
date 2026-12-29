// Run only with paragraph-audio.py's generated synthetic inputs. Default
// is offline. --live submits the four generated minutes and four summaries.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { clearTemporaryKeys, saveService, summarize, transcribeClip } from '../ai-services.js'
import { newTranscript, speakerTurns, timedCues, transcribe } from '../transcript.js'
import { prepareTranscript } from '../transcript-layout.js'

const { values, positionals: [folder] } = parseArgs({ options: { live: { type: 'boolean' } }, allowPositionals: true })
assert(folder, 'Pass the directory of generated test WAVs')
const hashes = JSON.parse(await readFile(join(folder, 'synthetic.json')))
const refs = JSON.parse(await readFile(new URL('paragraph-speech.json', import.meta.url)))
const normalize = text => text.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '')
let pcm
globalThis.OfflineAudioContext = class {
  async decodeAudioData() {
    return { numberOfChannels: 1, getChannelData: () => pcm }
  }
}

async function check({ language, paragraphs }) {
  const file = language + '-60.wav'
  const wav = await readFile(join(folder, file))
  assert.equal(createHash('sha256').update(wav).digest('hex'), hashes[file])
  assert.equal(wav.length, 44 + 60 * 16000 * 2)
  // A low, steady noise floor prevents exact digital silence at the seams.
  let seed = 1
  pcm = Float32Array.from({ length: 60 * 16000 }, (_, i) => {
    seed = seed * 16807 % 2147483647
    return wav.readInt16LE(44 + i * 2) / 32768 + .01 * (seed / 2147483647 * 2 - 1)
  })
  const signal = new AbortController().signal
  const notes = newTranscript()
  const clips = []
  const files = { durationMs: 60000, microphones: [{ label: 'Sam', offsetMs: 0, blob: new Blob() }] }
  await transcribe(files, notes, 'openai', signal, () => {}, undefined, async (...args) => {
    assert(clips.length < 4)
    const clip = { ms: (args[1].size - 44) / 32 }
    clips.push(clip)
    const result = values.live ? await transcribeClip(...args) : { text: 'Dry run' }
    clip.text = result.text
    return result
  })
  const durations = clips.map(clip => clip.ms)
  assert.equal(durations.reduce((n, ms) => n + ms, 0), 60000)
  if (!values.live) {
    // Each topic in paragraph-audio.py starts on a 12-second boundary.
    // Use one continuous clip, holding the words and the openings fixed.
    const energy = new Float32Array(3000)
    for (let i = 0; i < pcm.length; i++) energy[Math.floor(i / 320)] += pcm[i] ** 2 / 320
    const text = paragraphs.join(language === 'zh' ? '' : ' ')
    function errors(levels) {
      const cues = timedCues('Sam', 0, 60000, { text }, levels)
      assert.equal(speakerTurns(cues)[0].text, text)
      const openings = paragraphs.slice(1).map(p => p.slice(0, 14))
      const turns = speakerTurns(prepareTranscript(cues).layout(openings))
      assert.deepEqual(turns.map(t => t.text), paragraphs)
      return turns.slice(1).map((t, i) => t.start - (i + 1) * 12000)
    }
    return console.log(JSON.stringify({ language, durations, textMs: errors(), alignedMs: errors(energy) }))
  }
  const reference = normalize(paragraphs.join(''))
  const matches = clips.slice(1).map((clip, i) => {
    const before = normalize(clips[i].text).slice(-10)
    const after = normalize(clip.text).slice(0, 10)
    return before.length === 10 && after.length === 10 && reference.includes(before + after)
  })
  const plan = prepareTranscript(notes.cues)
  let quotes
  const summary = await summarize('openai', plan.input(), signal, result => { quotes = result }, plan.sourceTime)
  const turns = speakerTurns(plan.layout(quotes))
  const words = normalize(turns.map(row => row.text).join(''))
  const topics = turns.filter((row, i) => i && paragraphs[i] &&
    normalize(row.text).startsWith(normalize(paragraphs[i]).slice(0, 8))).length
  assert.equal(words, normalize(clips.map(clip => clip.text).join('')))
  assert.ok(summary.includes('## Overview'))
  console.log(JSON.stringify({ language, durations, matches, suggested: quotes.length,
    paragraphs: turns.map(row => row.start), topics, identicalToClean: words === reference }))
}

try {
  if (values.live) {
    const path = process.env.RTM_KEY_FILE
    assert(path, 'Set RTM_KEY_FILE to a test key path')
    saveService('openai', await readFile(path, 'utf8'), true)
  }
  for (const fixture of refs) await check(fixture)
} finally {
  clearTemporaryKeys()
}
