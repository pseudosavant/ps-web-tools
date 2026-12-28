import assert from 'node:assert/strict'
import { setImmediate as flush } from 'node:timers/promises'
import { test } from 'node:test'
import { createActiveCall } from '../active-call.js'
import { newToken } from '../invite.js'

function makeRoom(selfUserId = 'local') {
  let verify
  const self = new Promise(resolve => { verify = resolve })
  const joined = new Set()
  const left = new Set()
  const peers = {}
  let leaveCount = 0
  return {
    peers,
    get leaveCount() { return leaveCount },
    getSelf: () => self,
    getPeers: () => peers,
    verify: peerId => verify({ peerId, userId: selfUserId }),
    captureJoin: () => [...joined][0],
    emitJoin: () => joined.forEach(handler => handler()),
    onPeerJoin(handler) {
      joined.add(handler)
      return () => joined.delete(handler)
    },
    onPeerLeave(handler) {
      left.add(handler)
      return () => left.delete(handler)
    },
    async leave() { leaveCount++ },
  }
}

const credential = () => ({ id: newToken(), secret: newToken(32) })

test('the active room is exposed only after local identity verification', async () => {
  const room = makeRoom()
  const allowed = new Set(['one', 'two', 'virtual', 'offline'])
  const observed = []
  const active = createActiveCall({
    joinCall: () => room,
    isAllowedUser: userId => allowed.has(userId),
    displayUsers: () => new Set(allowed),
    selfUserId: 'local',
    notify: () => observed.push(active.room),
  })
  room.peers['active-one'] = { userId: 'one', direct: true, connection: {} }
  room.peers['active-two'] = { userId: 'two', direct: true, connection: {} }
  room.peers['active-virtual'] = { userId: 'virtual', direct: false, connection: {} }
  room.peers['active-offline'] = { userId: 'offline', direct: true, connection: null }
  room.peers['active-unapproved'] = { userId: 'unapproved', direct: true, connection: {} }
  active.setCredential(credential())
  assert.equal(active.room, null)
  assert.deepEqual([...active.displayPeers()], [])
  assert.deepEqual(active.targets(), [])
  room.verify('active-local')
  await flush()
  assert.deepEqual(observed, [null, room])
  assert.equal(active.selfPeerId, 'active-local')
  assert.deepEqual(active.targets(), ['active-one', 'active-two'])
  assert.equal(active.userIdFor('active-one'), 'one')
  assert.equal(active.peerIdFor('one'), 'active-one')
  const snapshot = active.displayPeers()
  assert.deepEqual([...snapshot], [['active-one', 'one'], ['active-two', 'two']])
  assert.equal(active.canShare('active-virtual'), false)
  allowed.delete('one')
  snapshot.set('active-unapproved', 'unapproved')
  assert.equal(active.canShare('active-unapproved'), false)
  assert.deepEqual([...active.displayPeers()], [['active-two', 'two']])
  assert.equal(active.canShare('active-one'), false)
  assert.equal(active.peerIdFor('one'), null)
  assert.deepEqual(active.targets(), ['active-two'])
  await active.close()
  assert.deepEqual([...active.displayPeers()], [])
  assert.equal(room.leaveCount, 1)
})

test('a replaced active room is detached immediately and its callbacks cannot restore it', async () => {
  const old = makeRoom()
  const verifying = makeRoom()
  const final = makeRoom()
  const rooms = [old, verifying, final]
  let notifications = 0
  const active = createActiveCall({
    joinCall: () => rooms.shift(),
    isAllowedUser: () => true,
    selfUserId: 'local',
    notify: () => { notifications++ },
  })
  const first = credential()
  active.setCredential(first)
  old.verify('old-local')
  await flush()
  const staleJoin = old.captureJoin()

  active.setCredential({ ...first })
  assert.equal(active.room, old)
  const next = credential()
  active.setCredential(next)
  assert.equal(active.room, null)
  assert.equal(old.leaveCount, 1)
  const afterDetach = notifications
  staleJoin()
  assert.equal(notifications, afterDetach)

  active.setCredential({ ...next, secret: newToken(32) })
  verifying.verify('verifying-local')
  final.verify('final-local')
  await flush()
  assert.equal(active.room, final)
  assert.equal(active.selfPeerId, 'final-local')
  assert.equal(verifying.leaveCount, 1)
  await active.close()
  assert.equal(active.room, null)
  assert.equal(final.leaveCount, 1)
})

test('a missing active transport or mismatched identity fails closed', async () => {
  const missing = createActiveCall({ isAllowedUser: () => true, selfUserId: 'local' })
  missing.setCredential(credential())
  assert.ok(missing.error)
  assert.deepEqual(missing.targets(), [])
  const wrongRoom = makeRoom('different-user')
  const wrong = createActiveCall({ joinCall: () => wrongRoom, isAllowedUser: () => true, selfUserId: 'local' })
  wrong.setCredential(credential())
  wrongRoom.verify('other-peer')
  await flush()
  assert.ok(wrong.error)
  assert.equal(wrong.room, null)
  assert.equal(wrongRoom.leaveCount, 1)
  await wrong.close()
})

test('a superseded asynchronous call is aborted and any late room is retired', async () => {
  const old = makeRoom()
  const current = makeRoom()
  const first = credential()
  const late = Promise.withResolvers()
  let oldSignal
  const active = createActiveCall({
    joinCall(next, { signal }) {
      if (next.id !== first.id) return current
      oldSignal = signal
      return late.promise
    },
    selfUserId: 'local',
  })
  active.setCredential(first)
  assert.equal(oldSignal.aborted, false)
  active.setCredential(credential())
  assert.equal(oldSignal.aborted, true)
  current.verify('current')
  late.resolve(old)
  await flush()
  assert.equal(old.leaveCount, 1)
  assert.equal(active.room, current)
  await active.close()
  assert.equal(current.leaveCount, 1)
})

test('closing an asynchronous call waits for disposal of a late room', async () => {
  const room = makeRoom()
  const late = Promise.withResolvers()
  let signal
  const active = createActiveCall({
    joinCall(_credential, options) {
      signal = options.signal
      return late.promise
    },
    selfUserId: 'local',
  })
  active.setCredential(credential())
  const finished = active.close()
  assert.equal(signal.aborted, true)
  assert.equal(active.room, null)
  late.resolve(room)
  await finished
  assert.equal(room.leaveCount, 1)
})
