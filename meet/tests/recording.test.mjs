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
  let now = 0
  const session = createRecordingSession({
    getState: () => state, getMedia: () => ({}), openRoom, changed() {},
    send(peer, packet) { sent.push({ peer, ...packet }) },
    now: () => now, finished(result, reason) { ended.push(reason) },
    create: () => ({
      ready: Promise.resolve(), update: people => inputs.push(people.map(person => person.userId)),
      silence: () => inputs.push([]), elapsed: () => now, finish() { inputs.push('closed') },
    })
  })
  function advance(ms) { now += ms; session.sync() }
  return { session, sent, state, other, inputs, ended, advance }
}

test('recording is local to the authorized organizer or an open room, with fresh consent per take', async () => {
  assert.equal(setup({ organizer: false }).session.begin(), false)
  assert.equal(setup({ organizer: false, openRoom: true }).session.begin(), true)
  const { session, sent, inputs, ended } = setup()
  assert.ok(session.begin())
  await Promise.resolve()
  const id = sent[0].id
  assert.equal(sent[0].type, 'ask')
  session.receive({ id, type: 'yes' }, 'unknown')
  session.receive({ id: newToken(), type: 'yes' }, 'peer')
  assert.ok(inputs.every(input => !input.length))
  session.receive({ id, type: 'yes' }, 'peer')
  assert.deepEqual(inputs.at(-1), ['me', 'other'])
  session.receive({ id, type: 'stop' }, 'peer')
  assert.deepEqual(ended, ['declined'])
  assert.equal(inputs.at(-1), 'closed')
  assert.equal(session.status(), null)
  session.begin()
  await Promise.resolve()
  session.receive({ id, type: 'yes' }, 'peer')
  assert.equal(session.status().phase, 'waiting')
  session.close()
  assert.equal(session.begin(), false)
})

test('a late arrival suspends capture and a changed transport cannot reuse an earlier consent', async () => {
  const { session, state, other, inputs, sent } = setup({ solo: true })
  session.begin()
  await Promise.resolve()
  assert.deepEqual(inputs.at(-1), ['me'])
  state.participants.push(other)
  session.sync()
  assert.deepEqual(inputs.at(-1), [])
  const { id } = sent.at(-1)
  session.receive({ id, type: 'yes' }, 'peer')
  assert.deepEqual(inputs.at(-1), ['me', 'other'])
  other.peerId = 'new'
  session.sync()
  session.receive({ id, type: 'yes' }, 'peer')
  assert.deepEqual(inputs.at(-1), [])
  session.receive({ id, type: 'yes' }, 'new')
  assert.deepEqual(inputs.at(-1), ['me', 'other'])
  state.sessionId = 'next'
  session.sync()
  assert.equal(session.status(), null)
})

test('ignore unapproved requests, late approvals and stale retries after revocation', () => {
  const { session, other, sent } = setup({ organizer: false })
  const id = newToken()
  const ask = () => session.receive({ type: 'ask', id, name: 'Spoof' }, 'peer')
  ask()
  assert.equal(session.status(), null)
  other.isOrganizer = true
  ask()
  assert.equal(session.status().name, 'Other')
  session.receive({ type: 'live', id }, 'peer')
  assert.equal(session.status().phase, 'ask')
  assert.deepEqual(sent, [])
  session.allow()
  assert.equal(sent.at(-1).type, 'yes')
  session.receive({ type: 'live', id }, 'peer')
  assert.equal(session.status().phase, 'live')
  session.stop()
  ask()
  assert.equal(session.status(), null)
  assert.equal(sent.at(-1).type, 'stop')
})

test('silence while waiting, fail closed on an old client or loss of acknowledgements', async () => {
  for (const agrees of [false, true]) {
    const { session, sent, advance, ended } = setup()
    session.begin()
    await Promise.resolve()
    if (agrees) session.receive({ id: sent.at(-1).id, type: 'yes' }, 'peer')
    advance(agrees ? 17000 : 61000)
    assert.equal(session.status(), null)
    assert.deepEqual(ended, ['timeout'])
  }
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
