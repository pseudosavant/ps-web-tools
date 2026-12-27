import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createAudioRecording } from '../recording-audio.js'
import { openRecording } from '../recording-import.js'
import { clearRecoveries, deleteRecovery, listRecoveries, recoverRecording,
  startRecovery, supportsRecovery } from '../recording-recovery.js'

function useGlobal(t, key, descriptor) {
  const original = Object.getOwnPropertyDescriptor(globalThis, key)
  Object.defineProperty(globalThis, key, { configurable: true, ...descriptor })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, key, original)
    else delete globalThis[key]
  })
}

// Stage requests until commit to simulate a quota error after adding chunks.
function storage(t) {
  const locks = new Map()
  const state = { takes: new Map(), chunks: new Map(), opens: 0, writes: 0 }
  useGlobal(t, 'navigator', { value: { locks: {
    async request(name, options, run) {
      const active = locks.get(name) ?? new Set()
      const exclusive = options.mode !== 'shared'
      if (active.size && (exclusive || [...active].some(lock => lock.exclusive))) {
        if (options.ifAvailable) return run(null)
        await Promise.all([...active].map(lock => lock.done))
        return this.request(name, options, run)
      }
      let release
      const lock = { name, exclusive, done: new Promise(resolve => { release = resolve }) }
      active.add(lock)
      locks.set(name, active)
      try { return await run(lock) } finally { active.delete(lock); release() }
    },
  } } })
  useGlobal(t, 'IDBKeyRange', { value: {
    bound: ([id, start], [, end]) => ({ id, start, end }),
  } })
  function matching({ id, start, end }) {
    return [...state.chunks.keys()].filter(([key, n]) => key === id && n >= start && n <= end)
  }
  const db = {
    close() {},
    transaction(_, mode) {
      if (state.closed) {
        state.closed = false
        throw new DOMException('Lost connection', 'InvalidStateError')
      }
      const actions = []
      const takes = {
        get: id => ({ result: structuredClone(state.takes.get(id)) }),
        getAllKeys: () => ({ result: [...state.takes.keys()] }),
        put: value => actions.push(() => state.takes.set(value.id, structuredClone(value))),
        delete: id => actions.push(() => state.takes.delete(id)),
      }
      const chunks = {
        add: (value, key) => actions.push(() => state.chunks.set(key, structuredClone(value))),
        getAllKeys: (range, limit) => ({ result: matching(range).slice(0, limit) }),
        getAll: range => ({ result: matching(range).map(key => state.chunks.get(key)) }),
        delete: range => actions.push(() => matching(range).forEach(key => state.chunks.delete(key))),
      }
      const tx = { objectStore: store => store === 'takes' ? takes : chunks }
      queueMicrotask(() => {
        if (mode === 'readwrite') {
          if (state.full || state.writes === state.failAt) return tx.onabort()
          state.writes++
          actions.forEach(action => action())
        }
        tx.oncomplete()
      })
      return tx
    },
  }
  useGlobal(t, 'indexedDB', { value: {
    open() {
      state.opens++
      const request = { result: db }
      queueMicrotask(() => request.onsuccess())
      return request
    },
  } })
  return state
}

const tick = () => new Promise(resolve => setImmediate(resolve))
const append = (writer, n = 0, index = 0) => writer.append(index, index ? '山田 /../B' : '',
  index ? 123 : 0, 'audio/webm', 3000 + n, new Blob([Uint8Array.of(n)]))

test('active recordings in different tabs survive cleanup and cannot be read or deleted', async t => {
  const db = storage(t)
  const a = startRecovery(), b = startRecovery()
  append(a)
  append(b)
  await tick()
  assert.equal(db.takes.size, 2)
  const [id] = db.takes.keys()
  await assert.rejects(recoverRecording(id), /in use/)
  await assert.rejects(deleteRecovery(id), /in use/)
  assert.deepEqual(await listRecoveries(), [])
  await clearRecoveries()
  assert.equal(db.chunks.size, 2)
  const first = await a.finish(3000, false)
  const second = await b.finish(3001, false)
  await deleteRecovery(first)
  await deleteRecovery(first)
  assert.deepEqual([...db.takes.keys()], [second])
  assert.equal(db.chunks.size, 1)
  await clearRecoveries()
  assert.equal(db.takes.size, 0)
  assert.equal(db.chunks.size, 0)
})

test('deleting a large copy can resume after interruption without exposing a partial recording', async t => {
  const state = storage(t)
  const writer = startRecovery()
  for (let i = 0; i < 1800; i++) append(writer, i, i % 2)
  const id = await writer.finish(9000, false)
  const keep = startRecovery()
  append(keep)
  const second = await keep.finish(3200, false)
  const before = state.writes
  state.failAt = before
  await assert.rejects(deleteRecovery(id))
  assert.equal((await recoverRecording(id)).files.count, 1)
  state.failAt = before + 1
  await assert.rejects(deleteRecovery(id))
  assert.deepEqual(state.takes.get(id), { id, updated: 0, tracks: [] })
  assert.ok(state.chunks.size > 1 && state.chunks.size < 1801)
  state.failAt = undefined
  assert.deepEqual((await listRecoveries()).map(entry => entry.id), [second])
  assert.ok(state.writes - before >= 4)
  assert.equal(state.chunks.size, 1)
  assert.equal(state.takes.size, 1)
  await assert.rejects(recoverRecording(id), /unavailable/)
  assert.equal((await recoverRecording(second)).files.mix.blob.size, 1)
})

test('multi-page recovery preserves track order, safe labels, offsets and exact bytes', async t => {
  const db = storage(t)
  const writer = startRecovery()
  for (let i = 0; i < 141; i++) {
    append(writer, i, 1)
    append(writer, 140 - i)
  }
  const id = await writer.finish(4520, false)
  const saved = db.takes.get(id)
  assert.equal(saved.tracks[1].label, '山田 B')
  const restored = await recoverRecording(id)
  const { files, date } = restored
  assert.equal(restored.recoveryId, id)
  assert.equal(restored.interrupted, false)
  assert.equal(files.durationMs, 4520)
  assert.equal(files.microphones[0].offsetMs, 123)
  const bytes = Array.from({ length: 141 }, (_, i) => i)
  assert.deepEqual([...new Uint8Array(await files.microphones[0].blob.arrayBuffer())], bytes)
  assert.deepEqual([...new Uint8Array(await files.mix.blob.arrayBuffer())], bytes.reverse())
  assert.deepEqual(await listRecoveries(), [{ id, date, expiresAt: saved.updated + 86400000,
    interrupted: false, count: 1, durationMs: 4520, bytes: 282 }])
  db.chunks.delete([...db.chunks.keys()][17])
  await assert.rejects(recoverRecording(id), /Missing audio chunks/)
})

test('clearing waits for a pending restore instead of silently retaining the recording', async t => {
  const db = storage(t)
  const writer = startRecovery()
  for (let i = 0; i < 200; i++) append(writer, i)
  const id = await writer.finish(4000, false)
  const [restored] = await Promise.all([recoverRecording(id), clearRecoveries()])
  assert.equal(restored.files.mix.blob.size, 200)
  assert.equal(db.chunks.size, 0)
  assert.equal(db.takes.size, 0)
})

// A metadata-only streaming header exercises the WebM duration patch.
function streamingHeader() {
  const view = new DataView(new ArrayBuffer(60))
  view.setUint32(0, 0x1a45dfa3)
  view.setUint8(4, 0x80)
  view.setUint32(5, 0x18538067)
  view.setUint32(9, 0x01ffffff)
  view.setUint32(13, 0xffffffff)
  view.setUint32(17, 0x1549a966)
  view.setUint8(21, 0x99)
  view.setUint32(22, 0x2ad7b183)
  view.setUint32(25, 0x830f4240)
  view.setUint16(29, 0x4d80)
  view.setUint8(31, 0x86)
  view.setUint16(38, 0x5741)
  view.setUint8(40, 0x86)
  view.setUint32(47, 0x1654ae6b)
  return new Blob([view.buffer])
}

test('interrupted ZIP keeps the longest checkpoint and its unequal per-track durations', async t => {
  const db = storage(t)
  const writer = startRecovery()
  const offsets = [0, 15, 3500], ends = [9350, 9050, 11500]
  ends.forEach((end, i) => writer.append(i, 'Speaker', offsets[i], 'audio/webm', end, streamingHeader()))
  await tick()
  db.full = true
  const id = await writer.finish(15000, false)
  const { interrupted, files } = await recoverRecording(id)
  assert.equal(interrupted, true)
  const restored = await openRecording(await files.archive())
  assert.equal(restored.durationMs, 11500)
  const tracks = [restored.mix, ...restored.microphones]
  const lengths = await Promise.all(tracks.map(async ({ blob }) => new DataView(await blob.arrayBuffer()).getFloat64(50)))
  assert.deepEqual(lengths, [9350, 9035, 8000])
  const actualEnds = tracks.map((track, i) => track.offsetMs + lengths[i])
  assert.deepEqual(actualEnds, ends)
  assert.equal(restored.durationMs - Math.min(...actualEnds), 2450)
})

test('failed write exposes only the previous atomic checkpoint, marked interrupted', async t => {
  const db = storage(t)
  let errors = 0
  const writer = startRecovery(() => errors++)
  append(writer)
  append(writer, 1, 2)
  await tick()
  db.full = true
  append(writer, 2, 1)
  const id = await writer.finish(8000, false)
  db.full = false
  assert.equal(errors, 1)
  assert.equal(db.opens, 1)
  assert.equal(db.chunks.size, 2)
  const { files, interrupted } = await recoverRecording(id)
  assert.equal(interrupted, true)
  assert.equal(files.durationMs, 3001)
  assert.equal(files.count, 1)
  assert.equal(files.microphones[0].label, '山田 B')
  await deleteRecovery(id)
  assert.equal(db.chunks.size, 0)
})

test('suspended storage reopens once, without duplicating chunks or dropping interruptions', async t => {
  const db = storage(t)
  const gaps = []
  let errors = 0
  const writer = startRecovery(() => errors++, gaps)
  append(writer)
  append(writer, 1, 1)
  await tick()
  db.closed = true
  gaps.push({ atMs: 3001, durationMs: 9500 })
  append(writer, 2)
  append(writer, 3, 1)
  const id = await writer.finish(3500, true)
  assert.equal(errors, 0)
  assert.equal(db.opens, 2)
  assert.equal(db.chunks.size, 4)
  const { files, interrupted } = await recoverRecording(id)
  assert.equal(interrupted, true)
  assert.deepEqual(files.gaps, gaps)
  assert.deepEqual([...new Uint8Array(await files.mix.blob.arrayBuffer())], [0, 2])
  assert.deepEqual([...new Uint8Array(await files.microphones[0].blob.arrayBuffer())], [1, 3])
})

test('reconnecting to cleared storage never recreates an incomplete snapshot', async t => {
  const db = storage(t)
  let errors = 0
  const writer = startRecovery(() => errors++)
  append(writer)
  await tick()
  db.takes.clear()
  db.chunks.clear()
  db.closed = true
  append(writer, 1)
  assert.equal(await writer.finish(4000, false), null)
  assert.equal(errors, 1)
  assert.equal(db.opens, 2)
  assert.equal(db.chunks.size, 0)
  assert.equal(db.takes.size, 0)
})

test('opening, listing or recording purges expired audio and its metadata', async t => {
  const db = storage(t)
  for (const action of ['open', 'list', 'record']) {
    const writer = startRecovery()
    append(writer)
    const id = await writer.finish(3000, false)
    db.takes.get(id).updated -= 86400000
    if (action === 'open') await assert.rejects(recoverRecording(id), /unavailable/)
    if (action === 'list') assert.deepEqual(await listRecoveries(), [])
    if (action === 'record') await startRecovery().finish(0, true)
    assert.equal(db.takes.size, 0)
    assert.equal(db.chunks.size, 0)
  }
})

test('denied storage, quota errors and disabled recovery do not affect normal capture', async t => {
  const db = storage(t)
  const node = { connect() {}, stream: { getTracks: () => [] } }
  useGlobal(t, 'AudioContext', { value: class {
    currentTime = 0
    state = 'running'
    async resume() {}
    async close() {}
    createConstantSource() { return { ...node, offset: {}, start() {}, stop() {} } }
    createMediaStreamDestination() { return { ...node } }
    createDynamicsCompressor() { return { ...node, threshold: {}, knee: {}, ratio: {}, attack: {}, release: {} } }
  } })
  useGlobal(t, 'MediaRecorder', { value: class {
    static isTypeSupported() { return true }
    start() {}
    stop() {
      this.ondataavailable({ data: new Blob(['binary placeholder']) })
      this.onstop()
    }
  } })
  let errors = 0
  for (const mode of ['off', 'on', 'full', 'denied']) {
    db.full = mode === 'full'
    if (mode === 'denied') useGlobal(t, 'indexedDB', { get() { throw Error('Denied') } })
    assert.equal(supportsRecovery(), mode !== 'denied')
    const recording = createAudioRecording(assert.fail, mode === 'off' ? undefined :
      { recovery: true, onRecoveryError() { errors++ } })
    await recording.ready
    recording.update([{ name: 'Mic', userId: 'private-id', peerId: 'secret' }], { remote: new Map() })
    const { files, failed, recoveryId } = await recording.finish()
    assert.equal(failed, false)
    assert.equal(files.count, 1)
    assert.equal(Boolean(recoveryId), mode === 'on')
    if (mode === 'off') assert.equal(db.opens, 0)
    if (mode === 'on') assert.doesNotMatch(JSON.stringify(db.takes.get(recoveryId)), /private-id|secret/)
  }
  assert.equal(errors, 2)
})

test('a burst stopped during its first flush commits every page before the final checkpoint', async t => {
  const state = storage(t)
  const writer = startRecovery()
  const bytes = []
  for (let i = 0; i < 3001; i++) {
    append(writer, i)
    bytes.push(i % 256)
  }
  const id = await writer.finish(9999, false)
  assert.ok(state.writes > 1)
  assert.equal(state.takes.get(id).chunks, 3001)
  const controller = new AbortController()
  const changes = []
  await assert.rejects(recoverRecording(id, {
    signal: controller.signal,
    progress(value) { changes.push(value); controller.abort() },
  }), { name: 'AbortError' })
  assert.equal(changes.length, 1)
  assert.ok(changes[0] > 0 && changes[0] < 1)
  const opens = state.opens
  await assert.rejects(recoverRecording(id, { signal: controller.signal }), { name: 'AbortError' })
  assert.equal(state.opens, opens)
  assert.equal((await listRecoveries()).length, 1)
  let progress = 0
  const { files, interrupted } = await recoverRecording(id, {
    progress(value) { assert.ok(value > progress && value <= 1); progress = value },
  })
  assert.equal(progress, 1)
  assert.equal(interrupted, false)
  assert.equal(files.durationMs, 9999)
  assert.deepEqual([...new Uint8Array(await files.mix.blob.arrayBuffer())], bytes)
})

test('malformed audio chunks cannot produce a silently shortened download', async t => {
  const state = storage(t)
  const writer = startRecovery()
  append(writer)
  append(writer, 1, 1)
  const id = await writer.finish(5000, false)
  const [mix] = state.chunks.values()
  mix.index = 9
  await assert.rejects(recoverRecording(id), /Invalid audio chunk/)
  mix.index = 1
  await assert.rejects(recoverRecording(id), /Missing audio chunks/)
  mix.index = 0
  mix.data = new ArrayBuffer(0)
  await assert.rejects(recoverRecording(id), /Missing audio chunks/)
  await deleteRecovery(id)
  assert.equal(state.chunks.size, 0)
})

test('a stalled chunk read releases the writer and preserves the last committed audio', async t => {
  const state = storage(t)
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let failures = 0
  const writer = startRecovery(() => { failures++ })
  append(writer)
  await tick()
  assert.equal(state.chunks.size, 1)
  writer.append(0, '', 0, 'audio/webm', 6000, { size: 1, arrayBuffer: () => new Promise(() => {}) })
  const saved = writer.finish(6100, false)
  await tick()
  t.mock.timers.tick(30001)
  const id = await saved
  assert.equal(failures, 1)
  assert.equal(state.chunks.size, 1)
  const result = await recoverRecording(id)
  assert.equal(result.interrupted, true)
  assert.equal(result.files.durationMs, 3000)
  indexedDB.databases = () => new Promise(() => {})
  const listing = listRecoveries()
  t.mock.timers.tick(30001)
  await assert.rejects(listing, /timeout/)
})
