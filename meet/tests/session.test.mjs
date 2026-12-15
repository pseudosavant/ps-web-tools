import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as sleep } from 'node:timers/promises'
import { createInvite, fromToken, guestInviteUrl, inviteLinks, newToken, readInvite, toToken } from '../invite.js'
import { createSession } from '../session.js'

const page = 'https://example.test/ps-web-tools/meet/'

class InMemoryNetwork {
  clients = new Map()
  history = []
  drop = () => false
  delay = () => null

  room(userId, blocked = []) {
    const peerId = newToken()
    const linked = new Set()
    const handlers = new Map()
    const pending = new Map()
    const joins = new Set()
    const leaves = new Set()
    const context = { userId, peerId }
    const network = this
    const listen = (set, handler) => {
      set.add(handler)
      return () => set.delete(handler)
    }
    const record = {
      context, linked, joins, leaves, connection: {},
      receive(action, message, source) {
        if (handlers.has(action)) handlers.get(action)(message, source)
        else pending.set(action, [...(pending.get(action) ?? []), [message, source]])
      },
    }
    const existing = [...network.clients]
    network.clients.set(peerId, record)
    for (const [id, client] of existing) {
      if (blocked.includes(client.context.userId)) continue
      linked.add(id)
      client.linked.add(peerId)
      for (const notify of client.joins) notify(context)
    }
    return {
      getSelf: async () => context,
      getPeers: () => Object.fromEntries([...linked].map(id => {
        const client = network.clients.get(id)
        return [id, { ...client.context, connection: client.connection }]
      })),
      makeAction: action => ({
        async send(message, { target }) {
          const destination = network.clients.get(target)
          if (!destination || !linked.has(target)) throw new Error('Disconnected')
          const packet = { source: userId, target: destination.context.userId, message: structuredClone(message) }
          network.history.push(packet)
          const wait = network.delay(packet)
          if (wait) await wait
          if (!network.drop(packet)) queueMicrotask(() => {
            if (linked.has(target)) destination.receive(action, structuredClone(message), context)
          })
        },
        onMessage(handler) {
          handlers.set(action, handler)
          for (const args of pending.get(action) ?? []) queueMicrotask(() => handler(...args))
          pending.delete(action)
          return () => handlers.delete(action)
        },
      }),
      onPeerJoin: (handler, { replay } = {}) => {
        if (replay) for (const id of linked) handler(network.clients.get(id).context)
        return listen(joins, handler)
      },
      onPeerLeave: handler => listen(leaves, handler),
      async leave() {
        network.clients.delete(peerId)
        for (const id of linked) {
          const client = network.clients.get(id)
          client?.linked.delete(peerId)
          for (const notify of client?.leaves ?? []) notify(context)
        }
        linked.clear()
      },
    }
  }
}

async function until(check, reason) {
  for (let i = 0; i < 150; i++) {
    const result = check()
    if (result) return result
    await sleep(10)
  }
  assert.fail(reason)
}

async function join(t, network, link, user, { blocked = [], storage = null, startupDelay = 10, onChange, calls } = {}) {
  const room = network.room(user, blocked)
  const notices = []
  const controller = await createSession(room, readInvite(link), {
    name: user, startupDelay, storage, onChange, onNotice: notice => notices.push(notice),
    joinCall: calls && ((credential, options) => calls.join(user, credential, options)),
  })
  t.after(() => controller.leave())
  return { controller, room, notices, peerId: controller.state.selfPeerId }
}

function bothReady(a, b) {
  return a.controller.canShare(b.peerId) && b.controller.canShare(a.peerId)
}

class InMemoryCalls {
  calls = new Map()
  credentials = new Map()
  discovery = new Map()

  join(user, credential, { discovery }) {
    const scope = `${credential.id}:${credential.secret}`
    if (!this.calls.has(scope)) this.calls.set(scope, new InMemoryNetwork())
    this.credentials.set(user, credential)
    this.discovery.set(user, discovery)
    return this.calls.get(scope).room(user)
  }
}

test('full invite is reusable and reveals organizer authority only in the private fragment', async () => {
  const first = await createInvite({ title: 'Sunday 🎧', admission: 'participants' }, page)
  const guest = readInvite(first.guestUrl)
  const owner = readInvite(first.organizerUrl)
  assert.equal(new URL(first.guestUrl).search, '')
  assert.equal(new URL(first.organizerUrl).pathname, '/ps-web-tools/meet/')
  assert.equal(guest.isOrganizer, false)
  assert.equal(guest.organizerPrivateKey, null)
  assert.equal(guest.title, 'Sunday 🎧')
  assert.equal(guest.roomId, owner.roomId)
  assert.equal(guest.secret, owner.secret)
  assert.equal(owner.isOrganizer, true)
  assert.equal(owner.admission, 'participants')
  assert.equal(guestInviteUrl(owner, first.organizerUrl), first.guestUrl)
  const second = await createInvite({}, page)
  assert.notEqual(readInvite(second.guestUrl).roomId, guest.roomId)
  assert.notEqual(readInvite(second.guestUrl).secret, guest.secret)
  assert.equal(readInvite(page), null)
  assert.throws(() => readInvite(`${page}#meeting=bad`), /invalid/i)

  const otherOwner = readInvite(second.organizerUrl)
  const json = JSON.parse(new TextDecoder().decode(fromToken(new URL(first.organizerUrl).hash.split('=')[1])))
  json[7] = otherOwner.organizerPrivateKey
  const mixed = readInvite(`${page}#meeting=${toToken(new TextEncoder().encode(JSON.stringify(json)))}`)
  const fakeRoom = { getSelf: async () => ({ userId: 'mixed', peerId: 'mixed' }) }
  await assert.rejects(createSession(fakeRoom, mixed, { storage: null }))
})

test('a title cut at a space still produces usable links without inherited query parameters', async () => {
  const title = 'A'.repeat(63)
  const source = `${page}?source=old#previous`
  const invite = await createInvite({ title: `${title} more` }, source)
  assert.equal(new URL(invite.guestUrl).search, '')
  assert.equal(readInvite(invite.guestUrl).title, title)
  assert.equal(readInvite(invite.organizerUrl).title, title)
  assert.equal(guestInviteUrl(readInvite(invite.organizerUrl), source), invite.guestUrl)
  const wrapped = source.replace('https://', 'https://user:password@')
  assert.deepEqual(inviteLinks(readInvite(invite.organizerUrl), wrapped), invite)
  assert.deepEqual(inviteLinks(readInvite(invite.guestUrl), wrapped), { guestUrl: invite.guestUrl, organizerUrl: null })

  const payload = JSON.parse(new TextDecoder().decode(fromToken(new URL(invite.guestUrl).hash.split('=')[1])))
  payload[3] = `${title} `
  const legacy = `${page}#meeting=${toToken(new TextEncoder().encode(JSON.stringify(payload)))}`
  assert.equal(readInvite(legacy).title, title)
})

test('unsafe direction overrides and line separators are stripped from shared labels while natural RTL remains', async t => {
  const link = await createInvite({ title: 'مرحبا\u202e 👨‍👧\u2028' }, page)
  assert.equal(readInvite(link.guestUrl).title, 'مرحبا 👨‍👧')
  const network = new InMemoryNetwork()
  const owner = await join(t, network, link.organizerUrl, 'Owner')
  const room = network.room('Guest')
  const guest = await createSession(room, readInvite(link.guestUrl), { name: 'שלום\u202d\u2029 👩‍💻', storage: null })
  t.after(() => guest.leave())
  await until(() => owner.controller.targets().length === 1, 'The guest was not admitted')
  assert.equal(owner.controller.state.participants.find(row => !row.isSelf).name, 'שלום 👩‍💻')
})

test('malformed invites fail with the same safe error without reflecting the supplied URL', async () => {
  const { guestUrl } = await createInvite({}, page)
  const payload = JSON.parse(new TextDecoder().decode(fromToken(new URL(guestUrl).hash.split('=')[1])))
  const invalid = [
    'private-fragment', page + '#meeting=' + 'A'.repeat(1401), page + '#meeting=_w',
    ...[[...payload, null], [42, ...payload.slice(1)], payload.slice(0, -1),
      payload.with(1, 'wrong'), payload.with(2, ''), payload.with(3, 'Name\u202e'), payload.with(3, 'x'.repeat(65)),
      payload.with(4, 'open'), payload.with(5, 'unknown'), payload.with(6, null)]
      .map(fields => page + '#meeting=' + toToken(new TextEncoder().encode(JSON.stringify(fields))))
  ]
  for (const link of invalid) assert.throws(() => readInvite(link), { message: 'This meeting link is invalid or uses a version this app does not recognize.' })
})

test('manual waiting room blocks content until a verified organizer admits the guest', async t => {
  const network = new InMemoryNetwork()
  const link = await createInvite({ admission: 'organizer' }, page)
  const alice = await join(t, network, link.guestUrl, 'Alice')
  const bob = await join(t, network, link.guestUrl, 'Bob')
  assert.equal(alice.controller.state.waitingReason, 'organizer')
  assert.equal(alice.controller.canShare(bob.peerId), false)

  const owner = await join(t, network, link.organizerUrl, 'Owner')
  await until(() => owner.controller.state.waiting.length === 2 && alice.controller.state.waitingReason === 'approval', 'Guests did not enter the verified waiting room')
  assert.equal(owner.controller.targets().length, 0)
  assert.equal(await alice.controller.admit(bob.peerId), false)
  assert.equal(await owner.controller.admit(alice.peerId), true)
  await until(() => bothReady(owner, alice), 'Admission was not confirmed on both endpoints')
  assert.equal(alice.controller.state.isOrganizer, false)
  assert.equal(alice.controller.canShare(bob.peerId), false)
  assert.equal(await owner.controller.decline(bob.peerId), true)
  await until(() => bob.controller.state.phase === 'declined', 'Decline did not close the prejoin request')
})

test('renaming preserves identity and mute state and never shares an admitted name with waiting guests', async t => {
  const lobby = new InMemoryNetwork()
  const link = await createInvite({ admission: 'organizer' }, page)
  const host = await join(t, lobby, link.organizerUrl, 'Host')
  const guest = await join(t, lobby, link.guestUrl, 'Guest')
  const waiting = await join(t, lobby, link.guestUrl, 'Waiting')
  await until(() => host.controller.state.waiting.length === 2, 'Missing waiting guests')
  assert.equal(await waiting.controller.rename('Invalid'), false)
  await host.controller.admit(guest.peerId)
  await until(() => bothReady(host, guest), 'Missing guest')
  const before = host.controller.state.sessionId
  await host.controller.mute(guest.peerId)
  await until(() => guest.controller.state.selfMuted, 'Did not receive mute')
  const originalNotices = host.notices.length
  assert.equal(await guest.controller.rename('\u200f '), false)
  assert.equal(await guest.controller.rename({ name: 'Guest X' }), false)
  assert.equal(await guest.controller.rename('  G\u0000race 🚀  '), 'Grace 🚀')
  assert.equal(await host.controller.rename('Ada'), 'Ada')
  const other = viewer => viewer.controller.state.participants.find(person => !person.isSelf)
  await until(() => other(host)?.name === 'Grace 🚀' && other(guest)?.name === 'Ada', 'Name did not propagate')
  assert.ok(other(host).muted && guest.controller.state.selfMuted)
  assert.equal(other(host).peerId, guest.peerId)
  assert.equal(host.controller.state.sessionId, before)
  assert.equal(host.notices.length, originalNotices)
  assert.equal(lobby.history.some(({ target, message }) => target === 'Waiting' && ['Ada', 'Grace 🚀'].includes(message.name)), false)
})

test('only admitted peers get the active credential and full roster', async t => {
  const lobby = new InMemoryNetwork()
  const calls = new InMemoryCalls()
  const link = await createInvite({ admission: 'organizer' }, page)
  const owner = await join(t, lobby, link.organizerUrl, 'Organizer', { calls })
  const guest = await join(t, lobby, link.guestUrl, 'AdmittedGuest', { calls })
  const waiting = await join(t, lobby, link.guestUrl, 'WaitingGuest', { calls })
  await until(() => owner.controller.state.waiting.length === 2, 'The organizer did not receive both authenticated requests')
  assert.equal(calls.credentials.has('WaitingGuest'), false)
  assert.equal(calls.credentials.has('AdmittedGuest'), false)

  await owner.controller.admit(guest.peerId)
  await until(() => owner.controller.activeCall.targets().length === 1 &&
    guest.controller.activeCall.targets().length === 1, 'Approved browsers did not connect in the active room')
  assert.notEqual(owner.controller.activeCall.room, owner.room)
  assert.notEqual(guest.controller.activeCall.selfPeerId, guest.peerId)
  assert.deepEqual(calls.credentials.get('AdmittedGuest'), calls.credentials.get('Organizer'))
  assert.equal(waiting.controller.activeCall.room, null)
  const waitingMessages = lobby.history.filter(packet => packet.target === 'WaitingGuest')
  assert.ok(waitingMessages.some(packet => packet.message.type === 'lobby'))
  for (const { message } of waitingMessages) {
    assert.equal(message.secret, undefined)
    assert.equal(message.policy, undefined)
    assert.equal(message.roster, undefined)
    assert.equal(message.name, undefined)
  }

  let release
  const delayed = new Promise(resolve => { release = resolve })
  t.after(release)
  lobby.delay = ({ message }) => message.type === 'revoked' ? delayed : null
  const activeGuest = guest.controller.activeCall.selfPeerId
  const oldRoom = owner.controller.activeCall.room
  const oldCredential = calls.credentials.get('Organizer')
  await owner.controller.remove(guest.peerId)
  assert.notEqual(owner.controller.activeCall.room, oldRoom)
  assert.equal(calls.credentials.get('Organizer').id, oldCredential.id)
  assert.notEqual(calls.credentials.get('Organizer').secret, oldCredential.secret)
  assert.equal(guest.controller.state.phase, 'active', 'Revocation is still in transit')
  assert.equal(guest.controller.activeCall.targets().length, 0)
  assert.equal(owner.controller.activeCall.canShare(activeGuest), false)
  release()
  await until(() => guest.controller.state.phase === 'removed', 'Removed guest did not leave the separate call room')
})

test('removal rotates the room across a partial mesh, preserving retained guests and blocking the old credential', async t => {
  const lobby = new InMemoryNetwork()
  const calls = new InMemoryCalls()
  const link = await createInvite({}, page)
  const owner = await join(t, lobby, link.organizerUrl, 'Owner', { calls })
  const alice = await join(t, lobby, link.guestUrl, 'Alice', { calls })
  const bob = await join(t, lobby, link.guestUrl, 'Bob', { calls })
  const carol = await join(t, lobby, link.guestUrl, 'Carol', { calls })
  const all = [owner, alice, bob, carol]
  await until(() => all.every(person => person.controller.activeCall.targets().length === 3), 'Initial room did not converge')
  const initial = calls.credentials.get('Owner')
  await owner.controller.setLocked(true)
  await until(() => all.every(person => person.controller.state.locked), 'Room did not lock')
  assert.deepEqual(calls.credentials.get('Owner'), initial, 'A lock alone should not replace live transports')
  // The organizer cannot contact Carol directly. Alice can forward the verified rotation.
  lobby.drop = packet => (packet.target === 'Carol' && packet.source === 'Owner') || packet.message.type === 'revoked'
  const start = lobby.history.length
  assert.equal(await owner.controller.remove(bob.peerId), true)
  const retained = [owner, alice, carol]
  await until(() => retained.every(person => person.controller.activeCall.targets().length === 2) &&
    bob.controller.activeCall.targets().length === 0, 'The remaining peers did not converge on the fresh credential')
  const rotated = calls.credentials.get('Owner')
  assert.equal(rotated.id, initial.id)
  assert.notEqual(rotated.secret, initial.secret)
  assert.deepEqual(calls.credentials.get('Alice'), rotated)
  assert.deepEqual(calls.credentials.get('Carol'), rotated)
  assert.deepEqual(calls.credentials.get('Bob'), initial)
  assert.equal(lobby.history.slice(start).filter(packet => packet.target === 'Bob').some(packet =>
    JSON.stringify(packet.message).includes(rotated.secret)), false)
  assert.ok(retained.every(person => !person.controller.canShare(bob.peerId)))
  assert.ok(retained.every(person => !person.controller.activeCall.peerIdFor('Bob')))
  await carol.controller.disconnect()
  lobby.drop = () => false
  const resumed = await join(t, lobby, link.guestUrl, 'Carol', { calls })
  await until(() => resumed.controller.activeCall.targets().length === 2, 'Retained identity could not reconnect to the rotated call')
  assert.deepEqual(calls.credentials.get('Carol'), rotated)
})

test('a missed rotation grant stops the old call and triggers a fresh authenticated request', async t => {
  const lobby = new InMemoryNetwork()
  const calls = new InMemoryCalls()
  const link = await createInvite({}, page)
  const owner = await join(t, lobby, link.organizerUrl, 'Owner', { calls })
  const alice = await join(t, lobby, link.guestUrl, 'Alice', { calls })
  const bob = await join(t, lobby, link.guestUrl, 'Bob', { calls })
  await until(() => [owner, alice, bob].every(person => person.controller.activeCall.targets().length === 2), 'Initial room did not converge')
  const original = calls.credentials.get('Alice')
  const first = lobby.history.find(packet => packet.source === 'Alice' && packet.target === 'Owner' && packet.message.type === 'hello')
  let dropped = false
  lobby.drop = ({ source, target, message }) => {
    if (dropped || source !== 'Owner' || target !== 'Alice' || message.type !== 'admit') return false
    dropped = true
    return true
  }
  await owner.controller.remove(bob.peerId)
  await until(() => dropped && owner.controller.activeCall.targets().length === 1 &&
    alice.controller.activeCall.targets().length === 1, 'Using a new challenge did not repair the missed rotation')
  assert.notEqual(calls.credentials.get('Alice').secret, original.secret)
  assert.deepEqual(calls.credentials.get('Alice'), calls.credentials.get('Owner'))
  const retried = lobby.history.findLast(packet => packet.source === 'Alice' && packet.target === 'Owner' && packet.message.type === 'hello')
  assert.notEqual(retried.message.challenge, first.message.challenge)
  assert.equal(bob.controller.state.phase, 'removed')
})

test('direct call signaling is limited to live admitted lobby connections', async t => {
  const lobby = new InMemoryNetwork()
  const calls = new InMemoryCalls()
  const link = await createInvite({ admission: 'organizer' }, page)
  const owner = await join(t, lobby, link.organizerUrl, 'Owner', { calls })
  const guest = await join(t, lobby, link.guestUrl, 'Guest', { calls })
  await join(t, lobby, link.guestUrl, 'Waiting', { calls })
  await until(() => owner.controller.state.waiting.length === 2, 'No waiting requests')
  const root = newToken(32)
  const selfTopic = newToken(32)
  const hostRoute = calls.discovery.get('Owner')
  const announce = () => hostRoute.publish(root, { peerId: 'host' }, { selfTopic, kind: 'announce' })
  const signals = () => lobby.history.filter(packet => packet.message.type === 'call-signal')
  announce()
  assert.equal(signals().length, 0)
  await owner.controller.admit(guest.peerId)
  await until(() => bothReady(owner, guest), 'Missing admission')
  assert.deepEqual(signals().map(packet => packet.target), ['Guest'])
  const received = []
  calls.discovery.get('Guest').subscribe(root, (topic, payload) => received.push([topic, payload]))
  announce()
  await until(() => received.length === 1, 'Missing live announcement')
  assert.deepEqual(received[0], [root, JSON.stringify({ peerId: 'host' })])
  const packet = signals().at(-1).message
  const control = owner.room.makeAction('ps-meet-control-v2')
  await control.send({ ...packet, sessionId: newToken() }, { target: guest.peerId })
  await control.send({ ...packet, echo: newToken() }, { target: guest.peerId })
  await sleep(10)
  assert.equal(received.length, 1)
  const sent = signals().length
  const client = lobby.clients.get(guest.peerId)
  const original = client.connection
  client.connection = {}
  announce()
  assert.equal(signals().length, sent, 'An unverified transport received call signaling')
  client.connection = original
  await owner.controller.remove(guest.peerId)
  announce()
  assert.equal(signals().length, sent, 'A removed or waiting participant received call signaling')
})

test('the separate call survives an authenticated organizer handoff and a reused invite gets a new credential', async t => {
  const lobby = new InMemoryNetwork()
  const calls = new InMemoryCalls()
  const link = await createInvite({}, page)
  const owner = await join(t, lobby, link.organizerUrl, 'Organizer', { calls })
  const guest = await join(t, lobby, link.guestUrl, 'Guest', { calls })
  await until(() => guest.controller.activeCall.targets().length === 1, 'Guest did not connect to the initial call')
  const previous = calls.credentials.get('Guest')
  await owner.controller.leave()

  const replacement = await join(t, lobby, link.organizerUrl, 'Replacement', { calls })
  await until(() => replacement.controller.state.isOrganizer && replacement.controller.activeCall.targets().length === 1,
    'The portable organizer could not restore the call')
  assert.deepEqual(calls.credentials.get('Replacement'), previous)
  await replacement.controller.end()
  await until(() => guest.controller.state.phase === 'ended', 'The authenticated end notice did not reach the guest')
  assert.equal(guest.controller.activeCall.room, null)

  const fresh = await join(t, lobby, link.organizerUrl, 'Fresh', { calls })
  await until(() => fresh.controller.activeCall.room, 'A new call did not open from the original link')
  assert.notEqual(calls.credentials.get('Fresh').id, previous.id)
  assert.notEqual(calls.credentials.get('Fresh').secret, previous.secret)
})

test('automatic admission stays active after the organizer leaves', async t => {
  const network = new InMemoryNetwork()
  const link = await createInvite({}, page)
  const owner = await join(t, network, link.organizerUrl, 'Owner')
  const alice = await join(t, network, link.guestUrl, 'Alice')
  await until(() => bothReady(owner, alice), 'The first guest was not automatically admitted')
  const sessionId = owner.controller.state.sessionId
  await owner.controller.leave()
  const bob = await join(t, network, link.guestUrl, 'Bob')
  await until(() => bothReady(alice, bob), 'The remaining guest could not automatically admit an arrival')
  assert.equal(bob.controller.state.sessionId, sessionId)
  assert.equal(bob.controller.state.isOrganizer, false)
})

for (const admission of ['automatic', 'organizer']) {
  test(`a returning guest reconnects in both directions while the organizer stays (${admission})`, async t => {
    const network = new InMemoryNetwork()
    const calls = new InMemoryCalls()
    const link = await createInvite({ admission }, page)
    const owner = await join(t, network, link.organizerUrl, 'Owner', { calls })
    await until(() => owner.controller.state.isOrganizer, 'Organizer did not start')
    const guest = await join(t, network, link.guestUrl, 'Guest', { calls })
    if (admission === 'organizer') {
      await until(() => owner.controller.state.waiting.length, 'Missing request')
      await owner.controller.admit(guest.peerId)
    }
    await until(() => bothReady(owner, guest), 'Initial join failed')
    const original = calls.credentials.get('Guest')
    await guest.controller.disconnect()
    const resumed = await join(t, network, link.guestUrl, 'Guest', { calls })
    await until(() => bothReady(owner, resumed) && resumed.controller.activeCall.targets().length === 1 &&
      owner.controller.activeCall.targets().length === 1, 'The rejoining participant could not send and receive')
    assert.deepEqual(calls.credentials.get('Guest'), original)
    assert.equal(owner.controller.state.waiting.length, 0)
  })
}

test('an early guest is admitted when the organizer starts before the next Hello retry', async t => {
  const network = new InMemoryNetwork()
  const link = await createInvite({}, page)
  const organizer = await join(t, network, link.organizerUrl, 'Organizer', { startupDelay: 150 })
  const guest = await join(t, network, link.guestUrl, 'Guest')
  await until(() => network.history.some(packet => packet.source === 'Guest' && packet.message.type === 'hello'), 'The guest could not reach the organizer')
  assert.equal(organizer.controller.state.phase, 'discovering')
  network.drop = packet => packet.source === 'Guest' && packet.message.type === 'hello'
  await until(() => bothReady(organizer, guest), 'The early guest waited for another Hello instead of receiving automatic admission')
})

test('delegated approval, authenticated reconnect and scoped mute survive the organizer leaving', async t => {
  const network = new InMemoryNetwork()
  const link = await createInvite({ admission: 'participants' }, page)
  const owner = await join(t, network, link.organizerUrl, 'Owner')
  const alice = await join(t, network, link.guestUrl, 'Alice')
  await until(() => owner.controller.state.waiting.length === 1, 'Organizer did not discover a pending guest')
  await owner.controller.admit(alice.peerId)
  await until(() => bothReady(owner, alice), 'Initial guest never became an attendee')
  const sessionId = owner.controller.state.sessionId
  await owner.controller.leave()
  assert.equal(alice.controller.state.phase, 'active')
  const bob = await join(t, network, link.guestUrl, 'Bob')
  await until(() => alice.controller.state.waiting.length === 1, 'Delegated approver did not see the arrival')
  await alice.controller.admit(bob.peerId)
  await until(() => bothReady(alice, bob), 'Delegation chain did not authorize both peers')

  await alice.controller.mute(bob.peerId)
  await until(() => bob.controller.state.selfMutedBy === 'Alice', 'Muted guest did not receive the source identity')
  await alice.controller.unmuteSelf()
  await sleep(20)
  assert.equal(bob.controller.state.selfMuted, true)
  await bob.controller.unmuteSelf()
  await until(() => !alice.controller.state.participants.find(row => row.userId === 'Bob')?.muted, 'Peer did not observe authenticated self-unmute')

  // The old tab loses its transport before it can send an explicit leave.
  await bob.room.leave()
  const resumed = await join(t, network, link.guestUrl, 'Bob')
  await until(() => bothReady(alice, resumed), 'Previously admitted identity was incorrectly sent through the lobby')
  assert.equal(resumed.controller.state.sessionId, sessionId)
})

test('a signed end reaches guests with no direct route to the organizer through an admitted peer', async t => {
  const network = new InMemoryNetwork()
  const link = await createInvite({}, page)
  const owner = await join(t, network, link.organizerUrl, 'Organizer')
  const alice = await join(t, network, link.guestUrl, 'Alice')
  await until(() => bothReady(owner, alice), 'Missing direct organizer connection')
  const bob = await join(t, network, link.guestUrl, 'Bob', { blocked: ['Organizer'] })
  await until(() => bothReady(alice, bob), 'Alice did not admit Bob')
  assert.equal(owner.controller.canShare(bob.peerId), false)
  await owner.controller.end()
  await until(() => bob.controller.state.phase === 'ended', 'The signed end stopped at Alice')
  const forwarded = network.history.filter(packet => packet.message.type === 'ended')
  assert.deepEqual(forwarded.map(packet => packet.target), ['Alice', 'Bob'])
  assert.deepEqual(forwarded[1].message, forwarded[0].message)
})

test('a detached page can rejoin and delegate after reload without sending Leave', async t => {
  const network = new InMemoryNetwork()
  const link = await createInvite({ admission: 'participants' }, page)
  const stored = new Map()
  const storage = {
    getItem: key => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value),
    removeItem: key => stored.delete(key),
  }
  const organizer = await join(t, network, link.organizerUrl, 'Organizer')
  const alice = await join(t, network, link.guestUrl, 'Alice', { storage })
  const bob = await join(t, network, link.guestUrl, 'Bob')
  await until(() => organizer.controller.state.waiting.length === 2, 'Pending guests did not reach the organizer')
  await organizer.controller.admit(alice.peerId)
  await organizer.controller.admit(bob.peerId)
  await until(() => bothReady(alice, bob), 'Both guests did not join')
  const originalCall = bob.controller.state.sessionId
  await organizer.controller.leave()

  const savedKey = [...stored.values()][0]
  await alice.controller.disconnect()
  await alice.controller.closed
  assert.equal(alice.controller.state.phase, 'disconnected')
  assert.ok(savedKey)
  assert.equal([...stored.values()][0], savedKey)
  assert.equal(network.history.some(packet => packet.source === 'Alice' && packet.message.type === 'left'), false)
  assert.equal(bob.notices.some(event => event.type === 'left' && event.name === 'Alice'), false)
  assert.equal(bob.notices.some(event => event.type === 'left' && event.name === 'Organizer'), true)

  const reloaded = await join(t, network, link.guestUrl, 'Alice', { storage })
  await until(() => bothReady(reloaded, bob), 'Reloaded guest did not keep their admission')
  assert.equal(reloaded.controller.state.sessionId, originalCall)
  const newcomer = await join(t, network, link.guestUrl, 'Newcomer')
  await until(() => reloaded.controller.state.waiting.length === 1, 'The original approval permission did not survive rejoin')
  assert.equal(await reloaded.controller.admit(newcomer.peerId), true)
  await until(() => bothReady(reloaded, newcomer), 'The reloaded approver could not admit their guest')
  await reloaded.controller.leave()
  assert.equal(stored.size, 0)
})

test('one signed removal plus stricter policy blocks stale admission and private link can end from another device', async t => {
  const network = new InMemoryNetwork()
  const link = await createInvite({}, page)
  const owner = await join(t, network, link.organizerUrl, 'Owner')
  const alice = await join(t, network, link.guestUrl, 'Alice')
  const bob = await join(t, network, link.guestUrl, 'Bob')
  await until(() => bothReady(owner, alice) && bothReady(owner, bob) && bothReady(alice, bob), 'Automatic admission did not establish the room')
  const prior = owner.controller.state.sessionId
  const staleGrant = network.history.find(item => item.target === 'Bob' && item.message.type === 'admit').message
  assert.equal(await owner.controller.remove(bob.peerId), true)
  await until(() => bob.controller.state.phase === 'removed' && bothReady(owner, alice), 'Removal did not block the guest while preserving other participants')

  const returning = await join(t, network, link.guestUrl, 'Replacement')
  const oldSender = alice.room.makeAction('ps-meet-control-v2')
  await until(() => returning.controller.state.waitingReason === 'approval', 'Removal did not switch the room to organizer approval')
  const echo = network.history.find(item => item.source === 'Replacement' && item.target === 'Alice' && item.message.type === 'hello').message.challenge
  await oldSender.send({ ...staleGrant, echo }, { target: returning.peerId })
  await sleep(20)
  assert.equal(returning.controller.state.phase, 'waiting')
  await owner.controller.leave()

  const nextOwner = await join(t, network, link.organizerUrl, 'OtherDevice')
  await until(() => nextOwner.controller.state.isOrganizer && bothReady(nextOwner, alice), 'Portable organizer key did not restore control')
  assert.equal(nextOwner.controller.state.sessionId, prior)
  assert.equal(await nextOwner.controller.setLocked(true), true)
  await until(() => returning.controller.state.waitingReason === 'locked', 'Signed lock did not reach the waiting browser')
  await nextOwner.controller.end()
  await until(() => alice.controller.state.phase === 'ended' && returning.controller.state.phase === 'ended', 'Signed end did not reach the current session')

  const fresh = await join(t, network, link.organizerUrl, 'Fresh')
  await until(() => fresh.controller.state.isOrganizer, 'Reusable link should start another call')
  assert.notEqual(fresh.controller.state.sessionId, prior)
  assert.equal(fresh.controller.state.admission, 'automatic')
  assert.equal(fresh.controller.state.locked, false)
})

test('signed revisions preserve only carried identities on their verified transport', async t => {
  const network = new InMemoryNetwork()
  const link = await createInvite({}, page)
  const owner = await join(t, network, link.organizerUrl, 'Owner')
  const alice = await join(t, network, link.guestUrl, 'Alice')
  const bob = await join(t, network, link.guestUrl, 'Bob')
  const departed = await join(t, network, link.guestUrl, 'Departed')
  await until(() => bothReady(owner, alice) && bothReady(owner, bob) && bothReady(owner, departed), 'Initial peers did not share')
  await departed.controller.leave()

  // A settings revision preserves established permission before the fresh announcements arrive.
  network.drop = packet => packet.source !== 'Owner' && packet.target === 'Owner' && packet.message.type === 'present'
  await owner.controller.setLocked(true)
  assert.equal(owner.controller.canShare(alice.peerId), true)
  assert.equal(owner.controller.canShare(bob.peerId), true)
  assert.equal(owner.controller.canShare(departed.peerId), false)
  await until(() => alice.controller.state.locked, 'Existing guest did not adopt the lock')
  assert.equal(alice.controller.canShare(owner.peerId), true)

  await owner.controller.remove(bob.peerId)
  assert.equal(owner.controller.canShare(alice.peerId), true)
  assert.equal(owner.controller.canShare(bob.peerId), false)
  const newGuest = await join(t, network, link.guestUrl, 'NewGuest')
  await until(() => newGuest.controller.state.waitingReason === 'locked', 'New guest ignored the lock')
  assert.equal(owner.controller.canShare(newGuest.peerId), false)

  network.clients.get(alice.peerId).connection = {}
  assert.equal(owner.controller.canShare(alice.peerId), false, 'Permission must stop as soon as the transport changes')
  await owner.controller.setLocked(false)
  assert.equal(owner.controller.canShare(alice.peerId), false, 'A replacement transport reused permission before verification')
  assert.equal(owner.controller.canShare(newGuest.peerId), false)
})

test('a replaced connection must complete a fresh presence check before sharing resumes', async t => {
  const network = new InMemoryNetwork()
  const link = await createInvite({}, page)
  const owner = await join(t, network, link.organizerUrl, 'Owner')
  const guest = await join(t, network, link.guestUrl, 'Guest')
  await until(() => bothReady(owner, guest), 'Initial connection did not become ready')

  const ownerLink = network.clients.get(owner.peerId)
  const guestLink = network.clients.get(guest.peerId)
  ownerLink.connection = {}
  guestLink.connection = {}
  assert.deepEqual(owner.controller.targets(), [])
  assert.deepEqual(guest.controller.targets(), [])
  for (const notify of ownerLink.joins) notify(guestLink.context)
  for (const notify of guestLink.joins) notify(ownerLink.context)
  assert.deepEqual(owner.controller.targets(), [])
  await until(() => bothReady(owner, guest), 'Replacement connections did not complete fresh presence checks')
})

test('local sharing stops even while the removal notice is waiting to send', async t => {
  const network = new InMemoryNetwork()
  const link = await createInvite({}, page)
  let latest
  const owner = await join(t, network, link.organizerUrl, 'Owner', { onChange: state => { latest = state } })
  const guest = await join(t, network, link.guestUrl, 'Guest')
  await until(() => bothReady(owner, guest), 'Initial connection did not become ready')
  let release
  const waiting = new Promise(resolve => { release = resolve })
  network.delay = packet => packet.target === 'Guest' && packet.message.type === 'revoked' ? waiting : null
  t.after(release)

  const removal = owner.controller.remove(guest.peerId)
  await until(() => network.history.some(packet => packet.target === 'Guest' && packet.message.type === 'revoked'), 'No removal notification was queued')
  assert.equal(latest.participants.some(person => person.peerId === guest.peerId), false)
  assert.equal(owner.controller.canShare(guest.peerId), false)
  assert.equal(await removal, true)
  release()
  await until(() => guest.controller.state.phase === 'removed', 'Guest did not receive the queued notice')
})

test('a genuine grant for this guest cannot cross a signed policy revision', async t => {
  const network = new InMemoryNetwork()
  const link = await createInvite({ admission: 'participants' }, page)
  const owner = await join(t, network, link.organizerUrl, 'Owner')
  const alice = await join(t, network, link.guestUrl, 'Alice')
  await until(() => owner.controller.state.waiting.length === 1, 'Initial approver was not discovered')
  await owner.controller.admit(alice.peerId)
  await until(() => bothReady(owner, alice), 'Initial approver is not active')
  const bob = await join(t, network, link.guestUrl, 'Bob')
  await until(() => alice.controller.state.waiting.length === 1, 'Second guest did not enter the waiting room')

  network.drop = packet => packet.source === 'Alice' && ['admit', 'member'].includes(packet.message.type)
  await alice.controller.admit(bob.peerId)
  const old = network.history.find(item => item.source === 'Alice' && item.target === 'Bob' && item.message.type === 'admit').message
  assert.equal(await owner.controller.setAdmission('organizer'), true)
  await until(() => bob.controller.state.admission === 'organizer', 'Narrowed admission did not reach the guest')

  network.drop = () => false
  await alice.room.makeAction('ps-meet-control-v2').send(old, { target: bob.peerId })
  await sleep(20)
  assert.equal(bob.controller.state.phase, 'waiting')
  assert.equal(bob.controller.targets().length, 0)
  await owner.controller.admit(bob.peerId)
  await until(() => bothReady(owner, bob), 'Live authority could not admit the guest')

  const authentic = network.history.findLast(item => item.source === 'Owner' && item.target === 'Bob' && item.message.type === 'present').message
  await owner.room.makeAction('ps-meet-control-v2').send({ ...authentic, policy: { ...authentic.policy, locked: true } }, { target: bob.peerId })
  await sleep(20)
  assert.equal(bob.controller.state.locked, false)
  assert.equal(bothReady(owner, bob), true)
})

test('an idle lobby reuses the invite when a later organizer opens a fresh call', async t => {
  const network = new InMemoryNetwork()
  const link = await createInvite({ admission: 'organizer' }, page)
  const first = await join(t, network, link.organizerUrl, 'FirstDevice')
  const guest = await join(t, network, link.guestUrl, 'Guest')
  await until(() => guest.controller.state.waitingReason === 'approval', 'First call lobby did not open')
  const previous = guest.controller.state.sessionId
  await first.controller.leave()
  await until(() => guest.controller.state.waitingReason === 'organizer', 'Idle lobby did not wait for an organizer')
  const later = await join(t, network, link.organizerUrl, 'NextDevice')
  await until(() => guest.controller.state.waitingReason === 'approval' && later.controller.state.waiting.length === 1, 'Guest remained tied to the prior idle lobby')
  assert.notEqual(guest.controller.state.sessionId, previous)
  await later.controller.admit(guest.peerId)
  await until(() => bothReady(later, guest), 'New caller could not admit a waiting guest')
})

test('the first visiting private-link device takes over a host-alone call', async t => {
  const network = new InMemoryNetwork()
  const link = await createInvite({}, page)
  const first = await join(t, network, link.organizerUrl, 'FirstDevice')
  await until(() => first.controller.state.isOrganizer, 'First device did not start the call')
  const current = first.controller.state.sessionId
  const next = await join(t, network, link.organizerUrl, 'NextDevice')
  await until(() => next.controller.state.isOrganizer && bothReady(first, next), 'Second device did not take over the live call')
  assert.equal(next.controller.state.sessionId, current)
  assert.equal(await first.controller.setLocked(true), false)
  assert.equal(await next.controller.setLocked(true), true)
})

test('terminal state arrives before the closed promise releases the room', async t => {
  const network = new InMemoryNetwork()
  const link = await createInvite({ mode: 'open' }, page)
  const room = network.room('Solo')
  const leave = room.leave
  let release
  const permitLeave = new Promise(resolve => { release = resolve })
  room.leave = async () => {
    await permitLeave
    await leave()
  }
  const controller = await createSession(room, readInvite(link.guestUrl), { startupDelay: 10, storage: null })
  t.after(async () => {
    release()
    await controller.leave()
  })
  await until(() => controller.state.phase === 'active', 'Open room did not start')
  let closed = false
  void controller.closed.then(() => { closed = true })
  const terminal = controller.leave()
  await until(() => controller.state.phase === 'left', 'Terminal state did not precede transport teardown')
  assert.equal(closed, false)
  release()
  await controller.closed
  await terminal
  assert.equal(closed, true)
})

test('a saved open invite defers the provisional call transport until the lobby agrees', async t => {
  const lobby = new InMemoryNetwork()
  const calls = new InMemoryCalls()
  const link = await createInvite({ mode: 'open' }, page)
  const first = await join(t, lobby, link.guestUrl, 'First', { calls })
  await until(() => first.controller.state.phase === 'active', 'Did not enter the open room')
  assert.equal(calls.credentials.size, 0)
  const second = await join(t, lobby, link.guestUrl, 'Second', { calls })
  await until(() => bothReady(first, second) && first.controller.activeCall.targets().length === 1 &&
    second.controller.activeCall.targets().length === 1, 'A shared call did not open')
  assert.deepEqual(calls.credentials.get('First'), calls.credentials.get('Second'))
  assert.equal(calls.calls.size, 1)
})

test('open invites work without an organizer and converge on one live session', async t => {
  const network = new InMemoryNetwork()
  const link = await createInvite({ mode: 'open' }, page)
  assert.equal(link.organizerUrl, null)
  const alice = await join(t, network, link.guestUrl, 'Alice')
  const bob = await join(t, network, link.guestUrl, 'Bob')
  const carol = await join(t, network, link.guestUrl, 'Carol')
  await until(() => bothReady(alice, bob) && bothReady(bob, carol) && bothReady(alice, carol), 'Open room did not converge')
  assert.equal(alice.controller.state.sessionId, carol.controller.state.sessionId)
  assert.equal(await alice.controller.rename('Alice Jones'), 'Alice Jones')
  await until(() => [bob, carol].every(({ controller }) =>
    controller.state.participants.some(person => person.name === 'Alice Jones' && person.peerId === alice.peerId)), 'Missing rename in open room')
  assert.equal(await alice.controller.end(), false)
  await alice.controller.leave()
  await until(() => bob.controller.state.participants.length === 2 && bothReady(bob, carol), 'One participant leaving broke the open room')
})
