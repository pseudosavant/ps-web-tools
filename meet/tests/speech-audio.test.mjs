import assert from 'node:assert/strict'
import { test } from 'node:test'
import { speechClips } from '../speech-audio.js'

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

function webm(count) {
  const marker = [31, 67, 182, 117, 1, 255, 255, 255, 255, 255, 255, 255, 231]
  return new Blob(['head', ...Array.from({ length: count }, (_, i) => Uint8Array.of(...marker, i))],
    { type: 'audio/webm;codecs=opus' })
}

test('bounded WebM decode keeps speech continuous across windows and splits on a natural pause', async t => {
  const mic = webm(20)
  const pcm = frames(60000).fill(.06)
  pcm.fill(0, 21000 * 16, 21300 * 16)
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
  assert.ok(clips[0].endMs >= 21000 && clips[0].endMs <= 21300)
  let elapsed = 0
  for (const { startMs, endMs, blob } of clips) {
    assert.equal(startMs, elapsed)
    assert.ok(endMs - startMs <= 25000)
    assert.equal(blob.size - 44, (endMs - startMs) * 32)
    elapsed = endMs
  }
  assert.equal(elapsed, 60000)
})

test('a short pause ending on a WebM window edge stays within one turn', async t => {
  const pcm = frames(24000).fill(.04, 14000 * 16, 17000 * 16).fill(.04, 17980 * 16, 19000 * 16)
  decoder(t, data => [pcm.slice(data[17] * 48000, (data.at(-1) + 1) * 48000)])
  const clips = await collect(speechClips(webm(8)))
  assert.deepEqual(clips.map(c => [c.startMs, c.endMs]), [[13760, 19240]])
})

test('a broken decode is not mistaken for a silent track', async t => {
  let data = frames(0)
  decoder(t, () => [data])
  await assert.rejects(collect(speechClips(file)), { name: 'EncodingError' })
  data = frames(500).fill(NaN)
  await assert.rejects(collect(speechClips(file)), { name: 'EncodingError' })
})

test('speech ending just beyond the cutoff leaves enough context in its final clip', async t => {
  decoder(t, () => [frames(25020).fill(.1)])
  const [first, last] = await collect(speechClips(file))
  assert.equal(first.endMs, last.startMs)
  assert.equal(last.endMs, 25020)
  assert.ok(last.endMs - last.startMs >= 300)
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

test('silent WebM tracks advance progress between windows without sending empty requests', async t => {
  decoder(t, data => [frames((data.at(-1) - data[17] + 1) * 3000)])
  const scanned = []
  const clips = await collect(speechClips(webm(20), undefined, ms => scanned.push(ms)))
  assert.deepEqual(clips, [])
  assert.equal(scanned.length, 4)
  assert.ok(scanned.every((ms, i) => ms > (scanned[i - 1] ?? 0)))
  assert.ok(scanned.at(-1) > 59000 && scanned.at(-1) <= 60000)
})
