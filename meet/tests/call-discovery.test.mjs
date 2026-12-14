import assert from 'node:assert/strict'
import { test } from 'node:test'
import { CallDiscovery } from '../call-discovery.js'
import { newToken } from '../invite.js'

const person = userId => ({ userId, directSetup: true })

test('signaling replies target only the current lobby connection for the matching call inbox', () => {
  const controller = new AbortController()
  const sent = []
  const received = []
  const route = new CallDiscovery(controller.signal, (peer, packet) => sent.push([peer, packet]))
  const alice = person('alice')
  const bob = person('bob')
  const root = newToken(32)
  const selfTopic = newToken(32)
  const from = newToken(32)
  const packet = { topic: root, from, payload: '{"peerId":"alice"}' }
  const unsubscribe = route.subscribe(root, (topic, payload) => received.push([topic, payload]))
  route.sync([alice, bob], new Set(['alice', 'bob']))
  route.receive(person('alice'), packet)
  route.receive(alice, { ...packet, topic: newToken(32) })
  route.receive(alice, { ...packet, from: 'bad' })
  route.receive(alice, { ...packet, payload: {} })
  route.receive(alice, { ...packet, payload: 'a'.repeat(129 * 1024) })
  assert.equal(received.length, 0)
  route.receive(alice, packet)
  route.receive(bob, packet)
  route.receive(alice, { ...packet, from: newToken(32) })
  assert.deepEqual(received, [[root, packet.payload]])
  const reply = () => route.publish(from, 'ciphertext', { selfTopic, kind: 'signal' })
  reply()
  assert.deepEqual(sent, [[alice, { topic: from, from: selfTopic, payload: 'ciphertext' }]])
  route.sync([person('alice'), bob], new Set(['alice', 'bob']))
  reply()
  assert.equal(sent.length, 1)
  unsubscribe()
  route.receive(bob, packet)
  assert.equal(received.length, 1)
  controller.abort()
  route.publish(root, {}, { selfTopic, kind: 'announce' })
  assert.equal(sent.length, 1)
})

test('successful direct signaling cancels fallback and teardown releases idle relay slots', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const controller = new AbortController()
  const route = new CallDiscovery(controller.signal, () => {})
  const peers = [person('alice')]
  route.sync(peers, new Set())
  t.mock.timers.tick(900)
  route.sync(peers, new Set(['alice']))
  t.mock.timers.tick(5000)
  controller.abort()
  assert.equal(await route.fallback, false)
})

test('slow direct signaling starts fallback once and unrelated updates do not reset its timer', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const controller = new AbortController()
  const route = new CallDiscovery(controller.signal, () => {})
  const peers = [person('alice')]
  route.sync(peers, new Set())
  t.mock.timers.tick(900)
  route.sync(peers, new Set())
  t.mock.timers.tick(300)
  controller.abort()
  assert.equal(await route.fallback, true)
})

test('a previous client uses public discovery immediately and receives no direct setup packets', async () => {
  const controller = new AbortController()
  const route = new CallDiscovery(controller.signal, () => assert.fail('Unexpected direct signal'))
  route.sync([{ userId: 'guest' }], new Set())
  route.publish(newToken(32), { peerId: 'a' }, { selfTopic: newToken(32), kind: 'announce' })
  controller.abort()
  assert.equal(await route.fallback, true)
})
