import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createStartupTiming, observeDiscoveryRelay, observeRoomStartup, startupDelays } from '../startup-timing.js'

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

function player(kind, stream = {}) {
  return {
    isConnected: true, srcObject: stream,
    matches: selector => selector === '.media-audio' ? kind === 'audio' :
      selector === '.tile:not(.tile-self) video' && ['camera', 'screen'].includes(kind),
    closest: selector => selector === '.tile-screen' && kind === 'screen',
  }
}

test('startup timing separates audio, camera and screen playback and matches the correct stream', () => {
  let now = 0
  const timing = createStartupTiming(() => now)
  const observe = (target, type = 'playing') => timing.observeMedia({ target, type })
  const early = player('camera')
  const first = player('camera')
  now = 10
  observe(early, 'loadstart')
  observe(player('self'))
  observe(player('preview'))
  observe({ ...first, isConnected: false })
  observe({ ...first, srcObject: null })
  assert.deepEqual(timing.read(), {})
  now = 81
  observe(player('audio'))
  now = 157
  observe(first, 'loadstart')
  now = 201
  observe(player('screen'))
  now = 3260
  observe(first)
  now = 4750
  observe(early)
  observe(first, 'loadstart')
  observe(first)
  observe(player('audio'))
  assert.deepEqual(timing.read(), {
    mediaPlaying: 81, audioPlaying: 81, screenPlaying: 201, cameraAttached: 157, cameraPlaying: 3260,
  })
  assert.deepEqual(startupDelays(timing.read()).map(([, ms]) => ms), [3103])
})

test('missing attachment timing, later source changes and events after leave do not imply slow cameras', () => {
  let now = 0
  const timing = createStartupTiming(() => now)
  const target = player('camera')
  timing.observeMedia({ type: 'loadstart', target })
  target.srcObject = {}
  now = 4450
  timing.observeMedia({ type: 'playing', target })
  timing.stop()
  timing.observeMedia({ type: 'playing', target: player('audio') })
  assert.deepEqual(timing.read(), { mediaPlaying: 4450, cameraPlaying: 4450 })
  assert.deepEqual(startupDelays(timing.read()), [])
})

test('sent frame samples follow only the first camera sender and stop on leave or replacement', async () => {
  const target = () => ({ track: { readyState: 'live', enabled: true }, getStats() {
    return [{ type: 'outbound-rtp', kind: 'audio', framesSent: 1 },
      { type: 'outbound-rtp', kind: 'video', framesEncoded: 2, framesSent: 1 }]
  } })
  const first = target()
  let now = 800
  const timing = createStartupTiming(() => now)
  const closed = createStartupTiming(() => now)
  const changed = createStartupTiming(() => now)
  now += 10
  timing.observeSender(first)
  timing.observeSender(target())
  closed.observeSender(target())
  const replacing = target()
  changed.observeSender(replacing)
  replacing.track = target().track
  closed.stop()
  now += 100
  await new Promise(resolve => setTimeout(resolve, 130))
  assert.deepEqual(timing.read(), { cameraPublished: 10, cameraEncoded: 110, cameraSent: 110 })
  assert.deepEqual(closed.read(), { cameraPublished: 10 })
  assert.deepEqual(changed.read(), { cameraPublished: 10 })
  timing.stop()
  changed.stop()
})

test('presentation uses the same local clock and excludes replaced video and other streams', () => {
  for (const replace of [false, true]) {
    let now = 9000, draw
    const timing = createStartupTiming(() => now)
    const target = player('camera')
    target.requestVideoFrameCallback = next => { draw = next }
    for (const type of ['loadstart', 'loadeddata', 'playing']) {
      now += 20
      timing.observeMedia({ target, type })
    }
    if (replace) target.srcObject = {}
    draw(9100, { presentationTime: 9090, receiveTime: 9070 })
    assert.deepEqual(timing.read(), {
      cameraAttached: 20, cameraDecoded: 40, mediaPlaying: 60, cameraPlaying: 60,
      ...replace ? {} : { cameraPresented: 90, cameraReceived: 70 },
    })
    timing.stop()
  }
})

test('startup notes exclude discovery, admission and missing or reversed milestones', () => {
  assert.deepEqual(startupDelays({ lobbyStart: 0, lobbyConstructed: 5000, callNegotiation: 4000,
    callConstructed: 4999, cameraPlaying: 9000, cameraAttached: 9100 }), [])
  assert.deepEqual(startupDelays({ lobbyNegotiation: 0, lobbyConstructed: 6001,
    callNegotiation: 9900, callConstructed: 12630, cameraAttached: 13000, cameraPlaying: 14000 })
    .map(([, ms]) => ms), [6001, 1000])
})
