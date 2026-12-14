import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createStartupTiming, observeDiscoveryRelay, observeRoomStartup } from '../startup-timing.js'

class Connection extends EventTarget {
  iceConnectionState = 'new'

  changeState(state) {
    this.iceConnectionState = state
    this.dispatchEvent(new Event('iceconnectionstatechange'))
  }
}

function verifiedPeers() {
  const listeners = new Set()
  const connections = {}
  return {
    listeners,
    getPeers: () => connections,
    onPeerJoin(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    verify(peerId, connection) {
      connections[peerId] = { connection }
      for (const listener of listeners) listener({ peerId })
    },
  }
}

test('startup timing keeps a bounded record of elapsed milestones for this attempt', () => {
  let now = 100
  const timing = createStartupTiming(() => now)
  now = 107.5
  assert.equal(timing.mark('lobbyStart'), true)
  assert.equal(timing.mark('invitation-url'), false)
  assert.equal(timing.mark('admitted', NaN), false)
  now = 127
  observeDiscoveryRelay(timing, () => [{ readyState: 1 }])
  assert.equal(timing.mark('lobbyStart'), false)
  timing.read().lobbyStart = 500
  timing.stop()
  assert.equal(timing.mark('mediaPlaying'), false)
  assert.deepEqual(timing.read(), { lobbyStart: 8, relayReady: 27 })
})

test('an open socket event records relay availability without waiting for another sample', t => {
  let now = 0
  const timing = createStartupTiming(() => now)
  t.after(() => timing.stop())
  const socket = new EventTarget()
  socket.readyState = 0
  observeDiscoveryRelay(timing, () => [socket])
  now = 37
  socket.readyState = 1
  socket.dispatchEvent(new Event('open'))
  assert.deepEqual(timing.read(), { relayReady: 37 })
})

test('ICE timing comes from the first verified peer rather than an earlier unsuccessful attempt', t => {
  let now = 0
  const timing = createStartupTiming(() => now)
  t.after(() => timing.stop())
  const lobby = observeRoomStartup(timing, 'lobby', Connection)
  const peers = verifiedPeers()
  lobby.watch(peers)
  now = 20
  const first = new lobby.Connection()
  now = 30
  first.changeState('connected')
  now = 40
  const second = new lobby.Connection()
  now = 61
  second.changeState('connected')
  now = 68
  peers.verify('second-peer', second)
  now = 80
  peers.verify('first-peer', first)
  assert.deepEqual(timing.read(), { lobbyVerified: 68, lobbyNegotiation: 40, lobbyConstructed: 40, lobbyIce: 61 })
  assert.equal(peers.listeners.size, 0)
})

test('cold browser setup is measured separately from ICE and ignored for unsuccessful attempts', t => {
  let now = 0
  const timing = createStartupTiming(() => now)
  t.after(() => timing.stop())
  class ColdConnection extends Connection {
    constructor() {
      super()
      now += 1900
    }
  }
  const lobby = observeRoomStartup(timing, 'lobby', ColdConnection)
  const peers = verifiedPeers()
  lobby.watch(peers)
  now = 250
  const peer = new lobby.Connection()
  now = 2210
  peer.changeState('connected')
  assert.deepEqual(timing.read(), {})
  now = 2230
  peers.verify('lobby-peer', peer)
  assert.deepEqual(timing.read(), {
    lobbyNegotiation: 250, lobbyConstructed: 2150, lobbyIce: 2210, lobbyVerified: 2230,
  })
})

test('records a later ICE transition without substituting a timestamp when ICE was not observed', t => {
  let now = 0
  const timing = createStartupTiming(() => now)
  t.after(() => timing.stop())
  const lobby = observeRoomStartup(timing, 'lobby', Connection)
  const lobbyPeers = verifiedPeers()
  lobby.watch(lobbyPeers)
  const lobbyConnection = new lobby.Connection()
  now = 36
  lobbyConnection.changeState('failed')
  now = 40
  lobbyPeers.verify('lobby-peer', lobbyConnection)
  assert.equal(Object.hasOwn(timing.read(), 'lobbyIce'), false)
  assert.equal(lobbyPeers.listeners.size, 0)

  const call = observeRoomStartup(timing, 'call', Connection)
  const callPeers = verifiedPeers()
  call.watch(callPeers)
  now = 50
  const callConnection = new call.Connection()
  now = 70
  callPeers.verify('call-peer', callConnection)
  now = 72
  callConnection.changeState('completed')
  assert.deepEqual(timing.read(), {
    lobbyVerified: 40, lobbyNegotiation: 0, lobbyConstructed: 0,
    callVerified: 70, callNegotiation: 50, callConstructed: 50, callIce: 72,
  })
  assert.equal(callPeers.listeners.size, 0)
})

test('closing startup timing releases transport watchers and suppresses later events', () => {
  const timing = createStartupTiming()
  const lobby = observeRoomStartup(timing, 'lobby', Connection)
  const peers = verifiedPeers()
  lobby.watch(peers)
  const connection = new lobby.Connection()
  timing.stop()
  connection.changeState('connected')
  peers.verify('late-peer', connection)
  assert.equal(peers.listeners.size, 0)
  assert.deepEqual(timing.read(), {})
})

test('the constructor hook works with native connections that cannot be subclassed or observed', t => {
  const timing = createStartupTiming(() => 10)
  t.after(() => timing.stop())
  class RestrictedConnection {
    constructor(config) {
      assert.equal(new.target, RestrictedConnection)
      this.config = config
    }
  }
  const lobby = observeRoomStartup(timing, 'lobby', RestrictedConnection)
  const config = { iceServers: [] }
  const connection = new lobby.Connection(config)
  assert.ok(connection instanceof RestrictedConnection)
  assert.equal(connection.config, config)
  const peers = verifiedPeers()
  lobby.watch(peers)
  peers.verify('legacy-peer', connection)
  assert.deepEqual(timing.read(), { lobbyVerified: 0 })
})
