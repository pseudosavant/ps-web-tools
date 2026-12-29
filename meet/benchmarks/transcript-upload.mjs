// Browser benchmark with generated tones and a local fetch stub. The stub
// checks the adapter payloads. No microphone, provider, key or network needed.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const control = process.env.TRANSCRIPT_CONTROL
if (control) assert.match(control, /^[0-9a-f]{7,40}$/)
const passes = Number(process.env.RUNS || 4)
assert.ok(Number.isInteger(passes) && passes >= 0 && passes <= 20)
const base = 'http://127.0.0.1:4173/'
const versions = control ? [control, 'current'] : ['current']
const sources = new Map()
const limits = new Map()
for (const version of versions) {
  // Follow local imports for each revision. Only serve files in its module graph.
  const modules = new Set(['transcript.js'])
  for (const file of modules) {
    const body = version === 'current' ? await readFile(new URL('../' + file, import.meta.url))
      : execFileSync('git', ['show', version + ':meet/' + file])
    sources.set(base + version + '/' + file, body)
    const source = body.toString()
    for (const [, dependency] of source.matchAll(/from ['"]\.\/([\w-]+\.js)['"]/g)) modules.add(dependency)
    if (file === 'speech-audio.js') {
      // Historical controls used the same limit for all clips.
      const next = Number(source.match(/const limit = (\d+) \* 50/)[1])
      const first = Number(source.match(/const firstLimit = (\d+) \* 50/)?.[1] ?? next)
      limits.set(version, { first, next })
    }
  }
}
const sample = execFileSync('ffmpeg', [
  '-loglevel', 'error', '-f', 'lavfi', '-i', 'sine=frequency=640:sample_rate=48000:duration=120',
  '-af', "volume='if(lt(mod(t,24),19),0.5,0)':eval=frame", '-ac', '1',
  '-c:a', 'libopus', '-b:a', '32k', '-f', 'webm', 'pipe:1',
], { maxBuffer: 2_000_000 })

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined })
try {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  const unexpected = []
  await page.route('**/*', route => {
    const url = route.request().url()
    if (url === base) return route.fulfill({ contentType: 'text/html', body: '<input type="file">' })
    if (sources.has(url)) return route.fulfill({ body: sources.get(url), contentType: 'text/javascript' })
    unexpected.push(new URL(url).origin)
    return route.abort()
  })
  await page.goto(base)
  await page.setInputFiles('input', { name: 'tones.webm', mimeType: 'audio/webm', buffer: sample })
  console.log(JSON.stringify({ browser: browser.version(), passes, versions }))
  await page.evaluate(() => {
    const file = document.querySelector('input').files[0]
    const files = {
      durationMs: 120000,
      microphones: Array.from({ length: 5 }, (_, i) =>
        ({ label: 'Mic ' + i, blob: file.slice(0, file.size, file.type), offsetMs: 0 })),
    }
    const references = new Map()
    let audioReference
    const now = () => performance.now()
    window.trial = async ({ version, provider, verify, first, next }) => {
      const { newTranscript, transcribe } = await import('./' + version + '/transcript.js')
      const { transcribeClip, saveService } = await import('./' + version + '/ai-services.js')
      const notes = newTranscript()
      const openai = provider === 'openai'
      saveService(provider, openai ? 'sk-offline-test-only' : 'sk-or-offline-test-only', true)
      const fingerprints = [], pcm = []
      let calls = 0, active = 0, peak = 0, adapterMs = 0, prep
      window.fetch = async (_, { body }) => {
        adapterMs += now() - prep
        const index = calls++
        if (verify) {
          const bytes = openai ? await body.get('file').arrayBuffer()
            : Uint8Array.from(atob(JSON.parse(body).input_audio.data), c => c.charCodeAt(0))
          pcm[index] = new Uint8Array(bytes).subarray(44)
          fingerprints[index] = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))).join('.')
        } else {
          peak = Math.max(peak, ++active)
          await new Promise(resolve => setTimeout(resolve, 120))
          active--
        }
        return Response.json({ text: 'Test clip ' + index })
      }
      const started = now()
      await transcribe(files, notes, provider, new AbortController().signal, () => {}, undefined, (...args) => {
        prep = now()
        return transcribeClip(...args)
      })
      const elapsedMs = Math.round(now() - started)
      // Five 19-second tones per mic. The short initial request splits only
      // the first tone. Later tones fit in a single request.
      const expected = files.microphones.length * (first < 19 ? 6 : 5)
      if (!notes.complete || calls !== expected || notes.cues.length !== calls ||
          (!verify && peak !== (openai ? 3 : 1))) throw Error('Unexpected upload count or concurrency')
      if (verify) {
        // Different plans can move the cuts but must send the same samples.
        const all = await new Blob(pcm).arrayBuffer()
        const audio = String(new Uint8Array(await crypto.subtle.digest('SHA-256', all)))
        audioReference ??= audio
        if (audio !== audioReference) throw Error('Audio samples changed')
        const serialized = JSON.stringify({ fingerprints, cues: notes.cues })
        const plan = first + '+' + next
        if (!references.has(plan)) references.set(plan, serialized)
        if (references.get(plan) !== serialized) throw Error('Clip bytes or transcript changed')
      }
      return { calls, peak, elapsedMs, adapterMs: Math.round(adapterMs) }
    }

    // Use identical 22-character phrases with every possible split on each mic.
    // The negative cases differ in exactly one letter at the end of the phrase.
    window.bleed = async version => {
      const { possibleCrosstalk } = await import('./' + version + '/transcript.js')
      const text = 'abcdefghijklmnopqrstuv'
      const pair = (speaker, text, at) => [
        { speaker, start: 0, end: 800, text: text.slice(0, at) },
        { speaker, start: 810, end: 1600, text: text.slice(at) },
      ]
      let detected = 0, falseAlarms = 0
      for (let i = 1; i < text.length; i++) {
        for (let j = 1; j < text.length; j++) {
          const [a, b] = pair('A', text, i)
          const [c, d] = pair('B', text, j)
          if (possibleCrosstalk([a, c, b, d])) detected++
          if (possibleCrosstalk([a, c, b, { ...d, text: d.text.slice(0, -1) + 'x' }])) falseAlarms++
        }
      }
      let seed = 42
      const cues = Array.from({ length: 10000 }, (_, i) => ({
        speaker: i % 4, start: 700 * i, end: 700 * i + 1400,
        text: Array.from({ length: 50 }, () => {
          seed = Math.imul(seed, 1664525) + 1013904223 >>> 0
          return String.fromCharCode(97 + seed % 26)
        }).join(''),
      }))
      const times = []
      for (let i = 0; i < 6; i++) {
        const start = now()
        if (possibleCrosstalk(cues)) throw Error('Unexpected duplicate')
        if (i) times.push(now() - start)
      }
      return { detected, falseAlarms, scanMs: Math.round(times.sort((a, b) => a - b)[2]) }
    }

    // Supply exact 20 ms energy boundaries alongside the real Opus tests.
    // The low-amplitude active samples model a quiet second microphone.
    window.boundaries = async ({ version, limit, later }) => {
      const { speechRanges } = await import('./' + version + '/speech-audio.js')
      const native = window.OfflineAudioContext
      // To test the later limit, prepend a short, separate turn. Account
      // for the 240 ms of onset padding before the second turn.
      const offset = later ? 2000 : 0
      const cap = limit * 1000
      const duration = cap + 5000
      const data = new Float32Array((offset + duration) * 16)
      const margins = []
      let oversized = 0, outside = 0, longest = 0, seconds = 0
      window.OfflineAudioContext = class {
        async decodeAudioData() { return { numberOfChannels: 1, getChannelData: () => data } }
      }
      try {
        for (let start = cap - 5760; start <= cap - 40; start += 220) {
          for (const length of [200, 360, 480, 600, 740, 900, 980]) {
            const end = start + length
            data.fill(.0005).fill(0, (offset + start) * 16, (offset + end) * 16)
            if (later) data.fill(0, 760 * 16, (offset + 240) * 16)
            const ranges = []
            for await (const range of speechRanges(new Blob(['fixture']))) ranges.push(range)
            if (later) {
              const first = ranges.shift()
              if (first.startMs || first.endMs !== 1000) throw Error('Missing first turn')
            }
            if (ranges.length !== 2 || ranges[0].startMs !== offset || ranges[0].endMs !== ranges[1].startMs ||
                ranges[1].endMs !== offset + duration) throw Error('Unexpected timing')
            const cut = ranges[0].endMs - offset
            if (cut < start || cut > end) outside++
            margins.push(Math.max(0, Math.min(cut - start, end - cut)))
            if (cut > cap) oversized++
            longest = Math.max(longest, cut)
            seconds += Math.ceil(cut / 1000) + Math.ceil((duration - cut) / 1000)
          }
        }
      } finally { window.OfflineAudioContext = native }
      return { cases: margins.length, oversized, outside, longest, seconds, medianMarginMs: margins.sort((a, b) => a - b)[Math.floor(margins.length / 2)] }
    }

    // Isolate scheduling from differences in machine load. Resolve one
    // virtual timestamp at a time, draining microtasks between timestamps.
    window.schedule = async version => {
      const { newTranscript, transcribe } = await import('./' + version + '/transcript.js')
      const service = [716, 310, 567, 400, 414, 472, 421, 327, 618, 964, 296, 324, 343, 902]
      const channel = new MessageChannel()
      const tick = () => new Promise(resolve => {
        channel.port1.onmessage = () => resolve()
        channel.port2.postMessage(null)
      })
      const rows = []
      for (const width of [1, 3]) for (const prepare of [0, 20, 80]) {
        let time = 0, done = false, events = []
        const delay = ms => new Promise(resolve => events.push({ at: time + ms, resolve }))
        async function* clips() {
          for (const [i, ms] of service.entries()) {
            if (prepare) await delay(prepare)
            yield { startMs: i * 8000, endMs: i * 8000 + 5000, blob: ms }
          }
        }
        const notes = newTranscript()
        const work = transcribe(files, notes, 'openai', new AbortController().signal, () => {}, clips,
          async (_, ms) => { await delay(ms); return { text: 'Test' } }, width)
        work.then(() => { done = true }, () => { done = true })
        while (!done) {
          await tick()
          if (done) break
          if (!events.length) throw Error('Queue failed to schedule work')
          time = Math.min(...events.map(event => event.at))
          for (const event of events) if (event.at === time) event.resolve()
          events = events.filter(event => event.at !== time)
        }
        await work
        if (notes.cues.length !== 70) throw Error('Missed a virtual clip')
        rows.push({ width, prepare, elapsedMs: time })
      }
      channel.port1.close()
      channel.port2.close()
      return rows
    }
  })

  for (const version of versions) {
    const result = await page.evaluate(v => window.bleed(v), version)
    if (version === 'current') assert.equal(result.detected, 441)
    assert.equal(result.falseAlarms, 0)
    const { first, next } = limits.get(version)
    for (const limit of new Set([first, next])) {
      const boundaries = await page.evaluate(args => window.boundaries(args), { version, limit, later: limit !== first })
      if (version === 'current') {
        assert.equal(boundaries.oversized, 0)
        assert.equal(boundaries.outside, 0)
      }
      console.log(JSON.stringify({ version, ...result, limit, boundaries }))
    }
    console.log(JSON.stringify({ version, schedule: await page.evaluate(v => window.schedule(v), version) }))
  }
  for (const provider of ['openai', 'openrouter']) {
    const results = Object.fromEntries(versions.map(v => [v, []]))
    for (let i = 0; i <= passes; i++) {
      for (const version of i % 2 ? versions : [...versions].reverse()) {
        const result = await page.evaluate(args => window.trial(args), { version, provider, verify: !i, ...limits.get(version) })
        if (i) results[version].push(result)
      }
    }
    for (const [version, runs] of Object.entries(results)) {
      if (!runs.length) continue // RUNS=0 performs the correctness checks only.
      const median = key => {
        const sorted = runs.map(run => run[key]).sort((a, b) => a - b)
        return (sorted[Math.floor(passes / 2)] + sorted[Math.floor((passes - 1) / 2)]) / 2
      }
      console.log(JSON.stringify({ provider, version, elapsedMs: median('elapsedMs'), adapterMs: median('adapterMs'), runs }))
    }
  }
  assert.deepEqual(unexpected, [])
} finally { await browser.close() }
