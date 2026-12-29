import assert from 'node:assert/strict'
import { test } from 'node:test'
import { speechClips, speechRanges } from '../speech-audio.js'

const file = new Blob(['mic'], { type: 'audio/mp4' })
const frames = ms => new Float32Array(ms * 16)
const collect = async stream => {
  const clips = []
  for await (const clip of stream) clips.push(clip)
  return clips
}

function decoder(t, read) {
  const previous = globalThis.OfflineAudioContext
  globalThis.OfflineAudioContext = class {
    constructor(channels, length, rate) {
      assert.equal(rate, 16000)
      assert.equal(channels, 1)
    }
    async decodeAudioData(bytes) {
      const channels = await read(new Uint8Array(bytes))
      return { numberOfChannels: channels.length, getChannelData: i => channels[i] }
    }
  }
  t.after(() => {
    if (previous) globalThis.OfflineAudioContext = previous
    else delete globalThis.OfflineAudioContext
  })
}

test('quiet words survive, short pauses stay together and longer pauses split with padding', async t => {
  const pcm = frames(6000).fill(.000002)
  pcm.fill(.0005, 16000, 24000)
  pcm.fill(.04, 32000, 48000)
  pcm.fill(.02, 80000)
  decoder(t, () => [pcm])
  const clips = await collect(speechClips(file))
  assert.deepEqual(clips.map(c => [c.startMs, c.endMs]), [[760, 3240], [4760, 6000]])
  const { blob } = clips[0]
  assert.equal(blob.type, 'audio/wav')
  const bytes = Buffer.from(await blob.arrayBuffer())
  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF')
  assert.equal(bytes.toString('ascii', 8, 16), 'WAVEfmt ')
  assert.equal(bytes.readUInt32LE(4), blob.size - 8)
  assert.equal(bytes.readUInt16LE(20), 1)
  assert.equal(bytes.readUInt16LE(22), 1)
  assert.equal(bytes.readUInt32LE(24), 16000)
  assert.equal(bytes.readUInt16LE(34), 16)
  assert.equal(bytes.readUInt32LE(40), 2480 * 32)
  assert.equal(bytes.readInt16LE(44 + 240 * 32), 16)
})

test('silent microphones and isolated impulses skip provider uploads', async t => {
  const pcm = frames(5000).fill(.000002)
  pcm[16000] = 1
  decoder(t, () => [pcm])
  assert.deepEqual(await collect(speechClips(file)), [])
})

test('local preflight reports the same ranges without constructing WAVs or sending audio', async t => {
  const pcm = frames(7000).fill(.01, 400 * 16, 700 * 16).fill(.1, 4000 * 16)
  decoder(t, () => [pcm])
  const expected = (await collect(speechClips(file))).map(({ startMs, endMs }) => ({ startMs, endMs }))
  const Original = Blob
  let wavs = 0
  globalThis.Blob = class extends Original {
    constructor(data, options) {
      super(data, options)
      if (this.type === 'audio/wav') wavs++
    }
  }
  t.after(() => { globalThis.Blob = Original })
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw Error('Unexpected network request') })
  const progress = []
  assert.deepEqual(await collect(speechRanges(file, undefined, ms => progress.push(ms))), expected)
  assert.deepEqual(progress, [7000])
  assert.equal(wavs, 0)
  assert.equal(fetch.mock.callCount(), 0)
})

test('stereo decoding averages both channels and clips samples to signed 16-bit bounds', async t => {
  const left = frames(500).fill(1.4), right = frames(500).fill(1)
  left[1] = -1.4
  right[1] = -1
  right[2] = -1.4
  decoder(t, () => [left, right])
  const [{ blob }] = await collect(speechClips(file))
  const wav = Buffer.from(await blob.arrayBuffer())
  assert.equal(wav.readInt16LE(44), 32767)
  assert.equal(wav.readInt16LE(46), -32768)
  assert.equal(wav.readInt16LE(48), 0)
})

const marker = [31, 67, 182, 117, 1, 255, 255, 255, 255, 255, 255, 255, 231]
function webm(count) {
  return new Blob(['head', ...Array.from({ length: count }, (_, i) => Uint8Array.of(...marker, i))],
    { type: 'audio/webm;codecs=opus' })
}

test('bounded WebM decode keeps speech continuous across windows and splits on a natural pause', async t => {
  const mic = webm(30)
  const pcm = frames(90000).fill(.06)
  pcm.fill(0, 9000 * 16, 9300 * 16)
  pcm.fill(0, 66000 * 16, 66300 * 16)
  const calls = []
  decoder(t, data => {
    const first = data[17]
    const end = data.at(-1) + 1
    assert.ok(end - first <= 7)
    calls.push([first, end])
    return [pcm.slice(first * 48000, end * 48000)]
  })
  const clips = await collect(speechClips(mic))
  assert.ok(calls.length > 1)
  assert.equal(clips.length, 3)
  assert.ok(clips[0].endMs >= 9000 && clips[0].endMs <= 9300)
  assert.ok(clips[1].endMs >= 66000 && clips[1].endMs <= 66300)
  let elapsed = 0
  for (const { startMs, endMs, blob } of clips) {
    assert.equal(startMs, elapsed)
    assert.ok(endMs - startMs <= (startMs === 0 ? 12000 : 60000))
    assert.equal(blob.size - 44, (endMs - startMs) * 32)
    elapsed = endMs
  }
  assert.equal(elapsed, 90000)
})

test('a short pause ending on a WebM window edge stays within one turn', async t => {
  const pcm = frames(24000).fill(.04, 14000 * 16, 17000 * 16).fill(.04, 17980 * 16, 19000 * 16)
  decoder(t, data => [pcm.slice(data[17] * 48000, (data.at(-1) + 1) * 48000)])
  const clips = await collect(speechClips(webm(8)))
  assert.deepEqual(clips.map(c => [c.startMs, c.endMs]), [[13760, 19240]])
})

test('WebM scanning crosses a split marker and starts before reading the whole file', async t => {
  // Place the seventh marker six bytes before the 256 KiB read boundary.
  const size = (256 * 1024 - 6 - 4) / 6
  const blocks = Array.from({ length: 60 }, (_, index) => {
    const data = new Uint8Array(size).fill(index)
    data.set(marker)
    return data
  })
  const recording = new Blob(['head', ...blocks])
  let read = 0, first
  const mic = {
    type: 'audio/webm', size: recording.size,
    slice(start, end) {
      read = Math.max(read, Math.min(end, recording.size))
      return recording.slice(start, end)
    },
  }
  decoder(t, data => {
    assert.equal((data.length - 4) / size, data.at(-1) - data[17] + 1)
    return [frames((data.at(-1) - data[17] + 1) * 60)]
  })
  const progress = []
  const ranges = await collect(speechRanges(mic, undefined, ms => {
    first ??= read
    progress.push(ms)
  }))
  assert.deepEqual(ranges, [])
  assert.ok(first < recording.size)
  assert.equal(progress.at(-1), 3600)
})

test('unaligned WebM windows preserve WAV samples, energy and times on direct and preflight paths', async t => {
  const count = 37, length = 21123
  const pcm = Float32Array.from({ length: count * length }, (_, i) => ((i % 113) - 56) / 256)
  pcm.fill(0, 28000 * 16, 30000 * 16)
  let busy = 0, peak = 0
  decoder(t, async data => {
    if (data.length === file.size) return [pcm]
    peak = Math.max(peak, ++busy)
    if (!data[17]) await new Promise(resolve => setImmediate(resolve))
    busy--
    return [pcm.slice(data[17] * length, (data.at(-1) + 1) * length)]
  })
  const whole = await collect(speechClips(file))
  const mic = webm(count)
  const clips = await collect(speechClips(mic))
  const expected = whole.map(({ startMs, endMs }) => ({ startMs, endMs }))
  const progress = []
  assert.deepEqual(await collect(speechRanges(mic, undefined, ms => progress.push(ms))), expected)
  const replay = await collect(speechClips(mic))
  assert.equal(progress.at(-1), Math.round(pcm.length / 16))
  assert.deepEqual(clips.map(({ startMs, endMs }) => ({ startMs, endMs })), expected)
  assert.deepEqual(replay.map(({ startMs, endMs }) => ({ startMs, endMs })), expected)
  assert.ok(peak > 0 && peak <= 4)
  assert.notEqual(pcm.length % 320, 0)
  for (let i = 0; i < clips.length; i++) {
    const actual = Buffer.from(await clips[i].blob.arrayBuffer())
    assert.ok(actual.equals(Buffer.from(await whole[i].blob.arrayBuffer())))
    assert.ok(actual.equals(Buffer.from(await replay[i].blob.arrayBuffer())))
    // Compute 20 ms mean power from the source. Zero-pad the final
    // partial frame without rounding its sample count to milliseconds.
    const offset = clips[i].startMs * 16
    const samples = (actual.length - 44) / 2
    const levels = new Float32Array(Math.ceil(samples / 320))
    for (let n = 0; n < levels.length; n++) {
      let power = 0
      for (let j = n * 320; j < Math.min(samples, (n + 1) * 320); j++) {
        power += pcm[offset + j] ** 2
      }
      levels[n] = power / 320
    }
    assert.deepEqual(whole[i].energy, levels)
    assert.deepEqual(clips[i].energy, levels)
    assert.deepEqual(replay[i].energy, levels)
  }
})

test('Opus overlap skips a second decode only when both packet layout and native length agree', async t => {
  const header = 'OpusHead\x01\x01\0\0'
  const cluster = Uint8Array.of(...marker, 0x81, 0, 0xa3, 0x8c, 0x81, 0, 0, 0x80, 0xfb, 3, 255, 254, 255, 254, 255, 254)
  const mic = () => new Blob([header, ...Array(20).fill(cluster)], { type: 'audio/webm' })
  let calls = 0, ms = 60
  decoder(t, data => {
    calls++
    return [frames(ms * (data.length - header.length) / cluster.length).fill(.02)]
  })
  assert.deepEqual(await collect(speechRanges(mic())), [{ startMs: 0, endMs: 1200 }])
  assert.equal(calls, 4)
  calls = 0
  ms = 59
  assert.deepEqual(await collect(speechRanges(mic())), [{ startMs: 0, endMs: 1180 }])
  assert.equal(calls, 7)
  calls = 0
  ms = 60
  cluster[20] = 0x82 // Laced packets require native overlap measurement.
  assert.deepEqual(await collect(speechRanges(mic())), [{ startMs: 0, endMs: 1200 }])
  assert.equal(calls, 7)
})

test('a broken decode is not mistaken for a silent track', async t => {
  let data = frames(0)
  decoder(t, () => [data])
  await assert.rejects(collect(speechClips(file)), { name: 'EncodingError' })
  data = frames(500).fill(NaN)
  await assert.rejects(collect(speechClips(file)), { name: 'EncodingError' })
  await assert.rejects(collect(speechRanges(file)), { name: 'EncodingError' })
  data = frames(500).fill(1e30)
  await assert.rejects(collect(speechRanges(file)), { name: 'EncodingError' })
})

test('speech ending just beyond either cutoff leaves enough context in its final clip', async t => {
  let pcm
  decoder(t, () => [pcm])
  for (const [ms, count] of [[12020, 2], [71960, 3]]) {
    pcm = frames(ms).fill(.1)
    const clips = await collect(speechClips(file))
    assert.equal(clips.length, count)
    const last = clips.at(-1)
    assert.equal(clips.at(-2).endMs, last.startMs)
    assert.equal(last.endMs, ms)
    assert.ok(last.endMs - last.startMs >= 300)
  }
})

test('a pause with room noise beats a slightly quieter dip inside speech without losing or doubling samples', async t => {
  const samples = frames(82500).fill(.0625)
  for (const at of [9000, 66000]) {
    samples.fill(.0021, (at - 300) * 16, (at + 300) * 16)
    samples.fill(.002, (at + 1500) * 16, (at + 1620) * 16)
  }
  const mic = webm(25)
  const step = 3300 * 16
  decoder(t, data => [data.length === file.size ? samples : samples.slice(data[17] * step, (data.at(-1) + 1) * step)])
  const expected = [[0, 9000], [9000, 66000], [66000, 82500]]
  const times = ({ startMs, endMs }) => [startMs, endMs]
  assert.deepEqual((await collect(speechRanges(file))).map(times), expected)
  assert.deepEqual((await collect(speechRanges(mic))).map(times), expected)
  const clips = await collect(speechClips(mic))
  assert.deepEqual(clips.map(times), expected)
  const raw = await Promise.all(clips.map(async c => Buffer.from(await c.blob.arrayBuffer(), 44)))
  const reference = Int16Array.from(samples, s => Math.round(s * 32768))
  assert.ok(Buffer.concat(raw).equals(Buffer.from(reference.buffer)))
})

test('without a clear pause the cut keeps contiguous audio and respects the WAV cap', async t => {
  const samples = frames(135000).fill(.03)
  decoder(t, () => [samples])
  const clips = await collect(speechClips(file))
  assert.deepEqual(clips.map(c => [c.startMs, c.endMs]), [[0, 11940], [11940, 71880], [71880, 131820], [131820, 135000]])
  assert.equal(clips.reduce((sum, c) => sum + c.blob.size - 44, 0), samples.length * 2)
})

test('a short opening turn consumes the first cap even when a retry skips it', async t => {
  const samples = frames(50000).fill(.08, 0, 2000 * 16).fill(.04, 5000 * 16)
  decoder(t, () => [samples])
  const expected = [{ startMs: 0, endMs: 2240 }, { startMs: 4760, endMs: 50000 }]
  assert.deepEqual(await collect(speechRanges(file)), expected)
  const retry = await collect(speechClips(file, undefined, undefined, n => n === 1))
  assert.deepEqual(retry.map(({ startMs, endMs }) => ({ startMs, endMs })), expected)
  assert.equal(retry[0].blob, undefined)
  assert.equal(retry[0].energy, undefined)
  assert.equal(retry[1].energy.length, (50000 - 4760) / 20)
})

test('pauses crossing the first and subsequent caps cannot send oversized WAVs', async t => {
  const pcm = frames(78000).fill(.05).fill(0, 11960 * 16, 12860 * 16).fill(0, 71960 * 16, 72860 * 16)
  decoder(t, () => [pcm])
  const expected = [{ startMs: 0, endMs: 12000 }, { startMs: 12000, endMs: 72000 }, { startMs: 72000, endMs: 78000 }]
  assert.deepEqual(await collect(speechRanges(file)), expected)
  const clips = await collect(speechClips(file))
  assert.deepEqual(clips.map(({ startMs, endMs }) => ({ startMs, endMs })), expected)
  assert.equal(clips[0].blob.size, 384044)
  assert.equal(clips[1].blob.size, 1920044)
})

test('a short pause at the end of a decode window gives the same safe split as one long decode', async t => {
  const pcm = frames(20400).fill(.0005).fill(0, 11960 * 16, 12160 * 16)
  const length = 2040 * 16
  decoder(t, data => [data.length === file.size ? pcm : pcm.slice(data[17] * length, (data.at(-1) + 1) * length)])
  const ranges = [{ startMs: 0, endMs: 12000 }, { startMs: 12000, endMs: 20400 }]
  assert.deepEqual(await collect(speechRanges(file)), ranges)
  assert.deepEqual(await collect(speechRanges(webm(10))), ranges)
})

test('pause centers give both words context and remain sample exact across a WebM window', async t => {
  const pcm = frames(30000).fill(.05)
  const mic = webm(20)
  decoder(t, data => [data.length === file.size ? pcm : pcm.slice(data[17] * 24000, (data.at(-1) + 1) * 24000)])
  for (const [left, right, cut] of [[9000, 9900, 9460], [8500, 9300, 9000]]) {
    pcm.fill(.05).fill(0, left * 16, right * 16)
    const reference = await collect(speechClips(file))
    assert.equal(reference[0].endMs, cut)
    assert.equal(reference[1].startMs, cut)
    const replay = await collect(speechClips(mic))
    assert.equal(replay.length, reference.length)
    for (let i = 0; i < replay.length; i++) {
      assert.equal(replay[i].startMs, reference[i].startMs)
      assert.equal(replay[i].endMs, reference[i].endMs)
      assert.ok(Buffer.from(await replay[i].blob.arrayBuffer()).equals(Buffer.from(await reference[i].blob.arrayBuffer())))
    }
  }
})

test('abort before, during or between decodes never appears as missing speech', async t => {
  let controller = new AbortController()
  controller.abort()
  await assert.rejects(collect(speechClips(file, controller.signal)), { name: 'AbortError' })
  controller = new AbortController()
  let cancel = true
  decoder(t, () => {
    if (cancel) controller.abort()
    return [frames(4000).fill(.1).fill(0, 16000, 48000)]
  })
  await assert.rejects(collect(speechClips(file, controller.signal)), { name: 'AbortError' })
  controller = new AbortController()
  cancel = false
  const stream = speechClips(file, controller.signal)
  assert.equal((await stream.next()).done, false)
  controller.abort()
  await assert.rejects(stream.next(), { name: 'AbortError' })
})

test('unreadable microphone reports an encoding error rather than an empty transcript', async t => {
  decoder(t, () => { throw Error('unsupported container') })
  await assert.rejects(collect(speechClips(file)), { name: 'EncodingError' })
})

test('stop releases a stalled native decode or WebM read before the browser settles it', async t => {
  let stalled
  decoder(t, () => stalled.promise)
  const blocked = {
    type: 'audio/webm', size: 80,
    slice: () => ({ arrayBuffer: () => stalled.promise }),
  }
  for (const input of [file, blocked]) {
    stalled = Promise.withResolvers()
    const controller = new AbortController()
    const stream = collect(speechClips(input, controller.signal))
    await new Promise(resolve => setImmediate(resolve))
    controller.abort()
    const result = await Promise.race([
      stream.catch(error => error.name),
      new Promise(resolve => setImmediate(resolve, 'still waiting')),
    ])
    stalled.reject(Error('late failure'))
    assert.equal(result, 'AbortError')
  }
})

test('a later WebM failure stays ordered and may be abandoned without an unhandled rejection', async t => {
  decoder(t, async data => {
    if (data[17]) throw Error('broken second window')
    await new Promise(resolve => setImmediate(resolve))
    return [frames(3000).fill(.1, 0, 16000)]
  })
  const mic = webm(20)
  const first = { startMs: 0, endMs: 1240 }
  const scan = speechRanges(mic)
  assert.deepEqual((await scan.next()).value, first)
  await assert.rejects(scan.next(), { name: 'EncodingError' })
  const stopped = speechRanges(mic)
  assert.deepEqual((await stopped.next()).value, first)
  await stopped.return()
})

test('silent WebM tracks advance progress between windows without sending empty requests', async t => {
  decoder(t, data => [frames((data.at(-1) - data[17] + 1) * 3000)])
  const scanned = []
  const clips = await collect(speechClips(webm(20), undefined, ms => scanned.push(ms)))
  assert.deepEqual(clips, [])
  assert.equal(scanned.length, 4)
  assert.ok(scanned.every((ms, i) => ms > (scanned[i - 1] ?? 0)))
  assert.equal(scanned.at(-1), 60000)
})

test('preflight honors cancellation even on the last progress callback', async t => {
  const controller = new AbortController()
  decoder(t, () => [frames(80)])
  const ranges = speechRanges(file, controller.signal, () => controller.abort())
  await assert.rejects(collect(ranges), { name: 'AbortError' })
})

test('resume skips WAV encoding but still reports boundaries for every accepted clip', async t => {
  const pcm = frames(9900)
  for (const at of [300, 3300, 6300, 9300]) pcm.fill(.1, at * 16, (at + 400) * 16)
  decoder(t, () => [pcm])
  const all = await collect(speechClips(file))
  const next = await collect(speechClips(file, undefined, undefined, number => number === 1 || number === 3))
  const times = clip => [clip.startMs, clip.endMs]
  assert.deepEqual(next.map(times), all.map(times))
  assert.deepEqual(next.map(clip => Boolean(clip.blob)), [false, true, false, true])
  for (const i of [1, 3]) assert.deepEqual(await next[i].blob.arrayBuffer(), await all[i].blob.arrayBuffer())
})

test('complete WebM estimates skip quiet windows and resume keeps exact bytes at every seam', async t => {
  const mic = webm(48)
  const pcm = frames(144000)
  for (const [start, end] of [[30, 900], [56000, 79000], [124300, 126400], [141500, 144000]]) {
    for (let i = start * 16; i < end * 16; i++) pcm[i] = (i % 97) / 500
  }
  const decoded = []
  decoder(t, data => {
    decoded.push(data[17])
    return [pcm.slice(data[17] * 48000, (data.at(-1) + 1) * 48000)]
  })
  const reference = await collect(speechClips(mic))
  const full = decoded.length
  const plan = await collect(speechRanges(mic))
  assert.equal(plan.length, 4)
  assert.deepEqual(plan, reference.map(({ startMs, endMs }) => ({ startMs, endMs })))
  for (const omit of [[], [1], [1, 3], [2, 3], [1, 2, 3, 4]]) {
    const progress = []
    decoded.length = 0
    const clips = await collect(speechClips(mic, undefined, ms => progress.push(ms), index => omit.includes(index)))
    assert.ok(decoded.length < full)
    if (omit.length === clips.length) assert.equal(decoded.length, 0)
    assert.deepEqual(clips.map(({ startMs, endMs }) => ({ startMs, endMs })), plan)
    assert.equal(progress.at(-1), 144000)
    assert.deepEqual(progress, progress.toSorted((a, b) => a - b))
    for (const [i, clip] of clips.entries()) {
      if (omit.includes(i + 1)) {
        assert.equal(clip.blob, undefined)
        assert.equal(clip.energy, undefined)
      } else {
        assert.deepEqual(await clip.blob.arrayBuffer(), await reference[i].blob.arrayBuffer())
        assert.deepEqual(clip.energy, reference[i].energy)
      }
    }
  }
})

test('an interrupted estimate never skips later audio and changed decode lengths fail closed', async t => {
  const mic = webm(24)
  let short = false
  decoder(t, data => {
    const start = data[17] * 3000, end = (data.at(-1) + 1) * 3000
    return [frames(end - start - (short ? 10 : 0)).fill(.2)]
  })
  const scan = speechRanges(mic)
  await scan.next()
  await scan.return()
  short = true
  const fresh = await collect(speechClips(mic))
  assert.ok(fresh.length > 1)
  short = false
  await collect(speechRanges(mic))
  short = true
  await assert.rejects(collect(speechClips(mic)), { name: 'EncodingError' })
  // The discarded index cannot cause a permanent failure on retry.
  assert.equal((await collect(speechClips(mic))).length, fresh.length)
})
