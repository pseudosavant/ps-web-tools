// Local by default. --live sends only the named test WAV through the app's
// real OpenAI adapter. Keep the key and raw results outside this repository.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { appendFile, readFile, realpath } from 'node:fs/promises'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import { clearTemporaryKeys, saveService, transcribeClip } from '../ai-services.js'
import { newTranscript, transcribe } from '../transcript.js'

const { values, positionals: [folder] } = parseArgs({ allowPositionals: true, options: {
  live: { type: 'boolean' }, out: { type: 'string' }, passes: { type: 'string', default: '1' },
  order: { type: 'string', default: '25,30,60,120' }, turns: { type: 'boolean' },
} })
const order = values.order.split(',').map(n => n.includes('+') ? n : Number(n))
const passes = Number(values.passes)
assert(folder && [1,2,3,4].includes(passes))
assert(order.every(n => [25,30,60,120,'12+60','25+60'].includes(n)) && new Set(order).size === order.length)
assert(!values.live || !values.turns, 'Turn comparison is offline only')
const fixture = JSON.parse(await readFile(join(folder, 'meeting.json')))
const wav = await readFile(join(folder, 'meeting.wav'))
const digest = bytes => createHash('sha256').update(bytes).digest('hex')
assert.equal(digest(wav), fixture.sha256.toLowerCase())
assert.equal(wav.toString('ascii', 8, 16), 'WAVEfmt ')
assert.equal(wav.readUInt16LE(20), 1)
assert.equal(wav.readUInt16LE(22), 1)
assert.equal(wav.readUInt32LE(24), 16000)
assert.equal(wav.readUInt16LE(34), 16)
assert.equal(wav.toString('ascii', 36, 40), 'data')
const samples = Float32Array.from({ length: (wav.length - 44) / 2 }, (_, i) => wav.readInt16LE(44 + i * 2) / 32768)
assert(samples.length <= 600 * 16000 && samples.length > 120 * 16000)
const durationMs = Math.round(samples.length / 16)
assert(Math.abs(durationMs - fixture.durationMs) <= 1)
const tracks = [samples]
if (values.turns) {
  // Scatter sentence-length turns across three muted-when-idle microphones.
  tracks.length = 0
  for (let i = 0; i < 3; i++) tracks.push(new Float32Array(samples.length))
  for (const [i, { startMs, endMs }] of fixture.sentences.entries()) {
    const at = Math.round(startMs * 16)
    tracks[i % 3].set(samples.subarray(at, Math.round(endMs * 16)), at)
  }
}
const files = { durationMs, microphones: tracks.map((_, i) =>
  ({ label: 'Test ' + i, offsetMs: 0, blob: new Blob([Uint8Array.of(i)]) })) }
// Starting from identical PCM excludes file I/O and the browser audio codec.
globalThis.OfflineAudioContext = class {
  async decodeAudioData(data) {
    const pcm = tracks[new Uint8Array(data)[0]]
    return { numberOfChannels: 1, getChannelData: () => pcm }
  }
}

// Keep all other variables fixed, including silence detection, the quiet
// interval search, the serial first request and the three-request queue.
const source = await readFile(new URL('../speech-audio.js', import.meta.url), 'utf8')
const declaration = /const firstLimit = \d+ \* 50\nconst limit = \d+ \* 50/
assert(declaration.test(source.replaceAll('\r', '')))
const variants = new Map()
for (const seconds of order) {
  const [first, rest = first] = String(seconds).split('+').map(Number)
  const code = source.replaceAll('\r', '').replace(declaration, 'const firstLimit = ' + first + ' * 50\nconst limit = ' + rest + ' * 50')
  const { speechClips } = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64'))
  variants.set(seconds, speechClips)
}

// A balanced four-pass order puts each cap in each position once.
const schedule = [[0,1,3,2], [1,2,0,3], [2,3,1,0], [3,0,2,1]]
async function trial(cap, pass) {
  const notes = newTranscript()
  const clips = [], pending = new WeakMap()
  const extract = variants.get(cap)
  const [first, rest = first] = String(cap).split('+').map(Number)
  const signal = new AbortController().signal
  async function* ranges(...args) {
    let max = first
    for await (const clip of extract(...args)) {
      assert(clip.endMs - clip.startMs <= max * 1000)
      max = rest
      pending.set(clip.blob, { startMs: clip.startMs, endMs: clip.endMs })
      yield clip
    }
  }
  let active = 0, peak = 0, firstMs
  async function recognize(provider, blob, abort) {
    const start = performance.now()
    const item = pending.get(blob)
    clips.push(item)
    item.sentMs = Math.round(start - begin)
    peak = Math.max(peak, ++active)
    if (values.live) {
      const response = await transcribeClip(provider, blob, abort)
      item.text = response.text
      item.billed = response.usage?.seconds
      assert(Number.isFinite(item.billed), 'Expected duration usage')
    } else {
      item.hash = digest(new Uint8Array(await blob.arrayBuffer()))
      item.billed = Math.ceil((item.endMs - item.startMs) / 1000)
    }
    item.doneMs = Math.round(performance.now() - begin)
    active--
    firstMs ??= item.doneMs
    return { text: item.text || '' }
  }
  const begin = performance.now()
  await transcribe(files, notes, 'openai', signal, () => {}, ranges, recognize)
  const wallMs = Math.round(performance.now() - begin)
  const billed = clips.reduce((n, row) => n + row.billed, 0)
  const audioMs = clips.reduce((n, row) => n + row.endMs - row.startMs, 0)
  const shared = { cap, pass, count: clips.length, audioMs, billed }
  if (!values.live) {
    const hash = digest(JSON.stringify(clips.map(({ startMs, endMs, hash }) => [startMs, endMs, hash])))
    console.log(JSON.stringify({ ...shared, hash, longest: Math.max(...clips.map(c => c.endMs - c.startMs)) }))
    return
  }
  const result = { ...shared, firstMs, wallMs, peak }
  await appendFile(values.out, JSON.stringify({ ...result, sha256: fixture.sha256, clips }) + '\n')
  console.log(JSON.stringify(result))
}

try {
  if (values.live) {
    assert(values.out && process.env.RTM_KEY_FILE, 'Specify --out and RTM_KEY_FILE')
    const root = await realpath(fileURLToPath(new URL('../../', import.meta.url)))
    const target = await realpath(dirname(resolve(values.out)))
    assert(!(target + sep).toLowerCase().startsWith((root + sep).toLowerCase()))
    await appendFile(values.out, '', { flag: 'wx', mode: 0o600 })
    saveService('openai', await readFile(process.env.RTM_KEY_FILE, 'utf8'), true)
  }
  for (let pass = 0; pass < passes; pass++) {
    const caps = order.length === 4 ? schedule[pass].map(i => order[i]) : order
    for (const cap of caps) await trial(cap, pass + 1)
  }
} finally {
  clearTemporaryKeys()
}
