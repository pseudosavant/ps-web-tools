import assert from 'node:assert/strict'
import { test } from 'node:test'
import { newToken } from '../invite.js'
import { createRecordingSession } from '../recording-session.js'
import { recordingFiles, storedZip } from '../recording-files.js'

function setup({ openRoom = false, organizer = true, solo = false } = {}) {
  const self = { isSelf: true, name: 'Me', isOrganizer: organizer, userId: 'me', peerId: 'self', connected: true }
  const other = { name: 'Other', userId: 'other', peerId: 'peer', isOrganizer: false, connected: true }
  const state = { sessionId: 'abc', phase: 'active', isOrganizer: organizer, participants: solo ? [self] : [self, other] }
  const sent = [], ended = [], inputs = []
  let now = 0, interruption
  const session = createRecordingSession({
    getState: () => state, getMedia: () => ({}), openRoom, changed() {},
    send(peer, packet) { sent.push({ peer, ...packet }) },
    now: () => now, finished(result, reason) { ended.push(reason) },
    create: (_, options) => {
      interruption = options.onInterruption
      return {
        ready: Promise.resolve(), update: people => inputs.push(people.map(person => person.userId)),
        elapsed: () => now, finish() { inputs.push('closed') }, resume() { interruption(false) },
      }
    }
  })
  function advance(ms, sync = true) { now += ms; if (sync) session.sync() }
  return { session, sent, state, other, inputs, ended, advance, interrupt: () => interruption(true) }
}

test('recording starts immediately and includes peers automatically after displaying the notice', async () => {
  assert.equal(setup({ organizer: false }).session.begin(), false)
  assert.equal(setup({ organizer: false, openRoom: true }).session.begin(), true)
  const { session, sent, inputs, ended } = setup()
  assert.ok(session.begin())
  await Promise.resolve()
  const id = sent[0].id
  assert.equal(sent[0].type, 'live')
  assert.equal(session.status().phase, 'live')
  session.receive({ id, type: 'shown' }, 'unknown')
  session.receive({ id: newToken(), type: 'shown' }, 'peer')
  assert.deepEqual(inputs.at(-1), ['me'])
  session.receive({ id, type: 'shown' }, 'peer')
  assert.deepEqual(inputs.at(-1), ['me', 'other'])
  session.receive({ id, type: 'stop' }, 'peer')
  assert.deepEqual(ended, ['stopped'])
  assert.equal(inputs.at(-1), 'closed')
  session.begin()
  await Promise.resolve()
  session.receive({ id, type: 'shown' }, 'peer')
  assert.deepEqual(inputs.at(-1), ['me'])
  session.close()
  assert.equal(session.begin(), false)
})

test('a late join or transport change never pauses the rest of the meeting', async () => {
  const { session, state, other, inputs, sent } = setup({ solo: true })
  session.begin()
  await Promise.resolve()
  state.participants.push(other)
  session.sync()
  assert.deepEqual(inputs.at(-1), ['me'])
  const { id } = sent.at(-1)
  session.receive({ id, type: 'shown' }, 'peer')
  assert.deepEqual(inputs.at(-1), ['me', 'other'])
  other.peerId = 'new'
  session.sync()
  session.receive({ id, type: 'shown' }, 'new')
  assert.deepEqual(inputs.at(-1), ['me'])
  session.receive({ id: sent.at(-1).id, type: 'shown' }, 'new')
  assert.deepEqual(inputs.at(-1), ['me', 'other'])
  assert.ok(inputs.every(people => people.includes('me')))
  state.sessionId = 'next'
  session.sync()
  assert.equal(session.status(), null)
})

test('each recording notice reply snapshots the full group once and gates the correct microphone', async () => {
  const state = {
    isOrganizer: true, phase: 'active', sessionId: 'room',
    participants: Array.from({ length: 8 }, (_, i) => ({
      isSelf: !i, connected: true, peerId: 'peer' + i, userId: 'user' + i,
    })),
  }
  const notices = []
  let scans = 0, included = 0
  const session = createRecordingSession({
    now: () => 0, getState() { scans++; return structuredClone(state) },
    getMedia() {}, changed() {}, finished() {}, send(peer, packet) { notices.push([peer, packet.id]) },
    create: () => ({
      ready: Promise.resolve(), finish() {}, elapsed() { return 0 },
      update(people, _, leases) {
        included = people.length
        assert.deepEqual([...leases.keys()], people.slice(1).map(person => person.peerId))
      },
    }),
  })
  session.begin()
  await Promise.resolve()
  assert.equal(included, 1)
  assert.equal(notices.length, 7)
  scans = 0
  for (const [peer, id] of notices) session.receive({ id, type: 'shown' }, peer)
  assert.equal(scans, 7)
  assert.equal(included, 8)
  session.stop()
})

test('recording announcement is authenticated, nonblocking and cannot revive a stopped take', () => {
  const { session, other, sent } = setup({ organizer: false })
  const id = newToken()
  const announce = () => session.receive({ type: 'live', id, name: 'Spoof' }, 'peer')
  announce()
  assert.equal(session.status(), null)
  other.isOrganizer = true
  announce()
  assert.equal(session.status().name, 'Other')
  assert.equal(session.status().phase, 'live')
  assert.equal(sent.at(-1).type, 'shown')
  session.stop()
  announce()
  assert.equal(session.status(), null)
  assert.equal(sent.at(-1).type, 'stop')
})

test('an outdated client or expired notice affects only that microphone', async () => {
  const { session, sent, advance, inputs } = setup()
  session.begin()
  await Promise.resolve()
  advance(6000)
  assert.equal(session.status().excluded, true)
  const id = sent.at(-1).id
  session.receive({ id, type: 'shown' }, 'peer')
  assert.equal(session.status().excluded, false)
  advance(17000)
  assert.deepEqual(inputs.at(-1), ['me'])
  assert.equal(session.status().phase, 'live')
})

test('ZIP entries are stored with safe, distinct names and the timing file uses no private IDs', async () => {
  const blob = new Blob(['123456789'], { type: 'audio/mp4' })
  const rows = ['', 'A/../B', 'A/../B', '🐦', '山田', 'c'.repeat(300)].map((label, i) =>
    ({ label, blob, offsetMs: i * 12, userId: 'private-user-id' }))
  const files = recordingFiles(rows, 2000, [{ startMs: 45, endMs: 90 }])
  assert.equal(files.count, 5)
  assert.equal(files.mix.name, 'mix.m4a')
  const bytes = Buffer.from(await (await files.archive()).arrayBuffer())
  assert.equal(bytes.readUInt16LE(8), 0)
  assert.equal(bytes.readUInt32LE(14), 0xcbf43926)
  for (const name of ['01-AB.m4a', '02-AB.m4a', '03-mic.m4a', '04-山田.m4a', 'timing.json']) assert.ok(bytes.includes(name))
  assert.ok(!bytes.includes('private-user-id'))
  assert.ok(!bytes.includes('../'))
  assert.ok(bytes.includes('"offsetMs": 48'))
  assert.equal(bytes.readUInt16LE(bytes.length - 12), 7)
  await assert.rejects(storedZip([{ name: '../x', blob }]))
  assert.equal(recordingFiles([], 0, []), null)
})

test('a missed recorder heartbeat cannot send a stop command on behalf of a guest', () => {
  const { other, session, sent, advance } = setup({ organizer: false })
  other.isOrganizer = true
  const id = newToken()
  const announce = () => session.receive({ type: 'live', id }, 'peer')
  announce()
  advance(21000)
  assert.equal(session.status(), null)
  assert.deepEqual(sent.map(item => item.type), ['shown'])
  announce()
  assert.equal(session.status().id, id)
  other.connected = false
  session.sync()
  assert.equal(session.status(), null)
  assert.deepEqual(sent.map(item => item.type), ['shown', 'shown'])
  other.connected = true
  announce()
  session.close()
  assert.ok(sent.every(item => item.type === 'shown'))
})

test('a replacement notice from the same admitted recorder survives a lost end message', () => {
  const { other, session, sent } = setup({ organizer: false })
  other.isOrganizer = true
  const first = newToken(), next = newToken()
  session.receive({ type: 'live', id: first }, 'peer')
  other.peerId = 'reconnected'
  session.receive({ type: 'live', id: next }, 'reconnected')
  assert.equal(session.status().id, next)
  assert.equal(sent.at(-1).type, 'shown')
  session.receive({ type: 'end', id: first }, 'peer')
  assert.equal(session.status().id, next)
  session.stop()
  assert.deepEqual(sent.at(-1), { type: 'stop', id: next, peer: 'reconnected' })
})

test('a paused recorder keeps notifying but requires a new acknowledgment before remote capture resumes', async () => {
  const { session, sent, inputs, interrupt, advance } = setup()
  session.begin()
  await Promise.resolve()
  const before = sent.at(-1).id
  session.receive({ type: 'shown', id: before }, 'peer')
  assert.deepEqual(inputs.at(-1), ['me', 'other'])
  const initial = inputs.length
  interrupt()
  advance(6000)
  session.receive({ type: 'shown', id: before }, 'peer')
  assert.equal(session.status().interrupted, true)
  assert.deepEqual(sent.at(-1), { peer: 'peer', type: 'live', id: before })
  assert.equal(inputs.length, initial)
  session.resume()
  assert.equal(session.status().interrupted, false)
  const current = sent.at(-1).id
  assert.notEqual(current, before)
  session.receive({ type: 'shown', id: before }, 'peer')
  assert.deepEqual(inputs.at(-1), ['me'])
  session.receive({ type: 'shown', id: current }, 'peer')
  assert.deepEqual(inputs.at(-1), ['me', 'other'])
  session.receive({ type: 'stop', id: before }, 'peer')
  assert.equal(session.status(), null)
})

test('stopping during interruption cannot be undone by a deferred resume', async () => {
  const { session, sent, inputs, ended, interrupt } = setup()
  session.begin()
  await Promise.resolve()
  interrupt()
  session.receive({ type: 'stop', id: sent.at(-1).id }, 'peer')
  session.resume()
  assert.deepEqual(ended, ['stopped'])
  assert.equal(inputs.at(-1), 'closed')
  assert.equal(session.status(), null)
})

test('delayed or duplicate receipts cannot extend capture after timer throttling', async () => {
  const { session, sent, advance, inputs } = setup()
  session.begin()
  await Promise.resolve()
  const id = sent.at(-1).id
  session.receive({ type: 'shown', id }, 'peer')
  const count = inputs.length
  session.receive({ type: 'shown', id }, 'peer')
  assert.equal(inputs.length, count)
  advance(4000)
  advance(13000, false)
  session.receive({ type: 'shown', id }, 'peer')
  assert.deepEqual(inputs.at(-1), ['me'])
  assert.ok(session.status().excluded)
  const fresh = sent.at(-1).id
  assert.notEqual(fresh, id)
  session.receive({ type: 'shown', id }, 'peer')
  assert.deepEqual(inputs.at(-1), ['me'])
  session.receive({ type: 'shown', id: fresh }, 'peer')
  assert.deepEqual(inputs.at(-1), ['me', 'other'])
  assert.equal(session.status().excluded, false)
})

test('a conflicting recording in an open room is still declined while paused', async () => {
  const { session, sent, interrupt } = setup({ openRoom: true })
  session.begin()
  await Promise.resolve()
  interrupt()
  const id = newToken()
  session.receive({ id, type: 'live' }, 'peer')
  assert.deepEqual(sent.at(-1), { peer: 'peer', type: 'stop', id })
  assert.equal(session.status().interrupted, true)
})
