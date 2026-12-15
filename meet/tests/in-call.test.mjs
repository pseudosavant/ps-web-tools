import assert from 'node:assert/strict'
import { test } from 'node:test'
import { bindReactions } from '../in-call.js'

test('only a verified participant in the current call can send a known reaction', async () => {
  const sent = []
  const displayed = []
  let receive, message
  const room = {
    makeAction() {
      return {
        onReceive(callback) { receive = callback; return () => { receive = null } },
        onMessage(callback) { message = callback; return () => { message = null } },
        async send(body, options) { sent.push({ body, options }) },
      }
    },
  }
  const activeCall = { room, canShare: id => id === 'peer', userIdFor: id => id === 'peer' && 'alice', targets: () => ['peer'] }
  const state = { participants: [{ userId: 'alice', name: 'Alice', connected: true }] }
  const run = { session: { sessionId: 'current', activeCall, state }, callRoom: room, callUnsubscribers: [] }
  bindReactions(run, room, () => run, (...args) => displayed.push(args))
  const packet = { sessionId: 'current', reaction: 'like' }
  const source = { peerId: 'peer', byteLength: 80 }
  assert.equal(receive({ ...source, byteLength: 129 }), false)
  assert.equal(receive({ ...source, peerId: 'waiting' }), false)
  assert.equal(receive(source), true)
  message({ ...packet, sessionId: 'previous' }, source)
  message(packet, { peerId: 'waiting' })
  message({ ...packet, reaction: 'constructor' }, source)
  assert.deepEqual(displayed, [])
  message({ ...packet, name: 'Bob' }, source)
  message(packet, source)
  assert.deepEqual(displayed, [['peer', 'Alice', 'like']])
  run.sendReaction('like')
  run.sendReaction('unknown')
  activeCall.room = {}
  run.sendReaction('like')
  assert.equal(receive(source), false)
  assert.deepEqual(sent, [{ body: packet, options: { target: ['peer'] } }])
  for (const off of run.callUnsubscribers) off()
  assert.equal(run.sendReaction, null)
  assert.equal(message, null)
  assert.equal(receive, null)
})
