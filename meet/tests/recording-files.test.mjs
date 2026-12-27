import assert from 'node:assert/strict'
import { test } from 'node:test'
import { crc32 } from 'node:zlib'
import { checksum, recordingFiles, storedZip, withDuration } from '../recording-files.js'
import { openRecording, recordingDate } from '../recording-import.js'
import { recordingTime, recordingStorage } from '../recording-library.js'

const signatures = {
  webm: [26, 69, 223, 163, 159, 66, 134, 129],
  ogg: [79, 103, 103, 83, 0, 2, 0, 0],
  mp4: [0, 0, 0, 32, 102, 116, 121, 112],
}
function audio(type = 'webm') {
  return new Blob([Uint8Array.from(signatures[type]), 'payload'], { type: 'audio/' + type })
}
function example(type) {
  const blob = audio(type)
  return recordingFiles(['', 'Ari', 'Ari', '👋', '山田', 'يوسف', 'A/B', '𠜎'.repeat(44)]
    .map((label, i) => ({ label, blob, offsetMs: i * 123 })), 3970001, [])
}

test('the recovery label distinguishes durable audio from tab-only, incomplete and unverified copies', () => {
  const files = example('webm')
  const copy = { durationMs: files.durationMs, count: files.count, expiresAt: 2000, interrupted: false }
  const active = { files, recoveryId: 'local', copy }
  const state = overrides => recordingStorage({ ...active, ...overrides }, 1000)
  assert.equal(state({}), 'local')
  assert.equal(state({ recoveryId: null }), 'tab')
  assert.equal(state({ downloaded: true, recoveryId: null }), 'tab')
  assert.equal(state({ imported: true }), 'import')
  assert.equal(state({ copyMissing: true }), 'tab')
  assert.equal(state({ copyUnknown: true }), 'unknown')
  assert.equal(state({ copy: null }), 'unknown')
  assert.equal(state({ copy: { ...copy, expiresAt: undefined } }), 'unknown')
  assert.equal(state({ copy: { ...copy, interrupted: true } }), 'partial')
  assert.equal(state({ copy: { ...copy, count: copy.count - 1 } }), 'partial')
  assert.equal(state({ copy: { ...copy, durationMs: copy.durationMs - 1 } }), 'partial')
  assert.equal(recordingStorage(active, 2000), 'tab')
  const snapshot = { recoveryId: 'local', snapshot: true, files: copy }
  assert.equal(recordingStorage(snapshot, 1000), 'local')
  assert.equal(recordingStorage(snapshot, 2000), 'unknown')
})

test('CRC matches zlib for uneven, unaligned stream chunks without buffering the entire file', async () => {
  const bytes = Uint8Array.from({ length: 1024 ** 2 + 13 }, (_, i) => i * 31)
  for (const size of [0, 1, 2, 3, 4, 5, 8, 30, 8191, bytes.length]) {
    let total = 0
    const blob = { stream: () => new ReadableStream({
      start(controller) {
        for (let i = 0; i < size; i += 1357) controller.enqueue(bytes.subarray(i, Math.min(size, i + 1357)))
        controller.close()
      },
    }) }
    assert.equal(await checksum(blob, undefined, n => { total += n }), crc32(bytes.subarray(0, size)))
    assert.equal(total, size)
  }
})

test('recording ZIP reopens locally with safe names, offsets and duration in all recorder formats', async () => {
  for (const type of Object.keys(signatures)) {
    const files = example(type)
    const exported = [], imported = []
    const zip = await files.archive({ progress: n => exported.push(n) })
    const reopened = await openRecording(zip, { progress: n => imported.push(n) })
    for (const updates of [exported, imported]) {
      assert.ok(updates.length > 1)
      assert.ok(updates.every((value, i) => value > (updates[i-1] ?? 0)))
      assert.equal(updates.at(-1), 1)
    }
    assert.equal(reopened.mix.blob.type, 'audio/' + type)
    assert.deepEqual(await reopened.mix.blob.arrayBuffer(), await files.mix.blob.arrayBuffer())
    assert.equal(reopened.bytes, files.bytes)
    assert.equal(reopened.durationMs, files.durationMs)
    assert.equal(recordingTime(reopened.durationMs), '1:06:10')
    assert.equal(recordingTime(59001), '0:59')
    assert.equal(reopened.count, 7)
    assert.deepEqual(reopened.microphones.map(m => m.offsetMs), files.microphones.map(m => m.offsetMs))
    assert.deepEqual(reopened.microphones.map(m => m.label), ['Ari', 'Ari', 'mic', '山田', 'يوسف', 'AB', '𠜎'.repeat(40)])
  }
  assert.equal(recordingDate({ name: 'room-to-meet-2026-12-22T15-36-48-tracks (1).zip' }).toISOString(), '2026-12-22T15:36:48.000Z')
  assert.equal(recordingDate({ name: 'renamed.zip', lastModified: 12345 }).getTime(), 12345)
})

test('canceling export or verification never completes a partial download or import', async () => {
  const files = example()
  const zip = await files.archive()
  for (const job of [opts => files.archive(opts), opts => openRecording(zip, opts)]) {
    const controller = new AbortController()
    const opts = { signal: controller.signal, progress: () => controller.abort() }
    await assert.rejects(job(opts), { name: 'AbortError' })
    await assert.rejects(job(opts), { name: 'AbortError' })
  }
})

test('import preserves interruption timing and old silence ranges without unrelated metadata', async () => {
  async function open(gaps) {
    const files = recordingFiles(['', 'Ari'].map(label => ({ label, blob: audio(), offsetMs: 0 })), 3000, gaps)
    return openRecording(await files.archive())
  }
  const gap = { atMs: 1000, durationMs: 9000 }
  const restored = await open([{ ...gap, reason: 'private' }])
  assert.deepEqual(restored.gaps, [gap])
  const legacy = { startMs: 1400, endMs: 2600 }
  assert.deepEqual((await open([legacy])).gaps, [legacy])
  for (const gaps of [null, 'gap', [null], [{ ...gap, atMs: -1 }], [{ ...gap, atMs: 3001 }],
    [{ ...gap, durationMs: -1 }], [{ ...gap, durationMs: '9000' }], [{ ...legacy, endMs: 1200 }]]) {
    await assert.rejects(open(gaps))
  }
})

test('import rejects truncation, corrupt audio and mismatched headers', async () => {
  const zip = await example().archive()
  const bytes = Buffer.from(await zip.arrayBuffer())
  const directory = bytes.readUInt32LE(bytes.length - 6)
  for (const offset of [0, 8, 14, 30, bytes.indexOf('payload'), bytes.lastIndexOf('payload'), directory + 10, directory + 42, bytes.length - 6]) {
    const altered = Buffer.from(bytes)
    altered[offset] ^= 1
    await assert.rejects(openRecording(new Blob([altered])))
  }
  await assert.rejects(openRecording(zip.slice(0, zip.size - 22)))
  await assert.rejects(openRecording(new Blob(['not a zip'])))
})

test('import requires matching Room to Meet audio, layout and local timing data', async () => {
  async function invalid({ offsetMs = 0, durationMs = 900, name = '01-Sam.webm', blob = audio(), manifestName = name, mixOffset = 0 }) {
    const entries = [{ name: 'mix.webm', blob: audio() }, { name, blob }, {
      name: 'timing.json',
      blob: new Blob([JSON.stringify({ durationMs, files: [{ name: 'mix.webm', offsetMs: mixOffset }, { name: manifestName, offsetMs }] })]),
    }]
    await assert.rejects(openRecording(await storedZip(entries)))
  }
  for (const offsetMs of [-1, null, '0', 9999, 0.01]) await invalid({ offsetMs })
  for (const durationMs of [0, 0.01, -1, null]) await invalid({ durationMs })
  for (const name of ['01- <img>.webm', '01-Sam.ogg', '02-Sam.webm', 'timing.json']) await invalid({ name })
  await invalid({ manifestName: '01-other.webm' })
  await invalid({ blob: audio('ogg') })
  await invalid({ mixOffset: 700 })
})

test('an unresponsive ZIP worker times out only after a full minute without progress', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const closed = []
  let instance
  for (const [key, value] of Object.entries({ document: {}, Worker: class {
    constructor() { instance = this }
    postMessage() {}
    terminate() { closed.push(this) }
  } })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value, configurable: true })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original)
      else delete globalThis[key]
    })
  }
  const zip = storedZip([{ name: 'large.webm', blob: { size: 5 * 1024 ** 2 } }])
  t.mock.timers.tick(55000)
  instance.onmessage({ data: { progress: .4 } })
  t.mock.timers.tick(55000)
  await Promise.resolve()
  assert.equal(closed.length, 0)
  t.mock.timers.tick(5001)
  await assert.rejects(zip, /stopped responding/)
  assert.deepEqual(closed, [instance])
})

test('a stuck WebM header read cannot hold live recording finalization open forever', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const blob = { type: 'audio/webm', slice() { return { arrayBuffer: () => new Promise(() => {}) } } }
  const reading = withDuration(blob, 3000)
  t.mock.timers.tick(30001)
  await assert.rejects(reading, /timeout/)
})
