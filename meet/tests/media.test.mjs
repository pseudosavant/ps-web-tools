import assert from 'node:assert/strict'
import { getEventListeners } from 'node:events'
import test from 'node:test'
import { MeetingMedia } from '../media.js'
import { preferredRenderer, rememberRenderer } from '../longpipe-selection.js'

let nextId = 0
class Track extends EventTarget {
  constructor(kind, settings = {}) {
    super()
    this.kind = kind
    this.settings = settings
    this.id = `track-${++nextId}`
    this.enabled = true
    this.muted = false
    this.readyState = 'live'
    this.contentHint = ''
  }

  clone() { return new Track(this.kind, { ...this.settings }) }
  getSettings() { return this.settings }
  stop() { this.readyState = 'ended' }
  mute(enabled) {
    this.muted = enabled
    this.dispatchEvent(new Event(enabled ? 'mute' : 'unmute'))
  }

  endFromDevice() {
    this.stop()
    this.dispatchEvent(new Event('ended'))
  }

  async applyConstraints(constraints) {
    for (const [name, value] of Object.entries(constraints)) this.settings[name] = value?.ideal ?? value
  }
}

class Stream extends EventTarget {
  constructor(tracks) {
    super()
    this.id = `stream-${++nextId}`
    this.tracks = tracks
  }

  getTracks() { return [...this.tracks] }
  getVideoTracks() { return this.tracks.filter(track => track.kind === 'video') }
  getAudioTracks() { return this.tracks.filter(track => track.kind === 'audio') }
  addTrack(track) { this.tracks.push(track) }
  removeTrack(track) {
    this.tracks = this.tracks.filter(candidate => candidate !== track)
    this.dispatchEvent(new Event('removetrack'))
  }
}

const untilIdle = () => new Promise(resolve => setImmediate(resolve))

function visibility(t, hidden = false) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'document')
  const page = Object.assign(new EventTarget(), { hidden })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: page })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'document', previous)
    else delete globalThis.document
  })
  return value => {
    page.hidden = value
    page.dispatchEvent(new Event('visibilitychange'))
  }
}

function environment(t, {
  screenAudioSafe = false, beforePublish, beforeReplace, initialSessionId = 'session-one',
  getUserMedia, senderLimitsUnsupported = false, backgroundEffect, mobile = false, getParticipantId,
  backgroundSupport = async () => ({ webgl: true, webgpu: true })
} = {}) {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const originalStream = Object.getOwnPropertyDescriptor(globalThis, 'MediaStream')
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { userAgentData: { mobile }, mediaDevices: {
    getSupportedConstraints: () => ({ restrictOwnAudio: true }),
    getUserMedia: getUserMedia ?? (async ({ audio }) => new Stream([audio ? new Track('audio') : new Track('video', { width: 1920, height: 1080, frameRate: 30 })])),
    getDisplayMedia: async ({ audio }) => new Stream([
      new Track('video', { width: 2560, height: 1440, frameRate: 24, displaySurface: 'monitor' }),
      ...(audio ? [new Track('audio', { restrictOwnAudio: screenAudioSafe })] : [])
    ])
  } } })
  Object.defineProperty(globalThis, 'MediaStream', { configurable: true, value: Stream })

  const admitted = new Set(['alice', 'bob'])
  const peers = Object.fromEntries(['alice', 'bob', 'waiting'].map(peerId => {
    const sent = new Map()
    const connection = Object.assign(new EventTarget(), {
      connectionState: 'connected',
      getReceivers: () => [],
      getSenders: () => [...sent.values()].flatMap(publication => publication.senders),
      getStats: async () => new Map()
    })
    return [peerId, { connection, sent }]
  }))
  const statusMessages = []
  let receiveProfile
  let allowProfile
  const streamListeners = new Set()
  const arrivingStreams = new Map()
  const room = {
    getPeers: () => peers,
    makeAction: () => ({
      onReceive(handler) {
        allowProfile = handler
        return () => { allowProfile = null }
      },
      onMessage(handler) {
        receiveProfile = handler
        return () => {}
      },
      async send(data, { target }) { statusMessages.push({ data, target }) }
    }),
    onPeerStream(handler, { replay = false } = {}) {
      streamListeners.add(handler)
      if (replay) for (const args of arrivingStreams.values()) handler(...args)
      return () => streamListeners.delete(handler)
    },
    onPeerJoin() { return () => {} },
    onPeerLeave() { return () => {} },
    async addStream(stream, { target, metadata }) {
      const senders = stream.getTracks().map(track => ({
        track,
        parameters: { encodings: [{}] },
        getParameters() {
          if (senderLimitsUnsupported) throw new DOMException('Encoding unavailable', 'InvalidStateError')
          return structuredClone(this.parameters)
        },
        async setParameters(parameters) { this.parameters = parameters }
      }))
      peers[target].sent.set(metadata.kind, { stream, senders, metadata })
      await beforePublish?.(target, metadata)
    },
    async replaceTrack(previous, track, { target }) {
      const sender = peers[target].connection.getSenders().find(item => item.track === previous)
      await beforeReplace?.(target, track)
      sender.track = track
    },
    removeStream(stream, { target }) {
      for (const [kind, publication] of peers[target].sent) {
        if (publication.stream === stream) peers[target].sent.delete(kind)
      }
    }
  }
  const session = { id: initialSessionId }
  const media = new MeetingMedia({
    isAdmitted: peerId => admitted.has(peerId), getSessionId: () => session.id,
    backgroundEffect, backgroundSupport, getParticipantId
  })
  t.after(() => {
    media.dispose()
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator)
    else delete globalThis.navigator
    if (originalStream) Object.defineProperty(globalThis, 'MediaStream', originalStream)
    else delete globalThis.MediaStream
  })
  media.setRoom(room)
  return {
    media, peers, admitted, statusMessages, session,
    canReceive: (peerId, byteLength) => allowProfile?.({ peerId, byteLength }) ?? false,
    receiveStream(stream, context) {
      arrivingStreams.set(`${context.peerId}:${context.metadata.kind}`, [stream, context])
      for (const handler of streamListeners) handler(stream, context)
    },
    profile(peerId, sequence, wants, sources = { audio: null, camera: null, screen: null }, sessionId = session.id, microphoneOn, request = false, handRaised, audioFirst) {
      receiveProfile({ sessionId, sequence, wants, sources, microphoneOn, request, handRaised, audioFirst }, { peerId })
    }
  }
}

test('connection interruptions and recoveries refresh the call without waiting for a stats poll', t => {
  const { media, admitted, peers } = environment(t)
  const states = []
  media.addEventListener('change', () => states.push(media.getState().connections.get('alice')?.state))
  const connection = peers.alice.connection
  connection.connectionState = 'disconnected'
  connection.dispatchEvent(new Event('connectionstatechange'))
  connection.dispatchEvent(new Event('iceconnectionstatechange'))
  connection.connectionState = 'connected'
  connection.dispatchEvent(new Event('iceconnectionstatechange'))
  assert.deepEqual(states, ['disconnected', 'connected'])
  admitted.delete('alice')
  media.syncPeers()
  connection.connectionState = 'failed'
  connection.dispatchEvent(new Event('connectionstatechange'))
  assert.deepEqual(states, ['disconnected', 'connected', undefined])
})

test('only current participants can submit bounded video and mic status messages', async t => {
  const { media, admitted, canReceive, profile } = environment(t)
  assert.equal(canReceive('alice', 512), true)
  assert.equal(canReceive('waiting', 512), false)
  assert.equal(canReceive('alice', 8192), false)
  profile('alice', 1, { camera: 'off', screen: 'off' }, { camera: null, screen: null, audio: 'mic' }, undefined, 'yes')
  assert.equal(media.getState().remote.get('alice').microphoneOn, false)
  admitted.delete('alice')
  assert.equal(canReceive('alice', 512), false)
  media.setRoom(null)
  assert.equal(canReceive('bob', 512), false)
})

test('hand signals work without capture, follow admission and ignore invalid or stale updates', t => {
  const { media, statusMessages, profile, admitted, peers } = environment(t)
  const raised = []
  media.addEventListener('handraised', event => raised.push(event.detail))
  statusMessages.length = 0
  media.setHandRaised(true)
  media.setHandRaised(true)
  assert.deepEqual(statusMessages.map(({ target, data }) => [target, data.handRaised]), [['alice', true], ['bob', true]])
  assert.equal(peers.alice.sent.size, 0)
  const send = (peer, sequence, value, sessionId) =>
    profile(peer, sequence, { camera: 'off', screen: 'off' }, undefined, sessionId, false, false, value)
  send('waiting', 1, true)
  send('alice', 1, 'true')
  send('alice', 2, true, 'another-call')
  assert.deepEqual(raised, [])
  send('alice', 3, true)
  send('alice', 4, true)
  send('alice', 1, false)
  assert.deepEqual(raised, ['alice'])
  assert.equal(media.getState().remote.get('alice').handRaised, true)
  send('alice', 5, false)
  assert.equal(media.getState().remote.get('alice').handRaised, false)
  send('bob', 1, undefined)
  assert.equal(media.getState().remote.get('bob').handRaised, false)
  admitted.add('waiting')
  media.syncPeers()
  assert.equal(statusMessages.at(-1).target, 'waiting')
  assert.equal(statusMessages.at(-1).data.handRaised, true)
  media.setHandRaised(false)
  assert.equal(statusMessages.at(-1).data.handRaised, false)
})

test('camera-first calls reserve a receive-only audio slot without requesting a microphone', async t => {
  const { media, peers, profile } = environment(t)
  const added = []
  const pc = peers.alice.connection
  pc.addTransceiver = (kind, options) => added.push([kind, options])
  pc.getTransceivers = () => added
  profile('alice', 1, { camera: 'normal', screen: 'normal' }, undefined, undefined, false, false, false, true)
  await media.toggleCamera()
  await media.toggleScreen()
  await untilIdle()
  assert.deepEqual(added, [['audio', { direction: 'recvonly' }]])
  assert.equal(media.getState().local.audio, null)
  assert.equal(peers.alice.sent.has('audio'), false)
  assert.ok(peers.alice.sent.has('camera') && peers.alice.sent.has('screen'))
})

test('a prejoin mic waits to request video from an older video-first peer until audio is negotiated', async t => {
  const { media, peers, admitted, profile, statusMessages } = environment(t)
  await media.toggleMicrophone()
  const transceivers = []
  const pc = Object.assign(new EventTarget(), peers.waiting.connection, {
    signalingState: 'stable',
    getTransceivers: () => transceivers,
  })
  peers.waiting.connection = pc
  admitted.add('waiting')
  media.syncPeers()
  profile('waiting', 1, { camera: 'normal', screen: 'normal' })
  await untilIdle()
  const latest = () => statusMessages.filter(m => m.target === 'waiting').at(-1).data.wants
  assert.deepEqual(latest(), { camera: 'off', screen: 'off' })
  assert.equal(peers.waiting.sent.has('audio'), true)
  media.setReceiving('screen', false)
  transceivers.push({ currentDirection: 'sendonly' })
  pc.dispatchEvent(new Event('signalingstatechange'))
  assert.deepEqual(latest(), { camera: 'normal', screen: 'off' })
  admitted.delete('waiting')
  media.syncPeers()
  const messages = statusMessages.length
  pc.dispatchEvent(new Event('signalingstatechange'))
  assert.equal(statusMessages.length, messages)
})

test('each receiving choice controls the actual outgoing streams per viewer', async t => {
  const { media, peers, profile, statusMessages } = environment(t, { screenAudioSafe: true })
  profile('alice', 1, { camera: 'thumbnail', screen: 'pinned' })
  profile('bob', 1, { camera: 'pinned', screen: 'normal' })
  profile('waiting', 1, { camera: 'pinned', screen: 'normal' })
  await media.toggleMicrophone()
  await media.toggleCamera()
  await media.toggleScreen({ audio: true })
  await untilIdle()

  assert.equal(peers.waiting.sent.size, 0)
  assert.equal(peers.alice.sent.size, 3)
  assert.equal(peers.alice.sent.get('camera').senders[0].parameters.encodings[0].maxBitrate, 230_000)
  assert.equal(peers.bob.sent.get('camera').senders[0].parameters.encodings[0].maxBitrate, 4_500_000)
  assert.equal(peers.alice.sent.get('screen').stream.getAudioTracks().length, 1)

  const camera = peers.alice.sent.get('camera').stream.getVideoTracks()[0]
  profile('alice', 2, { camera: 'off', screen: 'pinned' })
  await untilIdle()
  assert.equal(camera.readyState, 'ended')
  assert.ok(peers.alice.sent.has('audio') && peers.alice.sent.has('screen'))
  assert.ok(peers.bob.sent.has('camera'))

  profile('bob', 2, { camera: 'normal', screen: 'off' })
  await untilIdle()
  assert.ok(peers.bob.sent.has('audio') && peers.bob.sent.has('camera'))
  assert.equal(peers.bob.sent.has('screen'), false)
  assert.ok(peers.alice.sent.has('screen'))

  media.setReceiving('camera', false)
  const updates = statusMessages.slice(-2)
  assert.deepEqual(updates.map(update => update.target).sort(), ['alice', 'bob'])
  assert.ok(updates.every(update => update.data.wants.camera === 'off' && update.data.wants.screen === 'normal'))
})

test('small calls send normal camera tiles at full HD and follow live settings on every clone', async t => {
  const { media, peers, profile } = environment(t)
  profile('alice', 1, { camera: 'normal', screen: 'off' })
  profile('bob', 1, { camera: 'thumbnail', screen: 'off' })
  await media.toggleCamera()
  await untilIdle()
  const sender = peers.alice.sent.get('camera').senders[0]
  const other = peers.bob.sent.get('camera').senders[0]
  const encoding = () => sender.getParameters().encodings[0]
  const full = { maxBitrate: 3_500_000, maxFramerate: 30, scaleResolutionDownBy: 1 }
  assert.deepEqual(encoding(), full)
  assert.equal(sender.getParameters().degradationPreference, 'maintain-resolution')
  assert.equal(other.getParameters().degradationPreference, undefined)
  assert.deepEqual(other.getParameters().encodings[0], { maxBitrate: 230_000, maxFramerate: 12, scaleResolutionDownBy: 6 })

  const tracks = [sender.track, other.track, media.getState().local.camera.getVideoTracks()[0]]
  await media.setQuality('camera', { height: 540, frameRate: 15, bitrate: 500 })
  await untilIdle()
  assert.deepEqual(encoding(), { maxBitrate: 500_000, maxFramerate: 15, scaleResolutionDownBy: 1 })
  assert.equal(sender.getParameters().degradationPreference, 'balanced')
  assert.ok(tracks.every(track => track.getSettings().height === 540 && track.getSettings().frameRate === 15))
  assert.equal(other.getParameters().encodings[0].scaleResolutionDownBy, 3)

  await media.setQuality('camera', { height: 1440, frameRate: 60, bitrate: 5000 })
  await untilIdle()
  assert.deepEqual(encoding(), { maxBitrate: 5_000_000, maxFramerate: 30, scaleResolutionDownBy: 1 })
  assert.equal(sender.getParameters().degradationPreference, 'maintain-resolution')
  assert.ok(tracks.every(track => track.getSettings().height === 1440 && track.getSettings().frameRate === 30))
  assert.equal(other.getParameters().encodings[0].scaleResolutionDownBy, 8)
  await media.setQuality('camera')
  await untilIdle()
  assert.deepEqual(encoding(), full)
  assert.ok(tracks.every(track => track.getSettings().height === 1080 && track.getSettings().frameRate === 30))
  assert.equal(peers.alice.sent.get('camera').senders[0], sender)
})

test('capture and sender limits cap cameras and screen shares even if scaling is rejected', async t => {
  const { media, peers, profile } = environment(t, {
    beforePublish(peerId, { kind }) {
      const sender = peers[peerId].sent.get(kind).senders[0]
      sender.setParameters = async parameters => {
        if (parameters.encodings[0].scaleResolutionDownBy !== undefined) throw new Error('No scaling')
        sender.parameters = parameters
      }
    }
  })
  const devices = navigator.mediaDevices
  const camera = t.mock.method(devices, 'getUserMedia')
  const screen = t.mock.method(devices, 'getDisplayMedia')
  profile('alice', 1, { camera: 'pinned', screen: 'pinned' })
  await media.setQuality('screen', { frameRate: 60 })
  await media.toggleCamera()
  await media.toggleScreen()
  await untilIdle()
  for (const capture of [camera, screen]) {
    assert.deepEqual(capture.mock.calls[0].arguments[0].video.frameRate, { ideal: 30, max: 30 })
  }
  assert.equal(media.getState().quality.screen.frameRate, 30)
  for (const kind of ['camera', 'screen']) {
    const sender = peers.alice.sent.get(kind).senders[0]
    const limit = () => sender.parameters.encodings[0].maxFramerate
    assert.equal(limit(), 30)
    await media.setQuality(kind, { frameRate: 15 })
    await untilIdle()
    assert.equal(limit(), 15)
  }
})

const cameraCodecs = [
  { mimeType: 'video/VP8', clockRate: 90000, payloadType: 96 },
  { mimeType: 'video/rtx', clockRate: 90000, payloadType: 97, sdpFmtpLine: 'apt=96' },
  { mimeType: 'video/H264', clockRate: 90000, payloadType: 98, sdpFmtpLine: 'packetization-mode=0' },
  { mimeType: 'video/H264', clockRate: 90000, payloadType: 99, sdpFmtpLine: 'packetization-mode=1' }
]

test('camera prefers an efficient negotiated profile and can switch without new capture or screen changes', async t => {
  const { media, peers, profile } = environment(t)
  const probes = []
  navigator.mediaCapabilities = { async encodingInfo({ type, video }) {
    assert.equal(type, 'webrtc')
    probes.push(video.contentType)
    return { supported: true, smooth: true, powerEfficient: video.contentType.endsWith('mode=1') }
  } }
  profile('alice', 1, { camera: 'normal', screen: 'normal' })
  await media.toggleCamera()
  await media.toggleScreen()
  await untilIdle()
  assert.equal(probes.length, 0)
  const { sent, connection } = peers.alice
  const camera = sent.get('camera').senders[0]
  const screen = sent.get('screen').senders[0]
  const track = camera.track
  for (const sender of [camera, screen]) sender.parameters.codecs = cameraCodecs
  connection.signalingState = 'stable'
  connection.dispatchEvent(new Event('signalingstatechange'))
  await untilIdle()
  assert.equal(camera.parameters.encodings[0].codec.payloadType, 99)
  assert.equal(screen.parameters.encodings[0].codec, undefined)
  media.setHardwareEncoding(false)
  await untilIdle()
  assert.equal(camera.parameters.encodings[0].codec.payloadType, 96)
  assert.equal(camera.track, track)
  assert.equal(track.readyState, 'live')
  assert.equal(probes.length, 3)
  assert.ok(!probes.some(name => name.includes('rtx')))
  assert.equal(screen.parameters.encodings[0].codec, undefined)
})

test('cleanup batches only previously received slots after stable inactive negotiation', t => {
  const { peers, admitted, media } = environment(t)
  const pc = peers.alice.connection
  const slot = () => ({
    currentDirection: 'recvonly', direction: 'recvonly', sender: { track: null }, stop: t.mock.fn(),
  })
  const retired = Array.from({ length: 6 }, slot)
  const active = slot()
  const pendingSend = slot()
  const attached = slot()
  const localOnly = { ...slot(), currentDirection: 'sendonly' }
  const reserved = { ...slot(), currentDirection: null }
  const slots = [...retired, active, pendingSend, attached, localOnly, reserved]
  pc.getTransceivers = () => slots
  const negotiate = (state = 'stable') => {
    pc.signalingState = state
    pc.dispatchEvent(new Event('signalingstatechange'))
  }
  negotiate()
  for (const item of slots) if (item !== active) item.currentDirection = 'inactive'
  pendingSend.direction = 'sendrecv'
  attached.sender.track = new Track('audio')
  retired[0].currentDirection = 'sendrecv'
  negotiate()
  assert.ok(slots.every(item => !item.stop.mock.callCount()))
  retired[0].currentDirection = 'inactive'
  negotiate('have-remote-offer')
  assert.ok(slots.every(item => !item.stop.mock.callCount()))
  retired[1].stop.mock.mockImplementation(() => { throw new Error('Already stopped') })
  negotiate()
  negotiate()
  assert.ok(retired.every(item => item.stop.mock.callCount() === 1))
  for (const item of [active, pendingSend, attached, localOnly, reserved]) assert.equal(item.stop.mock.callCount(), 0)
  const more = Array.from({ length: 6 }, slot)
  slots.push(...more)
  negotiate()
  admitted.delete('alice')
  for (const item of more) item.currentDirection = 'inactive'
  negotiate()
  media.syncPeers()
  negotiate()
  assert.ok(more.every(item => !item.stop.mock.callCount()))
})

test('audio renegotiation preserves a working camera without reconfiguring its encoder', async t => {
  const { media, peers, profile } = environment(t)
  navigator.mediaCapabilities = { async encodingInfo({ video }) {
    return { supported: true, smooth: true, powerEfficient: video.contentType.includes('H264') }
  } }
  profile('alice', 1, { camera: 'normal', screen: 'off' })
  await media.toggleCamera()
  await untilIdle()
  const { sent, connection } = peers.alice
  const camera = sent.get('camera').senders[0]
  const write = t.mock.method(camera, 'setParameters')
  const negotiated = async () => {
    connection.signalingState = 'stable'
    connection.dispatchEvent(new Event('signalingstatechange'))
    await untilIdle()
  }
  camera.parameters.codecs = structuredClone(cameraCodecs)
  await negotiated()
  assert.equal(write.mock.callCount(), 1)
  assert.equal(camera.parameters.encodings[0].codec.payloadType, 98)
  // Chromium omits the payload type from encodings, but not from codecs.
  camera.parameters.encodings[0].codec = { ...camera.parameters.encodings[0].codec }
  delete camera.parameters.encodings[0].codec.payloadType
  await media.toggleMicrophone()
  await negotiated()
  await media.toggleMicrophone()
  await negotiated()
  assert.equal(write.mock.callCount(), 1)
  // An answer that resets a cap still needs a real update.
  camera.parameters.encodings[0].maxFramerate = 60
  await negotiated()
  assert.equal(write.mock.callCount(), 2)
  assert.equal(camera.parameters.encodings[0].maxFramerate, 30)
  // A new peer preference, a new format and a dropped profile must all work.
  camera.parameters.codecs = [cameraCodecs[3], cameraCodecs[2]]
  await negotiated()
  assert.equal(camera.parameters.encodings[0].codec.payloadType, 99)
  camera.parameters.codecs = [{ ...cameraCodecs[3], sdpFmtpLine: 'packetization-mode=0' }]
  await negotiated()
  assert.equal(camera.parameters.encodings[0].codec.sdpFmtpLine, 'packetization-mode=0')
  camera.parameters.codecs = [cameraCodecs[0]]
  await negotiated()
  assert.equal(camera.parameters.encodings[0].codec, undefined)
})

async function hardwareCamera(t, browser = 'Edg/159') {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const env = environment(t)
  navigator.userAgent = 'Mozilla/5.0 (Windows NT 10.0) Chrome/159 ' + browser
  navigator.mediaCapabilities = { async encodingInfo({ video }) {
    return { supported: true, smooth: true, powerEfficient: video.contentType.includes('H264') }
  } }
  env.profile('alice', 1, { camera: 'normal', screen: 'off' })
  await env.media.toggleCamera()
  await untilIdle()
  const { sent, connection } = env.peers.alice
  const publication = sent.get('camera')
  const sender = publication.senders[0]
  sender.parameters.codecs = structuredClone(cameraCodecs)
  connection.signalingState = 'stable'
  connection.dispatchEvent(new Event('signalingstatechange'))
  await untilIdle()
  assert.equal(sender.parameters.encodings[0].codec.payloadType, 98)
  return { ...env, sent, publication, sender }
}

test('quick camera restart releases tracks and tells viewers immediately, then reuses the sender', async t => {
  const { media, statusMessages, sent, sender, publication } = await hardwareCamera(t)
  const source = sender.track
  const announced = () => statusMessages.findLast(m => m.target === 'alice').data.sources.camera
  assert.equal(announced(), publication.stream.id)
  await media.toggleCamera()
  assert.equal(source.readyState, 'ended')
  assert.equal(announced(), null)
  t.mock.timers.tick(5000)
  await untilIdle()
  assert.equal(announced(), null)
  assert.equal(sent.get('camera'), publication)
  await media.toggleCamera()
  await untilIdle()
  assert.notEqual(sender.track, source)
  assert.equal(sender.track.readyState, 'live')
  assert.equal(sender.track.enabled, true)
  assert.equal(announced(), publication.stream.id)
  t.mock.timers.tick(12000)
  await untilIdle()
  assert.equal(sent.get('camera'), publication)
  media.releaseCapture()
  assert.equal(sent.has('camera'), false)
})

test('browsers without the measured setup penalty release the hardware sender on stop', async t => {
  const { media, sent, sender } = await hardwareCamera(t, '')
  await media.toggleCamera()
  assert.equal(sender.track.readyState, 'ended')
  assert.equal(sent.has('camera'), false)
})

for (const reason of ['timeout', 'receiver', 'removal', 'leave']) {
  test('an idle hardware camera sender is retired on ' + reason, async t => {
    const { media, sent, profile, admitted } = await hardwareCamera(t)
    await media.toggleCamera()
    assert.equal(sent.get('camera').senders[0].track.readyState, 'ended')
    if (reason === 'timeout') t.mock.timers.tick(12000)
    if (reason === 'receiver') profile('alice', 2, { camera: 'off', screen: 'off' })
    if (reason === 'removal') {
      admitted.delete('alice')
      media.syncPeers()
    }
    if (reason === 'leave') media.dispose()
    assert.equal(sent.has('camera'), false)
  })
}

test('unchanged limits can still be explicitly reapplied to an encoder stuck at thumbnail size', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const { media, peers, profile } = environment(t)
  profile('alice', 1, { camera: 'normal', screen: 'off' })
  await media.toggleCamera()
  await untilIdle()
  const { sent, connection } = peers.alice
  const camera = sent.get('camera').senders[0]
  const write = t.mock.method(camera, 'setParameters')
  connection.signalingState = 'stable'
  let frame = 0
  connection.getStats = async () => {
    await untilIdle()
    frame += 45
    const report = { id: 'out', type: 'outbound-rtp', kind: 'video', mediaSourceId: 'source',
      frameWidth: 320, frameHeight: 180, framesEncoded: frame, framesPerSecond: 30,
      timestamp: frame * 1000 / 30, qualityLimitationReason: 'none', transportId: 'transport', remoteId: 'remote' }
    return new Map([['out', report], ['source', { trackIdentifier: camera.track.id }],
      ['transport', { type: 'transport', selectedCandidatePairId: 'pair' }],
      ['pair', { state: 'succeeded', availableOutgoingBitrate: 5000000 }], ['remote', { fractionLost: 0 }]])
  }
  for (let i = 0; i < 5; i++) {
    t.mock.timers.tick(1500)
    await untilIdle()
    await untilIdle()
  }
  assert.equal(write.mock.callCount(), 1)
  assert.equal(camera.parameters.encodings[0].scaleResolutionDownBy, 1)
})

test('a late thumbnail probe cannot override a newly enlarged camera', async t => {
  const { media, peers, profile } = environment(t)
  const probes = []
  let finish
  const thumbnail = new Promise(resolve => { finish = resolve })
  navigator.mediaCapabilities = { async encodingInfo({ video }) {
    probes.push(video.height)
    if (video.height === 180) await thumbnail
    return { supported: true, smooth: true, powerEfficient: video.contentType === 'video/VP8' ? video.height === 180 : video.height === 1080 }
  } }
  profile('alice', 1, { camera: 'thumbnail', screen: 'off' })
  await media.toggleCamera()
  await untilIdle()
  const camera = peers.alice.sent.get('camera').senders[0]
  camera.parameters.codecs = [cameraCodecs[0], cameraCodecs[3]]
  peers.alice.connection.signalingState = 'stable'
  peers.alice.connection.dispatchEvent(new Event('signalingstatechange'))
  await untilIdle()
  profile('alice', 2, { camera: 'normal', screen: 'off' })
  await untilIdle()
  finish()
  await untilIdle()
  assert.deepEqual(probes, [180, 180, 1080, 1080])
  assert.equal(camera.parameters.encodings[0].codec.payloadType, 99)
})

test('a preference with no matching encoder releases the previous choice', async t => {
  const { media, peers, profile } = environment(t)
  navigator.mediaCapabilities = { async encodingInfo({ video }) {
    return { supported: video.contentType === 'video/VP8', smooth: true, powerEfficient: false }
  } }
  media.setHardwareEncoding(false)
  profile('alice', 1, { camera: 'normal', screen: 'off' })
  await media.toggleCamera()
  await untilIdle()
  const camera = peers.alice.sent.get('camera').senders[0]
  camera.parameters.codecs = [cameraCodecs[3], cameraCodecs[0]]
  peers.alice.connection.signalingState = 'stable'
  peers.alice.connection.dispatchEvent(new Event('signalingstatechange'))
  await untilIdle()
  assert.equal(camera.parameters.encodings[0].codec.payloadType, 96)
  media.setHardwareEncoding(true)
  await untilIdle()
  assert.equal(camera.parameters.encodings[0].codec, undefined)
  assert.equal(camera.parameters.encodings[0].maxBitrate, 3_500_000)
})

for (const interrupted of [false,true]) test(interrupted ?
  'a loss report during hardware recovery cancels the switch and restores the adaptive cap' :
  'an undershooting HD sender gets one negotiated retry and keeps its caps', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const { media, peers, profile } = environment(t)
  navigator.mediaCapabilities = { async encodingInfo() { return { supported:true, smooth:true, powerEfficient:true } } }
  profile('alice', 1, { camera:'normal', screen:'normal' })
  await media.toggleCamera()
  await untilIdle()
  const { sent, connection } = peers.alice
  const camera = sent.get('camera').senders[0]
  const track = camera.track
  camera.parameters.codecs = ['42001f','4d001f'].map((id,i) => ({
    mimeType:'video/H264', payloadType:102+i, clockRate:90000, sdpFmtpLine:'packetization-mode=1;profile-level-id='+id
  }))
  connection.signalingState = 'stable'
  connection.dispatchEvent(new Event('signalingstatechange'))
  await untilIdle()
  let poll = 0
  connection.getStats = async () => {
    const i = ++poll
    const codec = camera.parameters.encodings[0].codec
    const report = { id:'r', type:'outbound-rtp', kind:'video', mediaSourceId:'src', codecId:'codec'+codec.payloadType,
      frameWidth:1920, frameHeight:1080, framesPerSecond:30, framesEncoded:45*i, timestamp:1500*i, bytesSent:75000*i,
      qpSum:45*47*i, targetBitrate:3500000, qualityLimitationReason:'none', powerEfficientEncoder:true,
      transportId:'transport', remoteId:'remote' }
    return new Map([['r',report],['src',{trackIdentifier:track.id}],[report.codecId,codec],
      ['transport',{type:'transport',selectedCandidatePairId:'pair'}],
      ['pair',{state:'succeeded',availableOutgoingBitrate:5000000}],['remote',{fractionLost:interrupted && i===4 ? .03 : 0}]])
  }
  async function expect(payload, cap) {
    t.mock.timers.tick(1500)
    await untilIdle()
    const encoding = camera.parameters.encodings[0]
    assert.equal(encoding.codec?.payloadType,payload)
    assert.equal(encoding.maxBitrate,cap)
    assert.equal(encoding.maxFramerate,30)
    assert.equal(camera.track,track)
  }
  await expect(102,3500000)
  await expect(102,3500000)
  await expect(102,2200000)
  if (interrupted) {
    for (let i=0;i<5;i++) await expect(102,3500000)
    return
  }
  await expect(103,2200000)
  await expect(103,3500000)
  connection.dispatchEvent(new Event('signalingstatechange'))
  for (let i=0;i<6;i++) await expect(103,3500000)
  assert.equal(media.getState().connections.get('alice').sending.kbps,400)
})

test('a driver rejecting codec choice still accepts the camera rate, scale and bitrate', async t => {
  let rejected = 0
  const { media, peers, profile } = environment(t, {
    beforePublish(peerId, {kind}) {
      const sender = peers[peerId].sent.get(kind).senders[0]
      sender.parameters.codecs = cameraCodecs
      sender.setParameters = async parameters => {
        if (parameters.encodings[0].codec) { rejected++; throw new Error('Codec switch unsupported') }
        sender.parameters = parameters
      }
    }
  })
  navigator.mediaCapabilities = { encodingInfo: () => ({ supported: true, smooth: true, powerEfficient: true }) }
  profile('alice', 1, { camera: 'thumbnail', screen: 'off' })
  await media.toggleCamera()
  await untilIdle()
  const sender = peers.alice.sent.get('camera').senders[0]
  assert.equal(rejected, 1)
  assert.deepEqual(sender.parameters.encodings[0], { maxBitrate: 230_000, maxFramerate: 12, scaleResolutionDownBy: 6 })
  assert.ok(sender.track.enabled)
})

test('an old profile probe cannot apply to a renegotiated sender or revive removed video', async t => {
  let finish
  const { media, peers, profile } = environment(t)
  const pending = new Promise(resolve => { finish = resolve })
  navigator.mediaCapabilities = { encodingInfo: () => pending }
  profile('alice', 1, { camera: 'normal', screen: 'off' })
  await media.toggleCamera()
  await untilIdle()
  const { sent, connection } = peers.alice
  const camera = sent.get('camera').senders[0]
  camera.parameters.codecs = [cameraCodecs[0]]
  connection.signalingState = 'stable'
  connection.dispatchEvent(new Event('signalingstatechange'))
  await untilIdle()
  assert.equal(camera.track.enabled, true)
  camera.parameters.codecs = []
  connection.dispatchEvent(new Event('signalingstatechange'))
  finish({ supported: true, powerEfficient: true, smooth: true })
  await untilIdle()
  assert.equal(camera.parameters.encodings[0].codec, undefined)
  await media.toggleCamera()
  await untilIdle()
  assert.equal(sent.has('camera'), false)
})

test('an unsupported resolution preference still allows camera limits', async t => {
  const { media, peers, profile } = environment(t, {
    beforePublish(peerId, { kind }) {
      const sender = peers[peerId].sent.get(kind).senders[0]
      sender.setParameters = async parameters => {
        if (parameters.degradationPreference) throw new DOMException('No preference', 'NotSupportedError')
        sender.parameters = parameters
      }
    }
  })
  profile('alice', 1, { camera: 'normal', screen: 'off' })
  await media.toggleCamera()
  await untilIdle()
  const sender = peers.alice.sent.get('camera').senders[0]
  assert.deepEqual(sender.getParameters().encodings[0], { maxBitrate: 3_500_000, maxFramerate: 30, scaleResolutionDownBy: 1 })
})

test('mobile viewers ask for compact camera delivery with the existing profile names', t => {
  const { media, statusMessages } = environment(t, { mobile: true })
  assert.deepEqual(statusMessages.at(-1).data.wants, { camera: 'normal', screen: 'normal', compactCamera: true })
  media.setReceiving('camera', false)
  assert.deepEqual(statusMessages.at(-1).data.wants, { camera: 'off', screen: 'normal' })
})

test('rotating a portrait phone preserves the short-edge budget for every viewer', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const { media, admitted, peers, profile } = environment(t, {
    mobile: true,
    getUserMedia: async () => new Stream([new Track('video', { width: 1080, height: 1920, frameRate: 30 })])
  })
  admitted.add('waiting')
  media.syncPeers()
  for (const peer of admitted) profile(peer, 1, { camera: 'normal', screen: 'normal' })
  await media.toggleCamera()
  await untilIdle()
  const senders = [...admitted].map(peer => peers[peer].sent.get('camera').senders[0])
  const scales = () => senders.map(sender => sender.parameters.encodings[0].scaleResolutionDownBy)
  assert.deepEqual(scales(), [3, 3, 3])
  const copies = senders.map(sender => sender.track)
  for (const [width, height] of [[1920, 1080], [1080, 1920]]) {
    for (const track of copies) Object.assign(track.settings, { width, height })
    t.mock.timers.tick(1500)
    await untilIdle()
    assert.deepEqual(scales(), [3, 3, 3])
    assert.ok(senders.every((sender, i) => sender.track === copies[i]))
  }
})

function mobileCameraStats(peer, state) {
  peer.connection.getStats = async () => new Map([
    ['source', { type: 'media-source', trackIdentifier: peer.sent.get('camera')?.senders[0].track.id }],
    ['tx', { id: 'tx', type: 'outbound-rtp', kind: 'video', mediaSourceId: 'source', ...state }]
  ])
}

test('a stalled mobile camera refreshes one sender once without renegotiating or reopening capture', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const swaps = []
  const { media, peers, profile } = environment(t, { mobile: true, beforeReplace: peer => { swaps.push(peer) } })
  for (const peer of ['alice', 'bob']) profile(peer, 1, { camera: 'normal', screen: 'normal' })
  await media.toggleCamera()
  await untilIdle()
  const source = media.getState().local.camera
  const original = peers.alice.sent.get('camera')
  const first = original.senders[0].track
  const healthy = peers.bob.sent.get('camera').senders[0].track
  const stalled = { timestamp: 1000, framesEncoded: 2 }
  const moving = { ...stalled }
  mobileCameraStats(peers.alice, stalled)
  mobileCameraStats(peers.bob, moving)
  const poll = async () => {
    moving.framesEncoded += 15
    stalled.timestamp += 1500
    moving.timestamp += 1500
    t.mock.timers.tick(1500)
    await untilIdle()
  }
  for (let i = 0; i < 3; i++) await poll()
  assert.deepEqual(swaps, [])
  await poll()
  assert.deepEqual(swaps, ['alice'])
  assert.equal(first.readyState, 'ended')
  assert.equal(media.getState().local.camera, source)
  assert.equal(peers.alice.sent.get('camera'), original)
  assert.equal(original.stream.getTracks().length, 1)
  assert.equal(original.stream.getTracks()[0], original.senders[0].track)
  assert.equal(original.senders[0].track.enabled, true)
  for (let i = 0; i < 9; i++) await poll()
  assert.deepEqual(swaps, ['alice'])
  assert.equal(peers.bob.sent.get('camera').senders[0].track, healthy)
  assert.equal(healthy.readyState, 'live')
})

test('mobile camera recovery skips stale statistics and congestion and preserves the old track on rejection', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  let rejected
  const { media, peers, profile } = environment(t, {
    mobile: true,
    beforeReplace: (_, clone) => { rejected = clone; throw new Error('Busy encoder') }
  })
  profile('alice', 1, { camera: 'normal', screen: 'off' })
  await media.toggleCamera()
  await untilIdle()
  const publication = peers.alice.sent.get('camera')
  const track = publication.senders[0].track
  const report = { timestamp: 1000, framesSent: 0 }
  mobileCameraStats(peers.alice, report)
  const period = async step => {
    for (let i = 0; i < 5; i++) {
      report.timestamp += step
      t.mock.timers.tick(1500)
      await untilIdle()
    }
  }
  await period(0)
  report.qualityLimitationReason = 'bandwidth'
  await period(1500)
  report.qualityLimitationReason = 'none'
  track.mute(true)
  await period(1500)
  assert.equal(rejected, undefined)
  track.mute(false)
  await period(1500)
  assert.equal(rejected.readyState, 'ended')
  assert.equal(publication.stream.getTracks().length, 1)
  assert.equal(publication.senders[0].track, track)
  assert.equal(track.readyState, 'live')
})

test('losing authorization stops both clones during a pending mobile camera refresh', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  let finish
  const { media, peers, admitted, profile } = environment(t, {
    mobile: true, beforeReplace: () => new Promise(resolve => { finish = resolve })
  })
  profile('alice', 1, { camera: 'normal', screen: 'off' })
  await media.toggleCamera()
  await untilIdle()
  const report = { timestamp: 1000, framesSent: 0 }
  mobileCameraStats(peers.alice, report)
  for (let i = 0; i < 4; i++) {
    report.timestamp += 1500
    t.mock.timers.tick(1500)
    await untilIdle()
  }
  const clones = peers.alice.sent.get('camera').stream.getTracks()
  assert.equal(clones.length, 2)
  admitted.delete('alice')
  media.syncPeers()
  assert.ok(clones.every(track => track.readyState === 'ended'))
  finish()
  await untilIdle()
  assert.equal(peers.alice.sent.has('camera'), false)
})

test('Data saver keeps live publications, audio, screen detail and the latest user settings', async t => {
  const { media, peers, profile, statusMessages } = environment(t, { screenAudioSafe: true })
  const wants = peer => statusMessages.findLast(message => message.target === peer).data.wants
  assert.equal(media.getState().dataSaver, false)
  profile('alice', 1, { camera: 'pinned', screen: 'pinned' })
  profile('bob', 1, { camera: 'thumbnail', screen: 'thumbnail' })
  media.setTileQuality('alice', 'pinned', 'normal')
  media.setTileQuality('bob', 'thumbnail', 'pinned')
  await media.toggleMicrophone()
  await media.toggleCamera()
  await media.toggleScreen({ audio: true })
  await untilIdle()
  const alice = peers.alice.sent
  const originals = new Map(alice)
  const cap = (kind, peer = 'alice') => peers[peer].sent.get(kind).senders[0].parameters.encodings[0]
  const screen = { ...cap('screen') }
  const thumbnail = { ...cap('camera', 'bob') }
  media.setDataSaver(true)
  await untilIdle()
  assert.equal(media.getState().dataSaver, true)
  assert.deepEqual(cap('camera'), { maxBitrate: 500000, maxFramerate: 15, scaleResolutionDownBy: 3 })
  assert.deepEqual(cap('screen'), { ...screen, maxBitrate: 1500000, maxFramerate: 10 })
  assert.deepEqual(cap('camera', 'bob'), thumbnail)
  assert.deepEqual(wants('alice'), { camera: 'thumbnail', galleryCamera: 'medium', screen: 'normal' })
  assert.deepEqual(wants('bob'), { camera: 'thumbnail', screen: 'pinned' })
  const count = statusMessages.length
  media.setDataSaver(true)
  media.setTileQuality('alice', 'normal', 'normal', 'large')
  assert.equal(statusMessages.length, count)
  media.setPeerCamera('bob', false)
  assert.deepEqual(wants('bob'), { camera: 'off', screen: 'pinned' })
  await media.setQuality('camera', { frameRate: 12, bitrate: 2300 })
  await untilIdle()
  assert.equal(media.getState().quality.camera.bitrate, 2300)
  assert.equal(cap('camera').maxFramerate, 12)
  assert.equal(cap('camera').maxBitrate, 500000)
  media.setDataSaver(false)
  await untilIdle()
  assert.equal(cap('camera').maxBitrate, 2300000)
  assert.equal(cap('camera').maxFramerate, 12)
  assert.deepEqual(cap('screen'), screen)
  assert.deepEqual(wants('alice'), { camera: 'normal', galleryCamera: 'large', screen: 'normal' })
  assert.deepEqual(wants('bob'), { camera: 'off', screen: 'pinned' })
  for (const [kind, publication] of originals) {
    assert.equal(alice.get(kind), publication)
    assert.ok(publication.stream.getTracks().every(track => track.readyState === 'live' && track.enabled))
  }
})

test('Data saver also applies to late arrivals and limits processing without disabling effects', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const heights = []
  const { media, admitted, statusMessages, profile } = environment(t, {
    backgroundEffect: async (input, options) => {
      heights.push(options.viewHeight)
      const track = new Track('video', { height: 360 })
      return { track, backend: 'longpipe-webgl', setViewHeight: value => heights.push(value), stop: () => track.stop() }
    }
  })
  media.setDataSaver(true)
  admitted.add('waiting')
  media.syncPeers()
  assert.equal(statusMessages.findLast(message => message.target === 'waiting').data.wants.camera, 'thumbnail')
  profile('waiting', 1, { camera: 'pinned', screen: 'off' })
  await media.setBackground({ mode: 'blur', outputHeight: 1080 })
  await media.toggleCamera()
  await untilIdle()
  assert.deepEqual(heights, [360])
  media.setDataSaver(false)
  assert.deepEqual(heights, [360, Infinity])
  media.setDataSaver(true)
  t.mock.timers.tick(1500)
  assert.deepEqual(heights, [360, Infinity, 360])
  assert.equal(media.getState().background.outputHeight, 1080)
  assert.equal(media.getState().background.status, 'active')
})

test('fresh remote audio reports protect one path even without packet totals', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const { media, peers, profile } = environment(t)
  for (const id of ['alice', 'bob']) profile(id, 1, { camera: 'normal', screen: 'off' })
  await media.toggleCamera()
  await untilIdle()
  const feedback = { id: 'feedback', type: 'remote-inbound-rtp', kind: 'audio', fractionLost: 0.09, timestamp: 1000 }
  let packetsReceived = 0
  peers.alice.connection.getStats = async () => new Map([
    ['feedback', feedback],
    ['local', { id: 'local', type: 'inbound-rtp', kind: 'audio', packetsReceived: packetsReceived += 60, packetsLost: 0 }],
    ['tx', { type: 'outbound-rtp', kind: 'video', qualityLimitationReason: 'none' }]
  ])
  const poll = async () => {
    t.mock.timers.tick(1500)
    await untilIdle()
    return media.shouldPauseTransfer('alice')
  }
  const bitrate = peer => peers[peer].sent.get('camera').senders[0].parameters.encodings[0].maxBitrate
  assert.equal(await poll(), true)
  assert.equal(await poll(), false, 'a stale report is not a second warning')
  assert.equal(bitrate('alice'), 3500000)
  for (let i = 0; i < 4; i++) {
    feedback.timestamp += 1500
    assert.equal(await poll(), true)
  }
  assert.equal(bitrate('alice'), 200000)
  assert.equal(bitrate('bob'), 3500000)
  feedback.fractionLost = 0
  feedback.jitter = 0.1
  feedback.timestamp += 1500
  assert.equal(await poll(), true)
  for (let i = 0; i < 10; i++) assert.equal(await poll(), false)
  assert.equal(bitrate('alice'), 3500000)
})

test('a compact camera request changes only that viewer and can be withdrawn', async t => {
  const { media, peers, profile } = environment(t)
  const wants = { camera: 'normal', screen: 'off' }
  profile('alice', 1, wants)
  profile('bob', 1, wants)
  await media.toggleCamera()
  await untilIdle()
  const sender = peers.alice.sent.get('camera').senders[0]
  const encoding = () => sender.getParameters().encodings[0]
  profile('alice', 2, { ...wants, compactCamera: true })
  await untilIdle()
  assert.deepEqual(encoding(), { maxBitrate: 800_000, maxFramerate: 24, scaleResolutionDownBy: 2.25 })
  assert.equal(peers.bob.sent.get('camera').senders[0].getParameters().encodings[0].scaleResolutionDownBy, 1)
  profile('alice', 3, wants)
  await untilIdle()
  assert.equal(encoding().scaleResolutionDownBy, 1)
})

test('active viewers resize existing encoders without replacing tracks or sending to observers', async t => {
  const { media, peers, admitted, profile } = environment(t)
  const wants = { camera: 'normal', screen: 'pinned' }
  profile('alice', 1, wants)
  profile('bob', 1, wants)
  await media.toggleCamera()
  await untilIdle()
  const sender = peers.alice.sent.get('camera').senders[0]
  const encoding = () => sender.getParameters().encodings[0]
  assert.equal(encoding().maxBitrate, 3_500_000)
  admitted.add('waiting')
  media.syncPeers()
  await untilIdle()
  assert.equal(encoding().maxBitrate, 3_500_000)
  profile('waiting', 1, wants)
  await untilIdle()
  assert.deepEqual(encoding(), { maxBitrate: 1_200_000, maxFramerate: 24, scaleResolutionDownBy: 1.5 })
  assert.equal(sender.getParameters().degradationPreference, 'maintain-resolution')
  await media.toggleScreen()
  await untilIdle()
  assert.equal(encoding().maxBitrate, 360_000)
  assert.equal(sender.getParameters().degradationPreference, 'balanced')
  assert.equal(peers.alice.sent.get('screen').senders[0].getParameters().encodings[0].maxFramerate, 12)
  await media.toggleScreen()
  await untilIdle()
  assert.equal(encoding().maxBitrate, 1_200_000)
  profile('waiting', 2, { ...wants, camera: 'off' })
  await untilIdle()
  assert.equal(encoding().maxBitrate, 3_500_000)
  assert.equal(peers.waiting.sent.size, 0)
  profile('waiting', 3, wants)
  await untilIdle()
  assert.equal(encoding().maxBitrate, 1_200_000)
  admitted.delete('waiting')
  media.syncPeers()
  await untilIdle()
  assert.equal(encoding().maxBitrate, 3_500_000)
  assert.equal(peers.alice.sent.get('camera').senders[0], sender)
  assert.equal(sender.track.readyState, 'live')
  assert.equal(sender.getParameters().degradationPreference, 'maintain-resolution')
})

test('a struggling viewer adapts using the existing poll and recovers with metrics hidden', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const { media, peers, admitted, profile } = environment(t)
  media.setVideoMetrics(false)
  admitted.add('waiting')
  media.syncPeers()
  for (const peerId of admitted) profile(peerId, 1, { camera: 'normal', screen: 'off' })
  await media.toggleCamera()
  await untilIdle()
  let reason = 'bandwidth'
  let reads = 0
  peers.bob.connection.getStats = async () => {
    reads++
    return new Map([['tx', { type: 'outbound-rtp', kind: 'video', qualityLimitationReason: reason }]])
  }
  const poll = async () => {
    t.mock.timers.tick(1500)
    await untilIdle()
  }
  const cap = peer => peer.sent.get('camera').senders[0].getParameters().encodings[0].maxBitrate
  await poll()
  assert.equal(cap(peers.bob), 1_200_000)
  await poll()
  assert.equal(cap(peers.bob), 800_000)
  assert.equal(cap(peers.alice), 1_200_000)
  reason = 'none'
  for (let i = 0; i < 4; i++) await poll()
  assert.equal(cap(peers.bob), 800_000)
  await poll()
  assert.equal(cap(peers.bob), 1_200_000)
  assert.equal(reads, 7)
})

test('revocation stops a target track even while publishing is in flight', async t => {
  let finishPublishing
  const publishing = new Promise(resolve => { finishPublishing = resolve })
  const { media, peers, admitted } = environment(t, {
    beforePublish: target => target === 'alice' ? publishing : undefined
  })
  await media.toggleMicrophone()
  await untilIdle()
  const pendingTrack = peers.alice.sent.get('audio').stream.getAudioTracks()[0]
  assert.equal(pendingTrack.enabled, false)

  admitted.delete('alice')
  media.syncPeers()
  assert.equal(pendingTrack.readyState, 'ended')
  finishPublishing()
  await untilIdle()
  assert.equal(peers.alice.sent.size, 0)
  assert.equal(peers.bob.sent.get('audio').stream.getAudioTracks()[0].enabled, true)
})

test('screen shares preserve the detail hint when copied to a sender', async t => {
  const { media, peers, profile } = environment(t)
  profile('alice', 1, { camera: 'normal', screen: 'normal' })
  await media.toggleScreen()
  await untilIdle()
  assert.equal(peers.alice.sent.get('screen').stream.getVideoTracks()[0].contentHint, 'detail')
})

test('screen audio stays off if the browser cannot exclude the meeting', async t => {
  const { media, peers, profile } = environment(t)
  profile('alice', 1, { camera: 'normal', screen: 'normal' })
  const notices = []
  media.addEventListener('notice', event => notices.push(event.detail))
  await media.toggleScreen({ audio: true })
  await untilIdle()
  assert.equal(media.getState().screenAudio, false)
  assert.equal(peers.alice.sent.get('screen').stream.getAudioTracks().length, 0)
  assert.equal(peers.alice.sent.get('screen').stream.getVideoTracks().length, 1)
  assert.match(notices[0], /could not exclude the call/)
})

test('an already-ended picker result never starts or leaves screen audio running alone', async t => {
  const { media, peers, profile } = environment(t)
  profile('alice', 1, { camera: 'off', screen: 'normal' })
  const video = new Track('video')
  const audio = new Track('audio', { restrictOwnAudio: true })
  video.stop()
  navigator.mediaDevices.getDisplayMedia = async () => new Stream([video, audio])
  assert.equal(await media.toggleScreen({ audio: true }), false)
  await untilIdle()
  assert.equal(audio.readyState, 'ended')
  assert.equal(media.getState().local.screen, null)
  assert.equal(peers.alice.sent.has('screen'), false)
})

test('resuming a screen share rechecks audio isolation without ending the display', async t => {
  const { media, peers, profile } = environment(t, { screenAudioSafe: true })
  profile('alice', 1, { camera: 'off', screen: 'normal' })
  for (const change of ['ended', 'restriction', 'unreadable']) {
    await media.toggleScreen({ audio: true })
    await untilIdle()
    const stream = media.getState().local.screen
    const video = stream.getVideoTracks()[0]
    const mic = stream.getAudioTracks()[0]
    const copy = peers.alice.sent.get('screen').stream.getAudioTracks()[0]
    if (change === 'ended') mic.stop()
    if (change === 'restriction') mic.settings.restrictOwnAudio = false
    if (change === 'unreadable') video.getCaptureHandle = () => { throw Error('Capture changed') }
    media.checkCapture()
    assert.equal(mic.readyState, 'ended')
    assert.equal(copy.readyState, 'ended')
    assert.equal(media.getState().screenAudio, false)
    assert.equal(video.readyState, 'live')
    await untilIdle()
    assert.equal(peers.alice.sent.get('screen').stream.getAudioTracks().length, 0)
    await media.toggleScreen()
  }
})

test('late additions cannot expand the camera, screen or microphone grant', async t => {
  const { media, peers, profile } = environment(t, { screenAudioSafe: true })
  await media.toggleScreen()
  await media.toggleCamera()
  await media.toggleMicrophone()
  const captures = media.getState().local
  const extra = {}
  for (const [kind, stream] of Object.entries(captures)) {
    extra[kind] = new Track(kind === 'audio' ? 'video' : 'audio', { restrictOwnAudio: true })
    stream.addTrack(extra[kind])
  }
  profile('bob', 1, { camera: 'normal', screen: 'normal' })
  await untilIdle()
  for (const [kind, stream] of Object.entries(captures)) {
    const sending = peers.bob.sent.get(kind).stream.getTracks()
    assert.equal(sending.length, 1)
    assert.equal(sending[0].kind, kind === 'audio' ? 'audio' : 'video')
    stream.dispatchEvent(new Event('addtrack'))
    assert.equal(extra[kind].readyState, 'ended')
    assert.equal(stream.getTracks().length, 1)
  }
  media.releaseCapture()
  for (const stream of Object.values(captures)) assert.equal(getEventListeners(stream, 'addtrack').length, 0)
})

test('a running share can always stop and releases listeners on all its tracks', async t => {
  const { media, peers, profile } = environment(t, { screenAudioSafe: true })
  profile('alice', 1, { camera: 'off', screen: 'normal' })
  await media.toggleScreen({ audio: true })
  await untilIdle()
  const stream = media.getState().local.screen
  const tracks = [...stream.getTracks(), ...peers.alice.sent.get('screen').stream.getTracks()]
  delete navigator.mediaDevices.getDisplayMedia
  await media.toggleScreen()
  assert.equal(media.getState().local.screen, null)
  assert.ok(tracks.every(track => track.readyState === 'ended'))
  for (const track of tracks) for (const event of ['capturehandlechange', 'configurationchange', 'ended', 'mute', 'unmute']) {
    assert.equal(getEventListeners(track, event).length, 0, event)
  }
})

test('removing the captured screen track without an ended event revokes its audio and peer clones', async t => {
  const { media, peers, profile } = environment(t, { screenAudioSafe: true })
  profile('alice', 1, { camera: 'off', screen: 'normal' })
  await media.toggleScreen({ audio: true })
  await untilIdle()
  const stream = media.getState().local.screen
  const copies = peers.alice.sent.get('screen').stream.getTracks()
  const original = stream.getTracks()
  stream.removeTrack(stream.getVideoTracks()[0])
  assert.equal(media.getState().local.screen, null)
  assert.ok([...original, ...copies].every(track => track.readyState === 'ended'))
  assert.equal(peers.alice.sent.has('screen'), false)
})

test('detaching only screen audio immediately stops it and keeps sharing the display', async t => {
  const { media, peers, profile } = environment(t, { screenAudioSafe: true })
  profile('alice', 1, { camera: 'off', screen: 'normal' })
  await media.toggleScreen({ audio: true })
  await untilIdle()
  const stream = media.getState().local.screen
  const audio = stream.getAudioTracks()[0]
  const copy = peers.alice.sent.get('screen').stream.getAudioTracks()[0]
  stream.removeTrack(audio)
  assert.equal(audio.readyState, 'ended')
  assert.equal(copy.readyState, 'ended')
  await untilIdle()
  assert.equal(media.getState().local.screen, stream)
  const outgoing = peers.alice.sent.get('screen').stream
  assert.equal(outgoing.getAudioTracks().length, 0)
  assert.equal(outgoing.getVideoTracks()[0].readyState, 'live')
})

test('the user can see only active authenticated streams and controls their own mic', async t => {
  const { media, peers, admitted, profile, receiveStream, session } = environment(t)
  const stream = new Stream([new Track('video')])
  const metadata = { kind: 'camera', source: stream.id, sessionId: session.id }
  receiveStream(stream, { peerId: 'waiting', metadata })
  assert.equal(media.getState().remote.has('waiting'), false)
  admitted.add('waiting')
  media.syncPeers()
  profile('waiting', 1, { camera: 'normal', screen: 'normal' }, { audio: null, camera: stream.id, screen: null })
  assert.equal(media.getState().remote.get('waiting').camera.stream, stream)
  receiveStream(stream, { peerId: 'alice', metadata })
  assert.equal(media.getState().remote.get('alice').camera, undefined)
  profile('alice', 1, { camera: 'normal', screen: 'normal' }, { audio: null, camera: stream.id, screen: null })
  assert.equal(media.getState().remote.get('alice').camera.stream, stream)
  media.setReceiving('camera', false)
  assert.equal(media.getState().remote.get('alice').camera, undefined)

  await media.toggleMicrophone()
  await media.toggleCamera()
  await media.setMusicMode(true)
  await untilIdle()
  assert.equal(media.getState().local.camera, null)
  assert.equal(media.getState().actualProcessing.echoCancellation, false)
  const mic = peers.alice.sent.get('audio').stream.getAudioTracks()[0]
  media.applyRoomMute()
  assert.equal(mic.readyState, 'ended')
  assert.equal(media.getState().local.audio, null)
  await media.toggleMicrophone()
  await untilIdle()
  assert.equal(peers.alice.sent.get('audio').stream.getAudioTracks()[0].enabled, true)
})

test('hiding one incoming camera takes priority over layout requests without disrupting audio or screens', t => {
  const { media, profile, session, receiveStream, statusMessages } = environment(t)
  const tracks = { camera: new Stream([new Track('video')]), screen: new Stream([new Track('video'), new Track('audio')]), audio: new Stream([new Track('audio')]) }
  const sources = Object.fromEntries(Object.entries(tracks).map(([kind, stream]) => [kind, stream.id]))
  const profileOf = peerId => statusMessages.findLast(item => item.target === peerId).data.wants
  for (const peerId of ['alice', 'bob']) {
    for (const [kind, stream] of Object.entries(tracks)) {
      receiveStream(stream, { peerId, metadata: { sessionId: session.id, kind, source: stream.id } })
    }
    profile(peerId, 1, { camera: 'normal', screen: 'normal' }, sources)
  }
  const before = statusMessages.length
  media.setPeerCamera('waiting', false)
  media.setPeerCamera('alice', false)
  media.setPeerCamera('alice', false)
  media.setTileQuality('alice', 'pinned', 'normal')
  assert.equal(statusMessages.length, before + 1)
  assert.deepEqual(profileOf('alice'), { camera: 'off', screen: 'normal' })
  const state = media.getState()
  assert.deepEqual([...state.hiddenCameras], ['alice'])
  assert.equal(state.remote.get('alice').camera, undefined)
  assert.equal(state.remote.get('alice').screen.stream, tracks.screen)
  assert.equal(state.remote.get('alice').audio.stream, tracks.audio)
  assert.equal(state.remote.get('bob').camera.stream, tracks.camera)
  media.setReceiving('camera', false)
  media.setReceiving('camera', true)
  assert.equal(profileOf('alice').camera, 'off')
  assert.equal(profileOf('bob').camera, 'normal')
  media.setPeerCamera('alice', true)
  assert.equal(profileOf('alice').camera, 'pinned')
  assert.equal(media.getState().remote.get('alice').camera.stream, tracks.camera)
})

test('a hidden camera stays off across an authenticated reconnect in this session', t => {
  const { media, admitted, statusMessages } = environment(t, {
    getParticipantId: peerId => peerId === 'waiting' ? 'alice' : peerId
  })
  media.setPeerCamera('alice', false)
  admitted.delete('alice')
  admitted.add('waiting')
  media.syncPeers()
  assert.deepEqual([...media.getState().hiddenCameras], ['waiting'])
  assert.equal(statusMessages.findLast(({ target }) => target === 'waiting').data.wants.camera, 'off')
})

test('microphone status follows publication and device mute independently of screen audio', async t => {
  const { media, peers, statusMessages, profile, session } = environment(t, { screenAudioSafe: true })
  const wants = { camera: 'normal', screen: 'normal' }
  assert.equal(media.getState().localMicrophoneOn, false)
  profile('alice', 1, wants, { audio: null, camera: null, screen: 'screen-with-audio' })
  assert.equal(media.getState().remote.get('alice').microphoneOn, false)
  const sources = { audio: 'microphone', camera: null, screen: 'screen-with-audio' }
  profile('alice', 2, wants, sources)
  assert.equal(media.getState().remote.get('alice').microphoneOn, true)
  profile('alice', 3, wants, sources, session.id, false)
  assert.equal(media.getState().remote.get('alice').microphoneOn, false)
  profile('alice', 4, wants, sources, session.id, true)
  assert.equal(media.getState().remote.get('alice').microphoneOn, true)

  await media.toggleScreen({ audio: true })
  assert.equal(media.getState().localMicrophoneOn, false)
  await media.toggleMicrophone()
  await untilIdle()
  const original = media.getState().local.audio.getAudioTracks()[0]
  const publication = peers.alice.sent.get('audio').stream
  const announced = () => statusMessages.findLast(({ target }) => target === 'alice').data
  assert.equal(media.getState().localMicrophoneOn, true)
  assert.equal(announced().microphoneOn, true)
  original.mute(true)
  assert.equal(media.getState().localMicrophoneOn, false)
  assert.equal(announced().microphoneOn, false)
  assert.equal(announced().sources.audio, publication.id)
  original.mute(false)
  assert.equal(media.getState().localMicrophoneOn, true)
  assert.equal(announced().microphoneOn, true)
  media.applyRoomMute()
  assert.equal(media.getState().localMicrophoneOn, false)
  assert.equal(announced().sources.audio, null)
})

test('unplugging a chosen headset releases the microphone and waits for an explicit retry', async t => {
  const captures = []
  const { media } = environment(t, { getUserMedia: async options => {
    const deviceId = options.audio.deviceId?.exact ?? 'system'
    captures.push(deviceId)
    return new Stream([new Track('audio', { deviceId })])
  } })
  await media.setInputDevice('audio', 'headset')
  await media.toggleMicrophone()
  media.getState().local.audio.getAudioTracks()[0].endFromDevice()
  assert.deepEqual(captures, ['headset'])
  assert.equal(media.getState().local.audio, null)
  assert.match(media.getState().microphoneError, /default microphone/)
  await media.toggleMicrophone()
  assert.deepEqual(captures, ['headset', 'system'])
  assert.equal(media.getState().microphoneError, null)
})

test('choosing idle inputs makes no capture request and constrains only the requested kind on start', async t => {
  const requests = []
  const { media, statusMessages } = environment(t, { getUserMedia: async options => {
    requests.push(options)
    const deviceId = (options.video || options.audio).deviceId?.exact ?? 'automatic'
    return new Stream([new Track(options.video ? 'video' : 'audio', { deviceId })])
  } })
  assert.equal(await media.setInputDevice('screen', 'display'), false)
  assert.equal(await media.setInputDevice('audio', null), false)
  assert.equal(await media.setInputDevice('audio', 'private-mic'), true)
  assert.equal(await media.setInputDevice('camera', 'private-camera'), true)
  const selected = { audio: 'private-mic', camera: 'private-camera' }
  assert.deepEqual(media.getState().inputDevices, selected)
  assert.deepEqual(media.getState().activeInputDevices, { audio: '', camera: '' })
  assert.equal(requests.length, 0)
  await media.toggleMicrophone()
  await media.toggleCamera()
  assert.equal(requests[0].video, false)
  assert.deepEqual(requests[0].audio.deviceId, { exact: selected.audio })
  assert.equal(requests[1].audio, false)
  assert.deepEqual(requests[1].video.deviceId, { exact: selected.camera })
  assert.deepEqual(media.getState().activeInputDevices, selected)
  assert.equal(await media.setInputDevice('camera', selected.camera), true)
  media.applyRoomMute()
  assert.equal(await media.setInputDevice('audio', ''), true)
  assert.equal(media.getState().localMicrophoneOn, false)
  assert.equal(requests.length, 2)
  await media.toggleMicrophone()
  assert.equal(requests[2].audio.deviceId, undefined)
  assert.equal(media.getState().activeInputDevices.audio, 'automatic')
  await untilIdle()
  assert.doesNotMatch(JSON.stringify(statusMessages), /private-mic|private-camera/)
})

test('a live mic switch preserves music settings and the push-to-talk release stops the new tracks', async t => {
  const requests = []
  const { media, peers } = environment(t, { getUserMedia: async ({ audio }) => {
    requests.push(audio)
    return new Stream([new Track('audio', { deviceId: audio.deviceId?.exact ?? 'first' })])
  } })
  await media.setMusicMode(true)
  await media.setProcessing('echoCancellation', true)
  await media.startPushToTalk()
  await untilIdle()
  const sent = () => peers.alice.sent.get('audio').senders[0].track
  const local = () => media.getState().local.audio.getAudioTracks()[0]
  const previous = [local(), sent()]
  const publication = peers.alice.sent.get('audio')
  assert.equal(await media.setInputDevice('audio', 'second'), true)
  await untilIdle()
  assert.ok(previous.every(track => track.readyState === 'ended'))
  assert.equal(media.getState().pushToTalkActive, true)
  assert.deepEqual(requests[1], { ...requests[0], deviceId: { exact: 'second' } })
  assert.equal(requests[1].echoCancellation, true)
  assert.equal(requests[1].noiseSuppression, false)
  const current = [local(), sent()]
  assert.equal(peers.alice.sent.get('audio'), publication)
  assert.ok(current.every(track => track.getSettings().deviceId === 'second' && track.contentHint === 'music'))
  media.stopPushToTalk()
  assert.ok(current.every(track => track.readyState === 'ended'))
  assert.equal(media.getState().localMicrophoneOn, false)
})

test('a delayed microphone replacement cannot undo a mute or a later microphone request', async t => {
  const ready = Promise.withResolvers()
  const { media, peers } = environment(t, { getUserMedia: async ({ audio }) =>
    audio.deviceId ? ready.promise : new Stream([new Track('audio', { deviceId: 'first' })])
  })
  await media.toggleMicrophone()
  const change = media.setInputDevice('audio', 'pending')
  assert.equal(media.getState().pending.has('audio'), true)
  assert.equal(media.getState().localMicrophoneOn, true)
  assert.equal(await media.setInputDevice('audio', 'third'), false)
  media.applyRoomMute()
  assert.equal(media.getState().pending.has('audio'), false)
  assert.equal(media.getState().local.audio, null)
  await media.toggleMicrophone()
  await untilIdle()
  const current = peers.alice.sent.get('audio')
  const late = new Track('audio', { deviceId: 'pending' })
  ready.resolve(new Stream([late]))
  assert.equal(await change, false)
  assert.equal(late.readyState, 'ended')
  assert.equal(media.getState().inputDevices.audio, '')
  assert.equal(peers.alice.sent.get('audio'), current)
})

for (const kind of ['audio', 'camera']) {
  test('unplugging the old ' + kind + ' during an explicit switch keeps only the requested replacement', async t => {
    const device = kind === 'audio' ? 'audio' : 'video'
    const previous = new Track(device, { deviceId: 'first' })
    const next = new Track(device, { deviceId: 'second' })
    const gate = Promise.withResolvers()
    const { media, peers, profile } = environment(t, { getUserMedia: async options =>
      options[device].deviceId ? gate.promise : new Stream([previous])
    })
    profile('alice', 1, { camera: 'normal', screen: 'off' })
    if (kind === 'audio') await media.toggleMicrophone()
    else await media.toggleCamera()
    await untilIdle()
    const clone = peers.alice.sent.get(kind).senders[0].track
    const change = media.setInputDevice(kind, 'second')
    previous.endFromDevice()
    assert.equal(clone.readyState, 'ended')
    assert.equal(media.getState().local[kind], null)
    assert.ok(media.getState().pending.has(kind))
    gate.resolve(new Stream([next]))
    assert.ok(await change)
    await untilIdle()
    const sent = peers.alice.sent.get(kind).senders[0].track
    assert.ok(sent.enabled && sent.readyState === 'live')
    assert.equal(sent.getSettings().deviceId, 'second')
    for (const event of ['mute', 'unmute', 'ended']) assert.equal(getEventListeners(previous, event).length, 0)
    media.releaseCapture()
    assert.ok([next, sent].every(track => track.readyState === 'ended'))
    for (const event of ['mute', 'unmute', 'ended']) assert.equal(getEventListeners(next, event).length, 0)
  })
}

test('releasing push-to-talk after unplugging a mic cancels even an explicit pending switch', async t => {
  const gate = Promise.withResolvers()
  const first = new Track('audio')
  const second = new Track('audio', { deviceId: 'second' })
  const { media, peers } = environment(t, { getUserMedia: async ({ audio }) =>
    audio.deviceId ? gate.promise : new Stream([first])
  })
  await media.startPushToTalk()
  const change = media.setInputDevice('audio', 'second')
  first.endFromDevice()
  assert.ok(media.getState().pushToTalkActive)
  media.stopPushToTalk()
  gate.resolve(new Stream([second]))
  assert.equal(await change, false)
  assert.equal(second.readyState, 'ended')
  assert.equal(media.getState().pushToTalkActive, false)
  assert.equal(peers.alice.sent.has('audio'), false)
})

test('push-to-talk leaves the regular microphone toggle in control of its own capture', async t => {
  const { media } = environment(t)
  const opening = media.toggleMicrophone()
  assert.equal(await media.startPushToTalk(), false)
  assert.equal(await opening, true)
  const regular = media.getState().local.audio

  assert.equal(await media.startPushToTalk(), false)
  media.stopPushToTalk()
  assert.equal(media.getState().pushToTalkActive, false)
  assert.equal(media.getState().local.audio, regular)
  assert.equal(await media.toggleMicrophone(), false)

  assert.equal(await media.startPushToTalk(), true)
  assert.equal(await media.toggleMicrophone(), false)
  media.stopPushToTalk()
  assert.equal(media.getState().local.audio, null)
  assert.equal(media.getState().pushToTalkActive, false)
})

test('releasing push-to-talk stops local and outgoing tracks even during publication', async t => {
  let allowPublication
  const publication = new Promise(resolve => { allowPublication = resolve })
  const { media, peers } = environment(t, { beforePublish: () => publication })
  assert.equal(await media.startPushToTalk(), true)
  const original = media.getState().local.audio.getAudioTracks()[0]
  const copies = ['alice', 'bob'].map(peerId => peers[peerId].sent.get('audio').stream.getAudioTracks()[0])
  assert.equal(await media.startPushToTalk(), false)
  assert.equal(media.getState().pushToTalkActive, true)

  media.stopPushToTalk()
  assert.equal(media.getState().pushToTalkActive, false)
  assert.equal(media.getState().localMicrophoneOn, false)
  assert.ok([original, ...copies].every(track => track.readyState === 'ended'))
  allowPublication()
  await untilIdle()
  assert.ok(copies.every(track => !track.enabled))
  assert.ok(['alice', 'bob'].every(peerId => !peers[peerId].sent.has('audio')))
})

test('a released permission request cannot activate or cancel a later push-to-talk hold', async t => {
  const requested = []
  const { media, peers } = environment(t, { getUserMedia: () => new Promise(resolve => { requested.push(resolve) }) })
  const abandoned = media.startPushToTalk()
  assert.equal(media.getState().pushToTalkActive, true)
  assert.equal(media.getState().pending.has('audio'), true)
  media.stopPushToTalk()
  assert.equal(media.getState().pending.has('audio'), false)
  const current = media.startPushToTalk()
  const live = new Track('audio')
  requested[1](new Stream([live]))
  assert.equal(await current, true)
  await untilIdle()
  const outgoing = peers.alice.sent.get('audio').stream.getAudioTracks()[0]
  assert.equal(outgoing.enabled, true)

  const late = new Track('audio')
  requested[0](new Stream([late]))
  assert.equal(await abandoned, false)
  assert.equal(late.readyState, 'ended')
  assert.equal(media.getState().pushToTalkActive, true)
  assert.equal(media.getState().local.audio.getAudioTracks()[0], live)

  media.applyRoomMute()
  assert.equal(media.getState().pushToTalkActive, false)
  assert.equal(live.readyState, 'ended')
  assert.equal(outgoing.readyState, 'ended')
})

test('a push-to-talk permission failure clears the hold and allows a retry', async t => {
  let shouldDeny = true
  const { media } = environment(t, { getUserMedia: async () => {
    if (shouldDeny) throw new DOMException('Permission denied', 'NotAllowedError')
    return new Stream([new Track('audio')])
  } })
  const notices = []
  media.addEventListener('notice', ({ detail }) => notices.push(detail))
  assert.equal(await media.startPushToTalk(), false)
  assert.equal(media.getState().pushToTalkActive, false)
  assert.equal(media.getState().pending.has('audio'), false)
  assert.match(notices[0], /microphone access is blocked.*permissions/i)

  shouldDeny = false
  assert.equal(await media.startPushToTalk(), true)
  const track = media.getState().local.audio.getAudioTracks()[0]
  track.endFromDevice()
  assert.equal(media.getState().pushToTalkActive, false)
  assert.equal(media.getState().local.audio, null)
})

test('a still-connected peer must advertise streams and preferences for the new session', async t => {
  const { media, peers, session, profile, receiveStream, statusMessages } = environment(t)
  const old = session.id
  const wants = { camera: 'pinned', screen: 'normal' }
  const previousVideo = new Stream([new Track('video')])
  profile('alice', 1, wants, { audio: null, camera: previousVideo.id, screen: null })
  receiveStream(previousVideo, { peerId: 'alice', metadata: { sessionId: old, kind: 'camera', source: previousVideo.id } })
  await media.toggleCamera()
  await untilIdle()
  const oldOutgoing = peers.alice.sent.get('camera')
  assert.equal(oldOutgoing.metadata.sessionId, old)
  assert.equal(media.getState().remote.get('alice').camera.stream, previousVideo)
  media.setPeerCamera('alice', false)

  session.id = 'session-two'
  assert.equal(media.getState().remote.has('alice'), false)
  media.syncPeers()
  await untilIdle()
  assert.equal(oldOutgoing.stream.getVideoTracks()[0].readyState, 'ended')
  assert.equal(peers.alice.sent.has('camera'), false)
  assert.equal(media.getState().hiddenCameras.has('alice'), false)
  assert.ok(statusMessages.slice(-2).every(item => item.data.sessionId === session.id))

  profile('alice', 1000, wants, { audio: null, camera: previousVideo.id, screen: null }, old)
  await untilIdle()
  assert.equal(peers.alice.sent.has('camera'), false)
  assert.equal(media.getState().remote.get('alice').camera, undefined)

  const currentVideo = new Stream([new Track('video')])
  profile('alice', 1, wants, { audio: null, camera: currentVideo.id, screen: null })
  receiveStream(currentVideo, { peerId: 'alice', metadata: { sessionId: old, kind: 'camera', source: currentVideo.id } })
  assert.equal(media.getState().remote.get('alice').camera, undefined)
  receiveStream(currentVideo, { peerId: 'alice', metadata: { sessionId: session.id, kind: 'camera', source: currentVideo.id } })
  await untilIdle()
  assert.equal(media.getState().remote.get('alice').camera.stream, currentVideo)
  assert.equal(peers.alice.sent.get('camera').metadata.sessionId, session.id)
})

test('prejoin capture publishes only after a valid current session exists', async t => {
  const { media, peers, session, statusMessages } = environment(t, { initialSessionId: null })
  await media.toggleMicrophone()
  await untilIdle()
  assert.equal(peers.alice.sent.size, 0)
  assert.equal(statusMessages.length, 0)

  session.id = 'active-session'
  media.syncPeers()
  await untilIdle()
  assert.equal(peers.alice.sent.get('audio').metadata.sessionId, session.id)
  session.id = null
  media.syncPeers()
  assert.equal(peers.alice.sent.size, 0)
})

test('a connected peer can receive new preferences after local admission is restored', async t => {
  const { media, admitted, statusMessages } = environment(t)
  media.setTileQuality('alice', 'pinned', 'normal')
  media.setTileQuality('alice', 'thumbnail', 'normal')
  const before = statusMessages.filter(item => item.target === 'alice').at(-1).data.sequence

  admitted.delete('alice')
  media.syncPeers()
  admitted.add('alice')
  media.syncPeers()
  const after = statusMessages.filter(item => item.target === 'alice').at(-1).data.sequence

  assert.ok(after > before, 'the remote peer still holds the previous sequence watermark')
})

test('losing admission during negotiation cannot strand a stopped sender on readmission', async t => {
  const gate = Promise.withResolvers()
  const { media, peers, admitted, statusMessages } = environment(t, {
    beforePublish: target => target === 'alice' ? gate.promise : undefined
  })
  await media.toggleMicrophone()
  await untilIdle()
  const abandoned = peers.alice.sent.get('audio').senders[0].track
  const stable = peers.bob.sent.get('audio')
  admitted.delete('alice')
  gate.resolve()
  await untilIdle()
  assert.equal(abandoned.readyState, 'ended')
  // Transport and membership events may be batched into one later sync.
  admitted.add('alice')
  media.syncPeers()
  await untilIdle()
  const restored = peers.alice.sent.get('audio')
  assert.ok(restored?.senders[0].track.enabled)
  assert.equal(restored.senders[0].track.readyState, 'live')
  assert.equal(statusMessages.findLast(({ target }) => target === 'alice').data.sources.audio, restored.stream.id)
  assert.equal(peers.bob.sent.get('audio'), stable)
})

test('a pending device handoff revokes all other media when admission expires', async t => {
  const gate = Promise.withResolvers()
  const { media, peers, admitted, profile } = environment(t, {
    beforeReplace: target => target === 'alice' ? gate.promise : undefined
  })
  profile('alice', 1, { camera: 'normal', screen: 'off' })
  await media.toggleCamera()
  await media.toggleMicrophone()
  await untilIdle()
  const camera = peers.alice.sent.get('camera').senders[0].track
  await media.setInputDevice('audio', 'second')
  await untilIdle()
  const mic = peers.alice.sent.get('audio').stream.getAudioTracks()[0]
  admitted.delete('alice')
  gate.resolve()
  await untilIdle()
  assert.ok([mic, camera].every(track => track.readyState === 'ended'))
  assert.equal(peers.alice.sent.size, 0)
  assert.equal(peers.bob.sent.get('audio').senders[0].track.readyState, 'live')
})

test('a late camera stream event cannot replace the currently advertised camera', async t => {
  const { media, session, profile, receiveStream } = environment(t)
  const previous = new Stream([new Track('video')])
  const camera = new Stream([new Track('video')])
  const wants = { camera: 'normal', screen: 'normal' }
  const source = stream => ({ audio: null, camera: stream.id, screen: null })
  const announce = stream => receiveStream(stream, { peerId: 'alice', metadata: { kind: 'camera', sessionId: session.id, source: stream.id } })
  profile('alice', 1, wants, source(previous))
  announce(previous)
  announce(camera)
  profile('alice', 2, wants, source(camera))
  assert.equal(media.getState().remote.get('alice').camera.stream, camera)

  announce(previous)
  assert.equal(media.getState().remote.get('alice').camera.stream, camera)
})

test('repeat media profiles still answer requests without replaying unchanged streams', async t => {
  const { media, admitted, profile, receiveStream, session, statusMessages } = environment(t)
  const camera = new Stream([new Track('video')])
  const wants = { camera: 'normal', screen: 'normal' }
  const sources = { audio: null, camera: camera.id, screen: null }
  receiveStream(camera, { peerId: 'alice', metadata: { sessionId: session.id, kind: 'camera', source: camera.id } })
  profile('alice', 1, wants, sources)
  await untilIdle()
  const sent = statusMessages.length
  let changes = 0
  media.addEventListener('change', () => changes++)
  profile('alice', 2, wants, sources)
  profile('alice', 4, wants, sources, session.id, undefined, true)
  profile('alice', 3, wants, { ...sources, camera: null })
  assert.equal(statusMessages.length, sent + 1)
  assert.equal(statusMessages.at(-1).target, 'alice')
  assert.equal(changes, 0)
  admitted.add('waiting')
  media.syncPeers()
  assert.equal(changes, 1, 'only announce the newly admitted peer')
  assert.equal(media.getState().remote.get('alice').camera.stream, camera)
})

test('remote track removal and end refresh active tiles without relying on statistics', t => {
  const { media, admitted, profile, receiveStream, session } = environment(t)
  const camera = new Stream([new Track('video')])
  const audio = new Stream([new Track('audio')])
  media.setVideoMetrics(false)
  for (const [kind, stream] of Object.entries({ camera, audio })) {
    receiveStream(stream, { peerId: 'alice', metadata: { sessionId: session.id, kind, source: stream.id } })
  }
  profile('alice', 1, { camera: 'normal', screen: 'normal' }, { audio: audio.id, camera: camera.id, screen: null })
  const updates = []
  media.addEventListener('change', () => updates.push(media.getState().remote.get('alice')))
  const video = camera.getVideoTracks()[0]
  camera.removeTrack(video)
  assert.equal(updates.length, 1)
  assert.equal(updates[0].camera, undefined)
  assert.equal(updates[0].microphoneOn, true)
  audio.getAudioTracks()[0].endFromDevice()
  assert.equal(updates[1].microphoneOn, false)
  admitted.delete('alice')
  media.syncPeers()
  video.endFromDevice()
  assert.equal(updates.length, 3, 'retired streams no longer drive the display')
})

test('a remote mic follows receiver mute, resumed tracks and removal from the call', t => {
  const { media, admitted, profile, receiveStream, session } = environment(t)
  const first = new Track('audio')
  const second = new Track('audio')
  const stream = new Stream([first])
  receiveStream(stream, { peerId: 'alice', metadata: { kind: 'audio', sessionId: session.id, source: stream.id } })
  profile('alice', 1, { camera: 'off', screen: 'off' }, { audio: stream.id, camera: null, screen: null })
  const updates = []
  media.addEventListener('change', () => updates.push(media.getState().remote.get('alice')?.microphoneOn))
  first.mute(true)
  first.mute(false)
  stream.removeTrack(first)
  stream.addTrack(second)
  stream.dispatchEvent(new Event('addtrack'))
  first.endFromDevice()
  second.mute(true)
  second.mute(false)
  assert.deepEqual(updates, [false, true, false, true, false, true])
  admitted.delete('alice')
  media.syncPeers()
  second.endFromDevice()
  assert.equal(updates.length, 7)
  for (const track of [first, second]) for (const event of ['mute', 'unmute', 'ended']) {
    assert.equal(getEventListeners(track, event).length, 0)
  }
})

test('a rejected sender replacement republishes only for that viewer', async t => {
  const { media, profile, peers } = environment(t, {
    beforeReplace: peer => {
      if (peer === 'bob') throw new DOMException('Requires renegotiation', 'InvalidModificationError')
    }
  })
  for (const peer of ['alice', 'bob']) profile(peer, 1, { camera: 'normal', screen: 'off' })
  await media.toggleCamera()
  await untilIdle()
  const first = peers.alice.sent.get('camera')
  const second = peers.bob.sent.get('camera')
  const previous = [first.senders[0].track, second.senders[0].track]
  assert.equal(await media.setInputDevice('camera', 'next'), true)
  await untilIdle()
  assert.equal(peers.alice.sent.get('camera'), first)
  assert.notEqual(peers.bob.sent.get('camera'), second)
  assert.ok(previous.every(track => track.readyState === 'ended'))
  assert.ok([first, peers.bob.sent.get('camera')].every(p => p.senders[0].track.enabled))
})

test('revocation and switching on blur revoke even pending replacement clones', async t => {
  const gate = Promise.withResolvers()
  const pending = new Map()
  const { media, profile, peers, admitted } = environment(t, {
    beforeReplace(peer, clone) {
      pending.set(peer, clone)
      return gate.promise
    },
    backgroundEffect: async () => {
      const track = new Track('video', { processed: true })
      return { track, backend: 'longpipe-webgl', stop: () => track.stop() }
    }
  })
  for (const peer of ['alice', 'bob']) profile(peer, 1, { camera: 'normal', screen: 'off' })
  await media.toggleCamera()
  await untilIdle()
  await media.setInputDevice('camera', 'next')
  await untilIdle()
  assert.equal(pending.size, 2)
  assert.ok([...pending.values()].every(track => !track.enabled))
  admitted.delete('alice')
  media.syncPeers()
  assert.equal(pending.get('alice').readyState, 'ended')
  await media.setBackground({ mode: 'blur' })
  assert.equal(pending.get('bob').readyState, 'ended')
  const revoked = [...pending.values()]
  gate.resolve()
  await untilIdle()
  assert.ok(revoked.every(track => !track.enabled && track.readyState === 'ended'))
  assert.ok(peers.bob.sent.get('camera').senders[0].track.getSettings().processed)
  assert.equal(peers.alice.sent.size, 0)
})

test('a failed desktop camera switch keeps the original source and never publishes a substituted device', async t => {
  const fallback = new Track('video', { deviceId: 'different' })
  const original = new Track('video', { deviceId: 'first' })
  const requests = []
  const { media, profile, peers } = environment(t, { getUserMedia: async ({ video }) => {
    requests.push(video)
    if (video.deviceId?.exact === 'denied') throw new DOMException('Blocked', 'NotAllowedError')
    return new Stream([video.deviceId ? fallback : original])
  } })
  profile('alice', 1, { camera: 'normal', screen: 'off' })
  await media.toggleCamera()
  await untilIdle()
  const published = peers.alice.sent.get('camera')
  assert.equal(await media.setInputDevice('camera', 'first'), true)
  assert.equal(requests.length, 1)
  assert.equal(await media.setInputDevice('camera', 'denied'), false)
  assert.equal(await media.setInputDevice('camera', 'missing'), false)
  assert.equal(fallback.readyState, 'ended')
  assert.equal(original.readyState, 'live')
  assert.equal(media.getState().inputDevices.camera, 'first')
  assert.equal(media.getState().cameraError, null)
  assert.equal(peers.alice.sent.get('camera'), published)
})

test('a mobile camera switch frees the old hardware and retries only the chosen camera', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const front = new Track('video', { deviceId: 'front' })
  const back = new Track('video', { deviceId: 'back' })
  const requests = []
  const { media, profile, peers } = environment(t, { mobile: true, getUserMedia: async ({ video }) => {
    requests.push(video)
    if (requests.length === 1) return new Stream([front])
    if (requests.length === 2) throw new DOMException('Still releasing', 'NotReadableError')
    return new Stream([back])
  } })
  profile('alice', 1, { camera: 'normal', screen: 'off' })
  await media.toggleCamera()
  await untilIdle()
  const copy = peers.alice.sent.get('camera').senders[0].track
  const change = media.setInputDevice('camera', 'back')
  await untilIdle()
  assert.equal(front.readyState, 'ended')
  assert.equal(copy.readyState, 'ended')
  assert.equal(media.getState().pending.has('camera'), true)
  t.mock.timers.tick(400)
  assert.equal(await change, true)
  assert.deepEqual(requests.slice(1).map(r => r.deviceId), [{ exact: 'back' }, { exact: 'back' }])
  assert.equal(requests[2].height.ideal, 480)
  assert.equal(media.getState().activeInputDevices.camera, 'back')
  await untilIdle()
  assert.equal(peers.alice.sent.get('camera').senders[0].track.getSettings().deviceId, 'back')
})

test('a failed phone camera switch releases retained senders after retiring the old camera', async t => {
  const { media, profile, peers } = environment(t, { mobile: true, getUserMedia: async ({ video }) => {
    if (video.deviceId) throw new DOMException('No rear camera', 'NotFoundError')
    return new Stream([new Track('video', { deviceId: 'front' })])
  } })
  profile('alice', 1, { camera: 'normal', screen: 'off' })
  await media.toggleCamera()
  await untilIdle()
  assert.equal(await media.setInputDevice('camera', 'back'), false)
  assert.equal(peers.alice.sent.has('camera'), false)
  assert.equal(media.getState().cameraOn, false)
})

test('only absent or explicitly uninterested camera viewers permit preview pacing', async t => {
  visibility(t, true)
  let previewOnly
  const publications = []
  const { media, admitted, profile, peers } = environment(t, {
    beforePublish(target, metadata) {
      if (metadata.kind === 'camera') publications.push(previewOnly)
    },
    backgroundEffect: async () => {
      const track = new Track('video', { processed: true, height: 720, width: 1280 })
      return { track, backend: 'longpipe-webgl', stop: () => track.stop(),
        setPreviewOnly(value) { previewOnly = value } }
    },
  })
  admitted.clear()
  media.syncPeers()
  await media.setBackground({ mode: 'blur' })
  await media.toggleCamera()
  await untilIdle()
  assert.equal(previewOnly, true)
  admitted.add('alice')
  media.syncPeers()
  assert.equal(previewOnly, false, 'an unknown viewer needs live cadence')
  const request = (n, camera) => profile('alice', n, { camera, screen: 'off' })
  request(1, 'off')
  assert.equal(previewOnly, true)
  request(2, 'thumbnail')
  await untilIdle()
  assert.deepEqual(publications, [false])
  const sent = peers.alice.sent.get('camera').stream.getVideoTracks()[0]
  assert.equal(sent.enabled, true)
  request(3, 'off')
  assert.equal(sent.readyState, 'ended')
  assert.equal(previewOnly, true)
  request(4, 'pinned')
  await untilIdle()
  assert.deepEqual(publications, [false, false])
  admitted.clear()
  media.syncPeers()
  assert.equal(previewOnly, true)
})

test('processing requires agreement from every camera viewer and an unexpanded self view to shrink', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const sizes = []
  const { media, peers, profile, admitted } = environment(t, {
    backgroundEffect: async (input, settings) => {
      sizes.push(settings.viewHeight)
      const track = new Track('video', { processed: true, height: 480, width: 854 })
      return { track, backend: 'longpipe-webgl', stop: () => track.stop(), setViewHeight: value => sizes.push(value) }
    }
  })
  media.setPreviewDemand('thumbnail')
  admitted.add('waiting')
  media.syncPeers()
  const request = (peer, n, camera) => profile(peer, n, { camera, screen: 'off' })
  request('alice', 1, 'thumbnail')
  request('bob', 1, 'off')
  await media.setBackground({ mode: 'off', autoContrast: true })
  await media.toggleCamera()
  await untilIdle()
  const first = peers.alice.sent.get('camera')
  // One unknown viewer and a transient layout change must not trigger downscaling.
  t.mock.timers.tick(2000)
  request('waiting', 1, 'thumbnail')
  t.mock.timers.tick(900)
  request('waiting', 2, 'normal')
  t.mock.timers.tick(2000)
  assert.deepEqual(sizes, [Infinity])
  request('waiting', 3, 'thumbnail')
  t.mock.timers.tick(1500)
  assert.deepEqual(sizes, [Infinity, 480])
  request('bob', 2, 'pinned')
  assert.equal(sizes.at(-1), Infinity)
  request('bob', 3, 'off')
  t.mock.timers.tick(1500)
  assert.equal(sizes.at(-1), 480)
  media.setPreviewDemand('normal')
  assert.equal(sizes.at(-1), Infinity)
  media.setPreviewDemand('thumbnail')
  t.mock.timers.tick(1500)
  admitted.delete('waiting')
  media.syncPeers()
  await untilIdle()
  assert.deepEqual(sizes, [Infinity, 480, Infinity, 480, Infinity, 480, Infinity])
  assert.equal(peers.alice.sent.get('camera'), first)
  media.releaseCapture()
  t.mock.timers.tick(2000)
  assert.equal(sizes.length, 7)
})

test('a pin restores one camera while keeping the other copies scaled to their own grids', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  let resize
  const { media, peers, profile, admitted } = environment(t, {
    backgroundEffect: async (input, settings) => {
      assert.equal(settings.viewHeight, 480)
      resize = settings.onOutputResize
      const track = new Track('video', { height: 480, width: 854 })
      return { track, backend: 'longpipe-webgl', stop: () => track.stop(), setViewHeight() {} }
    }
  })
  media.setPreviewDemand('large')
  admitted.add('waiting')
  media.syncPeers()
  for (const peer of admitted) profile(peer, 1, { camera: 'normal', galleryCamera: 'large', screen: 'off' })
  await media.setBackground({ mode: 'off', autoContrast: true })
  await media.toggleCamera()
  await untilIdle()
  const sender = peer => peers[peer].sent.get('camera').senders[0]
  const scale = peer => sender(peer).getParameters().encodings[0].scaleResolutionDownBy
  assert.equal(scale('alice'), 480 / 324)
  profile('alice', 2, { camera: 'pinned', galleryCamera: 'large', screen: 'off' })
  await untilIdle()
  assert.equal(scale('alice'), 480 / 324)
  const expanding = resize(1920, 1080)
  t.mock.timers.tick(100)
  await untilIdle()
  assert.equal(scale('alice'), 480 / 324)
  assert.equal(scale('bob'), 1080 / 324)
  t.mock.timers.tick(60)
  await expanding
  await untilIdle()
  assert.equal(scale('alice'), 1080 / 900)
  assert.equal(scale('bob'), 1080 / 324)
  assert.equal(scale('waiting'), 1080 / 324)
  assert.equal(sender('bob').track.getSettings().height, 480)
  profile('alice', 3, { camera: 'normal', galleryCamera: 'large', screen: 'off' })
  t.mock.timers.tick(1500)
  resize(854, 480)
  t.mock.timers.tick(170)
  await untilIdle()
  assert.equal(scale('bob'), 1080 / 324)
  t.mock.timers.tick(10)
  await untilIdle()
  assert.equal(scale('bob'), 480 / 324)
  media.releaseCapture()
  resize(1280, 720)
  await untilIdle()
  assert.equal(peers.alice.sent.has('camera'), false)
})

test('medium gallery preference keeps the old thumbnail profile and never leaks into a pin or a hidden camera', t => {
  const { media, statusMessages, profile } = environment(t)
  profile('alice', 1, { camera: 'normal', screen: 'off' })
  const wants = () => statusMessages.findLast(m => m.target === 'alice').data.wants
  const before = statusMessages.length
  media.setTileQuality('alice', 'thumbnail', 'thumbnail', 'medium')
  assert.equal(wants().camera, 'thumbnail')
  assert.equal(wants().screen, 'thumbnail')
  assert.equal(wants().galleryCamera, 'medium')
  media.setTileQuality('alice', 'thumbnail', 'thumbnail', 'medium')
  assert.equal(statusMessages.length, before + 1)
  media.setTileQuality('alice', 'thumbnail', 'pinned')
  assert.equal(wants().galleryCamera, undefined)
  media.setTileQuality('alice', 'thumbnail', 'thumbnail', 'medium')
  assert.equal(wants().galleryCamera, 'medium')
  media.setReceiving('camera', false)
  assert.equal(wants().galleryCamera, undefined)
  media.setReceiving('camera', true)
  assert.equal(wants().galleryCamera, 'medium')
  media.setTileQuality('alice', 'normal', 'normal', 'large')
  assert.equal(wants().camera, 'normal')
  assert.equal(wants().galleryCamera, 'large')
  media.setTileQuality('alice', 'thumbnail', 'thumbnail')
  assert.equal(wants().galleryCamera, undefined)
  media.setTileQuality('alice', 'pinned', 'thumbnail', 'medium')
  assert.equal(wants().galleryCamera, undefined)
})

test('image adjustments without a background retain the remote camera and respect low camera caps', async t => {
  const jobs = []
  const { media, peers, profile } = environment(t, {
    backgroundEffect: async (input, settings) => {
      jobs.push(settings)
      const track = new Track('video', { processed: true })
      return { track, backend: 'longpipe-webgl', stop: () => track.stop() }
    }
  })
  profile('alice', 1, { camera: 'normal', screen: 'off' })
  await media.toggleCamera()
  await untilIdle()
  const publication = peers.alice.sent.get('camera')
  const raw = media.getState().local.camera
  for (const key of ['autoContrast', 'whiteBalance', 'denoise']) {
    await media.setBackground({ mode: 'off', [key]: true })
    await untilIdle()
    assert.equal(jobs.at(-1)[key], true)
    assert.equal(jobs.at(-1).mode, 'off')
    assert.equal(peers.alice.sent.get('camera'), publication)
    assert.equal(publication.senders[0].track.getSettings().processed, true)
  }
  await media.setQuality('camera', { height: 540 })
  await untilIdle()
  assert.equal(media.getState().local.camera, raw)
  await media.setQuality('camera', { height: 1080 })
  await untilIdle()
  assert.equal(media.getState().background.status, 'active')
  assert.equal(peers.alice.sent.get('camera'), publication)
  await media.setBackground({ mode: 'off' })
  await untilIdle()
  assert.equal(media.getState().local.camera, raw)
  assert.equal(peers.alice.sent.get('camera'), publication)
})

test('immediately reversing a filter toggle revives the original input on the existing sender', async t => {
  const start = Promise.withResolvers()
  const { media, peers, profile } = environment(t, { backgroundEffect: () => start.promise })
  profile('alice', 1, { camera: 'normal', screen: 'off' })
  await media.toggleCamera()
  await untilIdle()
  const publication = peers.alice.sent.get('camera')
  const old = publication.senders[0].track
  const loading = media.setBackground({ mode: 'blur' })
  assert.equal(old.readyState, 'ended')
  await media.setBackground({ mode: 'off' })
  const late = new Track('video')
  start.resolve({ track: late, stop: () => late.stop() })
  await loading
  await untilIdle()
  assert.equal(late.readyState, 'ended')
  assert.equal(peers.alice.sent.get('camera'), publication)
  const active = publication.senders[0].track
  assert.notEqual(active, old)
  assert.equal(active.readyState, 'live')
  assert.equal(active.enabled, true)
})

test('changing cameras and moving between blur levels never shares an unprocessed frame', async t => {
  const jobs = []
  const { media, peers, profile } = environment(t, {
    getUserMedia: async ({ video }) => new Stream([new Track('video', { deviceId: video.deviceId?.exact ?? 'first' })]),
    backgroundEffect: (input, settings) => new Promise(resolve => {
      const track = new Track('video', { processed: true })
      const levels = [settings.blurLevel]
      const finish = () => resolve({ track, backend: 'longpipe-webgl', setBlurLevel: value => levels.push(value), stop: () => track.stop() })
      jobs.push({ input, settings, track, levels, finish })
    })
  })
  profile('alice', 1, { camera: 'normal', screen: 'off' })
  const blur = blurLevel => media.setBackground({ mode: 'blur', blurLevel })
  await blur('low')
  await media.toggleCamera()
  await blur('medium')
  jobs[0].finish()
  await untilIdle()
  const published = () => peers.alice.sent.get('camera')?.senders[0].track
  const copy = published()
  assert.ok(copy.getSettings().processed)
  await blur('high')
  assert.deepEqual(jobs[0].levels, ['low', 'medium', 'high'])
  assert.equal(published(), copy)
  assert.equal(jobs.length, 1)
  assert.equal(await media.setInputDevice('camera', 'second'), true)
  assert.equal(media.getState().activeInputDevices.camera, 'second')
  assert.ok([jobs[0].input, jobs[0].track, copy].every(track => track.readyState === 'ended'))
  assert.equal(jobs[0].settings.signal.aborted, true)
  assert.equal(published(), copy)
  assert.equal(media.getState().local.camera, null)
  assert.equal(jobs[1].settings.renderer, 'webgl')
  assert.equal(jobs[1].settings.blurLevel, 'high')
  jobs[1].finish()
  await untilIdle()
  assert.ok(published().getSettings().processed)
  assert.equal(media.getState().local.camera.getVideoTracks()[0], jobs[1].track)
})

test('changing the output ceiling during startup or playback keeps the protected track and respects the camera cap', async t => {
  const jobs = []
  const requested = []
  const { media, peers, profile } = environment(t, {
    mobile: true,
    getUserMedia: async ({ video }) => {
      requested.push(video.height.ideal)
      return new Stream([new Track('video', { height: video.height.ideal })])
    },
    backgroundEffect: (input, settings) => new Promise(resolve => {
      const track = new Track('video', { processed: true })
      const sizes = [settings.outputHeight]
      const finish = () => resolve({
        track, backend: 'longpipe-webgl', setOutputHeight: value => sizes.push(value), stop: () => track.stop()
      })
      jobs.push({ input, sizes, finish })
    })
  })
  profile('alice', 1, { camera: 'normal', screen: 'off' })
  await media.setBackground({ mode: 'blur' })
  await media.toggleCamera()
  assert.deepEqual(requested, [720])
  await media.setBackground({ mode: 'blur', outputHeight: 1080 })
  assert.equal(jobs[0].input.getSettings().height, 1080)
  assert.equal(media.getState().local.camera, null)
  jobs[0].finish()
  await untilIdle()
  const copy = () => peers.alice.sent.get('camera')?.senders[0].track
  const first = copy()
  assert.equal(first.getSettings().processed, true)
  assert.deepEqual(jobs[0].sizes, [720, 1080])
  await media.setBackground({ mode: 'blur', outputHeight: 720 })
  assert.equal(jobs[0].input.getSettings().height, 720)
  assert.deepEqual(jobs[0].sizes, [720, 1080, 720])
  assert.equal(copy(), first)
  await media.setQuality('camera', { height: 540 })
  const switching = media.setBackground({ mode: 'replace', outputHeight: 1080 })
  assert.equal(first.readyState, 'ended')
  assert.equal(copy(), first)
  jobs[1].finish()
  await switching
  await untilIdle()
  const replacement = copy()
  assert.equal(replacement.getSettings().processed, true)
  assert.equal(jobs[1].input.getSettings().height, 540)
  assert.equal(media.getState().background.outputHeight, 1080)
  await media.setBackground({ mode: 'replace', outputHeight: '1080' })
  assert.deepEqual(jobs[1].sizes, [1080, 720])
  assert.equal(copy(), replacement)
  assert.equal(jobs.length, 2)
  assert.equal(requested.length, 1)
})

test('background pressure combines fresh camera reports once per poll with metrics hidden', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const pressure = []
  const { media, peers, profile } = environment(t, {
    backgroundEffect: async () => {
      const track = new Track('video', { width: 1920, height: 1080, frameRate: 0 })
      return { track, backend: 'longpipe-webgl', samplePressure: value => pressure.push(value), stop: () => track.stop() }
    }
  })
  for (const peer of ['alice', 'bob']) profile(peer, 1, { camera: 'normal', screen: 'normal' })
  await media.setBackground({ mode: 'blur', outputHeight: 1080 })
  await media.toggleCamera()
  await media.toggleScreen()
  await untilIdle()
  assert.equal(media.getState().localVideoQuality.camera.fps, null, 'Unmeasured manual capture must not display 0 fps')
  media.setVideoMetrics(false)
  let reads = 0
  const feedback = { alice: {}, bob: {} }
  for (const [name, state] of Object.entries(feedback)) {
    const { connection, sent } = peers[name]
    connection.getStats = async () => {
      reads++
      return new Map([
        ['camera', { type: 'media-source', trackIdentifier: sent.get('camera').senders[0].track.id }],
        ['screen', { type: 'media-source', trackIdentifier: sent.get('screen').senders[0].track.id }],
        ['s', { id: 's', type: 'outbound-rtp', kind: 'video', mediaSourceId: 'screen', qualityLimitationReason: 'cpu' }],
        ['c', { id: 'c', type: 'outbound-rtp', kind: 'video', mediaSourceId: 'camera', timestamp: reads,
          qualityLimitationReason: state.reason, framesPerSecond: 8 }],
        ['screenLoss', { type: 'remote-inbound-rtp', localId: 's', fractionLost: .5, timestamp: reads }],
        ['cameraLoss', { type: 'remote-inbound-rtp', localId: 'c', fractionLost: state.loss, timestamp: state.time }]
      ])
    }
  }
  const poll = async () => {
    t.mock.timers.tick(1500)
    await untilIdle()
  }
  await poll() // Only the screen is constrained.
  feedback.alice.reason = 'cpu'
  await poll()
  feedback.alice.reason = 'bandwidth'
  await poll() // Only one viewer is struggling.
  feedback.bob.reason = 'bandwidth'
  await poll() // Manual canvas capture may report a zero frame rate.
  for (const state of Object.values(feedback)) Object.assign(state, { reason: 'none', loss: .12, time: 5000 })
  await poll()
  await poll() // The same loss report cannot apply twice.
  await poll()
  assert.deepEqual(pressure, [0, 1, 0, 1, 1, 0])
  assert.equal(reads, 14)
  media.setRoom(null)
  assert.equal(pressure.length, 7)
  assert.equal(pressure.at(-1), 0)
})

test('leaving capture stops a local webcam and all sender copies immediately', async t => {
  const { media, peers, profile } = environment(t)
  profile('alice', 1, { camera: 'normal', screen: 'normal' })
  profile('bob', 1, { camera: 'normal', screen: 'normal' })
  await media.toggleCamera()
  await untilIdle()
  const original = media.getState().local.camera.getVideoTracks()[0]
  const outbound = ['alice', 'bob'].map(peerId => peers[peerId].sent.get('camera').stream.getVideoTracks()[0])

  media.releaseCapture()
  assert.equal(media.getState().local.camera, null)
  assert.ok([original, ...outbound].every(track => track.readyState === 'ended'))
  assert.ok(['alice', 'bob'].every(peerId => !peers[peerId].sent.has('camera')))
})

test('leaving during permission waits stops the resulting webcam before publishing', async t => {
  let deviceReady
  const permission = new Promise(resolve => { deviceReady = resolve })
  const { media, peers, profile } = environment(t, { getUserMedia: () => permission })
  profile('alice', 1, { camera: 'normal', screen: 'normal' })
  const opened = media.toggleCamera()
  const track = new Track('video')
  media.releaseCapture()
  deviceReady(new Stream([track]))

  assert.equal(await opened, false)
  assert.equal(track.readyState, 'ended')
  assert.equal(peers.alice.sent.has('camera'), false)
})

test('canceling from a pending-state update prevents the browser request itself', async t => {
  const getUserMedia = t.mock.fn()
  const { media } = environment(t, { getUserMedia })
  media.addEventListener('change', () => {
    if (media.getState().pending.size) media.releaseCapture()
  })
  assert.equal(await media.toggleCamera(), false)
  assert.equal(await media.toggleMicrophone(), false)
  assert.equal(getUserMedia.mock.callCount(), 0)
})

test('an input that ends silently is released before choosing an idle replacement', async t => {
  const captures = []
  const { media, peers, profile } = environment(t, { getUserMedia: async ({ audio }) => {
    const track = new Track(audio ? 'audio' : 'video')
    captures.push(track)
    return new Stream([track])
  } })
  profile('alice', 1, { camera: 'normal', screen: 'off' })
  await media.toggleMicrophone()
  await media.toggleCamera()
  await untilIdle()
  const before = [...peers.alice.sent.values()].flatMap(row => row.stream.getTracks())
  assert.equal(before.length, 2)
  for (const track of captures) track.stop()
  await media.setInputDevice('audio', 'headset')
  media.checkCapture()
  assert.equal(captures.length, 2)
  assert.equal(media.getState().cameraOn, false)
  assert.equal(media.getState().local.audio, null)
  assert.ok(before.every(track => track.readyState === 'ended'))
  assert.equal(peers.alice.sent.size, 0)
})

test('device changes cannot substitute the built-in mic or webcam for a chosen USB device', async t => {
  const captures = []
  const { media, peers, profile } = environment(t, { getUserMedia: async ({ audio, video }) => {
    const track = new Track(audio ? 'audio' : 'video', { deviceId: (audio || video).deviceId.exact })
    captures.push(track)
    return new Stream([track])
  } })
  profile('alice', 1, { camera: 'normal', screen: 'off' })
  await media.setInputDevice('camera', 'usb-camera')
  await media.setInputDevice('audio', 'usb-mic')
  await media.toggleMicrophone()
  await media.toggleCamera()
  await untilIdle()
  const sent = [...peers.alice.sent.values()].flatMap(row => row.stream.getTracks())
  const [mic, camera] = captures
  mic.mute(true)
  media.checkCapture()
  assert.equal(media.getState().localMicrophoneOn, false)
  assert.equal(mic.readyState, 'live')
  mic.settings.deviceId = 'internal'
  mic.mute(false)
  assert.equal(media.getState().local.audio, null)
  camera.settings.deviceId = 'integrated'
  camera.dispatchEvent(new Event('configurationchange'))
  media.checkCapture()
  assert.equal(captures.length, 2)
  assert.ok([...captures, ...sent].every(track => track.readyState === 'ended'))
  assert.equal(media.getState().cameraOn, false)
  assert.match(media.getState().microphoneError, /default microphone/)
  assert.match(media.getState().cameraError, /default camera/)
})

test('a late mic grant uses the latest processing options and drops any unrequested video', async t => {
  const gate = Promise.withResolvers()
  const { media, peers } = environment(t, { getUserMedia: () => gate.promise })
  const opening = media.toggleMicrophone()
  await media.setMusicMode(true)
  await media.setProcessing('echoCancellation', true)
  const mic = new Track('audio')
  const camera = new Track('video')
  gate.resolve(new Stream([mic, camera]))
  assert.ok(await opening)
  await untilIdle()
  assert.equal(camera.readyState, 'ended')
  assert.equal(media.getState().local.audio.getTracks().length, 1)
  assert.equal(peers.alice.sent.get('audio').senders.length, 1)
  for (const track of [mic, peers.alice.sent.get('audio').senders[0].track]) {
    assert.equal(track.contentHint, 'music')
    assert.equal(track.getSettings().echoCancellation, true)
    assert.equal(track.getSettings().noiseSuppression, false)
  }
})

test('late background results and throwing cleanup cannot strand an output or revive an ended input', async t => {
  const gates = []
  const { media, peers, profile } = environment(t, { backgroundEffect: (source, settings) => {
    const gate = { ...Promise.withResolvers(), source, settings }
    gates.push(gate)
    return gate.promise
  } })
  profile('alice', 1, { camera: 'normal', screen: 'off' })
  const output = () => ({
    backend: 'longpipe-webgl', track: new Track('video', { processed: true }),
    stop() { throw Error('Renderer cleanup failed') },
  })
  await media.setBackground({ mode: 'blur' })
  await media.toggleCamera()
  const second = media.setBackground({ mode: 'replace' })
  const current = output()
  gates[1].resolve(current)
  await second
  await untilIdle()
  const old = output()
  gates[0].resolve(old)
  await untilIdle()
  assert.equal(old.track.readyState, 'ended')
  assert.equal(current.track.readyState, 'live')
  const publication = peers.alice.sent.get('camera').senders[0].track
  assert.ok(publication.getSettings().processed)
  const third = media.setBackground({ mode: 'blur' })
  assert.equal(publication.readyState, 'ended')
  assert.equal(current.track.readyState, 'ended')
  gates[2].source.stop()
  const expired = output()
  gates[2].resolve(expired)
  await third
  await untilIdle()
  assert.equal(expired.track.readyState, 'ended')
  assert.equal(media.getState().cameraOn, false)
  assert.equal(peers.alice.sent.has('camera'), false)
})

for (const mobile of [false, true]) {
  test('160 delayed, canceled and superseded ' + (mobile ? 'mobile' : 'desktop') + ' input requests', async t => {
    const captures = []
    const outputs = []
    let delayed
    const { media, profile, peers } = environment(t, {
      mobile,
      getUserMedia({ audio, video }) {
        const track = new Track(audio ? 'audio' : 'video', { deviceId: (audio || video).deviceId.exact })
        captures.push(track)
        if (delayed) {
          delayed.track = track
          return delayed.promise
        }
        return Promise.resolve(new Stream([track]))
      },
      async backgroundEffect(input) {
        const track = new Track('video', { processed: true, deviceId: input.getSettings().deviceId })
        outputs.push(track)
        return { backend: 'longpipe-webgl', track, stop: () => track.stop() }
      },
    })
    for (const peer of ['alice', 'bob']) profile(peer, 1, { camera: 'normal', screen: 'off' })
    for (let i = 0; i < 160; i++) {
      const kind = i & 1 ? 'camera' : 'audio'
      const replacing = Boolean(i & 2)
      const useEffect = kind === 'camera' && Boolean(i & 4)
      const toggle = () => kind === 'camera' ? media.toggleCamera() : media.toggleMicrophone()
      const mode = useEffect ? (i & 8 ? 'replace' : 'blur') : 'off'
      await media.setBackground({ mode })
      await media.setInputDevice(kind, 'original')
      if (replacing) {
        assert.ok(await toggle())
        await untilIdle()
      }
      const gate = delayed = Promise.withResolvers()
      const pending = replacing ? media.setInputDevice(kind, 'delayed') : toggle()
      await untilIdle()
      delayed = null
      assert.ok(media.getState().pending.has(kind))
      const stale = gate.track
      assert.ok(stale)
      if (replacing && (i & 8)) {
        captures.at(-2).stop()
        media.checkCapture()
      }
      if (i & 16) media.releaseCapture()
      else if (kind === 'audio' && (i & 8)) media.applyRoomMute()
      else assert.equal(await toggle(), false)
      assert.equal(media.getState().pending.size, 0)
      const restart = async () => {
        await media.setInputDevice(kind, 'current')
        assert.ok(await toggle())
        await untilIdle()
      }
      if (i & 32) await restart()
      if (i & 64) {
        // A denied request never actually returns a hardware track.
        stale.stop()
        gate.reject(new DOMException('Canceled', 'NotAllowedError'))
      } else gate.resolve(new Stream([stale]))
      assert.equal(await pending, false)
      if (!(i & 32)) await restart()
      await untilIdle()
      assert.equal(stale.readyState, 'ended')
      const state = media.getState()
      assert.equal(state.activeInputDevices[kind], 'current')
      assert.equal(state.microphoneError, null)
      assert.equal(state.cameraError, null)
      const clones = ['alice', 'bob'].map(peer => peers[peer].sent.get(kind).senders[0].track)
      for (const track of clones) {
        assert.equal(track.readyState, 'live')
        assert.equal(track.getSettings().deviceId, 'current')
        assert.equal(Boolean(track.getSettings().processed), useEffect)
      }
      media.releaseCapture()
      assert.ok([...clones, ...captures, ...outputs].every(track => track.readyState === 'ended'))
      captures.length = outputs.length = 0
      assert.equal(peers.waiting.sent.size, 0)
    }
  })
}

test('a temporary camera failure retries once at lower resolution and still requires processed video', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const requests = []
  const raw = new Track('video', { width: 640, height: 480, frameRate: 24 })
  const filtered = new Track('video', { processed: true })
  let finish
  const { media, peers, profile } = environment(t, {
    getUserMedia: async options => {
      requests.push(options)
      if (requests.length === 1) throw new DOMException('Busy', 'NotReadableError')
      return new Stream([raw])
    },
    backgroundEffect: () => new Promise(resolve => { finish = resolve })
  })
  profile('alice', 1, { camera: 'normal', screen: 'off' })
  const opening = media.toggleCamera()
  await untilIdle()
  assert.equal(requests.length, 1)
  await media.setBackground({ mode: 'blur' })
  assert.equal(media.getState().pending.has('camera'), true)
  t.mock.timers.tick(400)
  assert.equal(await opening, true)
  assert.equal(requests.length, 2)
  assert.equal(requests[0].video.height.ideal, 1080)
  assert.equal(requests[1].audio, false)
  assert.equal(requests[1].video.width.ideal, 640)
  assert.equal(requests[1].video.height.ideal, 480)
  assert.equal(media.getState().local.camera, null)
  assert.equal(media.getState().cameraError, null)
  assert.equal(peers.alice.sent.size, 0)
  finish({ track: filtered, backend: 'longpipe-webgl', stop: () => filtered.stop() })
  await untilIdle()
  assert.ok(peers.alice.sent.get('camera').senders[0].track.getSettings().processed)
  await media.setQuality('camera', { bitrate: 200 })
  assert.equal(raw.getSettings().height, 480)
})

test('leaving during the camera retry delay never reopens the camera', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let attempts = 0
  const { media } = environment(t, { getUserMedia: async () => {
    attempts++
    throw new DOMException('Device not ready', 'AbortError')
  } })
  const opening = media.toggleCamera()
  await untilIdle()
  media.releaseCapture()
  t.mock.timers.tick(500)
  assert.equal(await opening, false)
  assert.equal(attempts, 1)
  assert.equal(media.getState().cameraError, null)
})

test('permission and missing device errors do not repeat prompts and clear on explicit retry', async t => {
  let attempts = 0
  const { media } = environment(t, { getUserMedia: async () => {
    if (++attempts === 1) throw new DOMException('Denied', 'NotAllowedError')
    if (attempts === 2) throw new DOMException('Missing', 'NotFoundError')
    return new Stream([new Track('video')])
  } })
  assert.equal(await media.toggleCamera(), false)
  assert.match(media.getState().cameraError, /permissions/)
  assert.equal(await media.retryBackground(), false)
  assert.match(media.getState().cameraError, /No camera/)
  assert.equal(await media.retryBackground(), true)
  assert.equal(media.getState().cameraError, null)
  assert.equal(attempts, 3)
})

test('microphone errors persist independently from the camera until retry or an explicit input change', async t => {
  let prompts = 0
  const { media } = environment(t, { getUserMedia: async ({ audio }) => {
    if (!audio) throw new DOMException('Missing', 'NotFoundError')
    prompts++
    if (prompts === 1) throw new DOMException('Denied', 'NotAllowedError')
    if (prompts === 2) throw Object.assign(new DOMException('Missing', 'OverconstrainedError'), { constraint: 'deviceId' })
    if (prompts === 3) throw new DOMException('Busy', 'NotReadableError')
    return new Stream([new Track('audio', { deviceId: 'second' })])
  } })
  assert.equal(await media.toggleMicrophone(), false)
  assert.equal(await media.toggleCamera(), false)
  assert.match(media.getState().microphoneError, /permissions/)
  assert.match(media.getState().cameraError, /No camera/)
  assert.equal(await media.setInputDevice('audio', 'second'), true)
  assert.equal(media.getState().microphoneError, null)
  assert.equal(prompts, 1, 'changing a muted input cannot enable it')
  assert.equal(await media.toggleMicrophone(), false)
  assert.match(media.getState().microphoneError, /Retry to use the default microphone/)
  assert.equal(media.getState().inputDevices.audio, '')
  assert.equal(prompts, 2, 'an unavailable mic must not automatically open another one')
  assert.equal(await media.toggleMicrophone(), false)
  assert.match(media.getState().microphoneError, /Close other apps/)
  assert.equal(await media.toggleMicrophone(), true)
  assert.equal(media.getState().microphoneError, null)
  assert.match(media.getState().cameraError, /No camera/)
  assert.equal(prompts, 4)
})

test('failed microphone switching and canceled permission requests cannot report a stale failure', async t => {
  let attempts = 0
  let reject
  const { media } = environment(t, { getUserMedia: async () => {
    if (++attempts === 1) return new Stream([new Track('audio', { deviceId: 'first' })])
    if (attempts === 2) throw new DOMException('Denied', 'NotAllowedError')
    return new Promise((resolve, fail) => { reject = fail })
  } })
  assert.equal(await media.toggleMicrophone(), true)
  assert.equal(await media.setInputDevice('audio', 'second'), false)
  assert.equal(media.getState().localMicrophoneOn, true)
  assert.equal(media.getState().microphoneError, null)
  media.releaseCapture()
  const opening = media.toggleMicrophone()
  media.releaseCapture()
  reject(new DOMException('Denied', 'NotAllowedError'))
  assert.equal(await opening, false)
  assert.equal(media.getState().microphoneError, null)
})

test('a late camera retry cannot publish or cancel a newer camera request', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let resolveRetry
  let count = 0
  const current = new Track('video')
  const stale = new Track('video')
  const { media, peers, profile } = environment(t, { getUserMedia: async () => {
    if (++count === 1) throw new DOMException('Busy', 'NotReadableError')
    if (count === 2) return new Promise(resolve => { resolveRetry = resolve })
    return new Stream([current])
  } })
  profile('alice', 1, { camera: 'normal', screen: 'off' })
  const first = media.toggleCamera()
  await untilIdle()
  t.mock.timers.tick(400)
  await untilIdle()
  media.releaseCapture()
  assert.equal(await media.toggleCamera(), true)
  await untilIdle()
  const sent = peers.alice.sent.get('camera')
  resolveRetry(new Stream([stale]))
  assert.equal(await first, false)
  assert.equal(stale.readyState, 'ended')
  assert.equal(current.readyState, 'live')
  assert.equal(media.getState().local.camera.getVideoTracks()[0], current)
  assert.equal(peers.alice.sent.get('camera'), sent)
})

test('an ended track retries only once on the original device and leaves the camera off on failure', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const endedTrack = new Track('video', { deviceId: 'same-camera' })
  endedTrack.stop()
  const attempts = []
  const { media, peers, profile } = environment(t, {
    getUserMedia: async options => {
      attempts.push(options)
      return new Stream([endedTrack])
    }
  })
  profile('alice', 1, { camera: 'normal', screen: 'normal' })

  const opening = media.toggleCamera()
  await untilIdle()
  t.mock.timers.tick(400)
  assert.equal(await opening, false)
  assert.equal(attempts.length, 2)
  assert.deepEqual(attempts[1].video.deviceId, { exact: 'same-camera' })
  assert.match(media.getState().cameraError, /Close other apps/)
  assert.equal(media.getState().cameraOn, false)
  assert.equal(media.getState().local.camera, null)
  assert.equal(media.getState().pending.has('camera'), false)
  assert.equal(peers.alice.sent.has('camera'), false)
})

test('enabling background blur revokes even a negotiating raw camera without changing screen sharing', async t => {
  let finishRawPublication
  const rawPublication = new Promise(resolve => { finishRawPublication = resolve })
  let finishEffect
  const processing = new Promise(resolve => { finishEffect = resolve })
  let waitForRaw = true
  const { media, peers, profile } = environment(t, {
    beforePublish: (target, metadata) => waitForRaw && target === 'alice' && metadata.kind === 'camera' ? rawPublication : undefined,
    backgroundEffect: () => processing
  })
  const roomWants = { camera: 'normal', screen: 'normal' }
  profile('alice', 1, roomWants)
  profile('bob', 1, roomWants)
  await media.toggleScreen()
  await media.toggleCamera()
  await untilIdle()
  const raw = media.getState().local.camera.getVideoTracks()[0]
  const rawCopies = ['alice', 'bob'].map(peerId => peers[peerId].sent.get('camera').stream.getVideoTracks()[0])
  const sharedScreen = peers.alice.sent.get('screen').stream
  assert.deepEqual(rawCopies.map(track => track.enabled), [false, true])

  const changing = media.setBackground({ mode: 'blur' })
  assert.equal(media.getState().cameraOn, true)
  assert.equal(media.getState().local.camera, null)
  assert.equal(media.getState().background.status, 'loading')
  assert.ok(rawCopies.every(track => track.readyState === 'ended'))
  assert.equal(peers.alice.sent.has('camera'), false)
  assert.equal(peers.bob.sent.get('camera').senders[0].track, rawCopies[1])
  assert.equal(peers.alice.sent.get('screen').stream, sharedScreen)
  waitForRaw = false
  finishRawPublication()

  const filtered = new Track('video', { processed: true })
  finishEffect({ track: filtered, stop: () => filtered.stop(), backend: 'longpipe-webgl' })
  await changing
  await untilIdle()
  assert.equal(raw.readyState, 'live')
  assert.equal(media.getState().local.camera.getVideoTracks()[0], filtered)
  assert.equal(media.getState().background.backend, 'longpipe-webgl')
  assert.ok(['alice', 'bob'].every(peerId => peers[peerId].sent.get('camera').stream.getVideoTracks()[0].getSettings().processed))

  await media.setQuality('camera', { height: 720, frameRate: 24 })
  assert.equal(raw.getSettings().height, 720)
  assert.equal(raw.getSettings().frameRate, 24)
  assert.equal(filtered.getSettings().height, undefined)
  assert.equal(peers.alice.sent.get('camera').senders[0].track.getSettings().height, undefined)
  await media.setBackground({ mode: 'off' })
  await untilIdle()
  assert.equal(filtered.readyState, 'ended')
  assert.equal(media.getState().local.camera.getVideoTracks()[0], raw)
})

test('a background chosen during camera permission fails closed and can be retried', async t => {
  let enableCamera
  const permission = new Promise(resolve => { enableCamera = resolve })
  let options
  let shouldFail = true
  let cameraRequests = 0
  const processed = new Track('video', { processed: true })
  const raw = new Track('video')
  const retryInput = new Track('video')
  const photo = new Blob(['replacement'])
  const { media, peers, profile } = environment(t, {
    getUserMedia: async () => ++cameraRequests === 1 ? permission : new Stream([retryInput]),
    backgroundEffect: async (input, settings) => {
      assert.equal(input, shouldFail ? raw : retryInput)
      options = settings
      if (shouldFail) throw Object.assign(new Error('Synthetic download failure'), { code: 'model' })
      return { track: processed, backend: 'longpipe-webgl', stop: () => processed.stop() }
    }
  })
  profile('alice', 1, { camera: 'normal', screen: 'normal' })
  const opening = media.toggleCamera()
  await media.setBackground({ mode: 'replace', image: photo })
  enableCamera(new Stream([raw]))
  assert.equal(await opening, true)
  await untilIdle()
  assert.equal(options.image, photo)
  assert.equal(options.renderer, 'webgl')
  assert.equal(media.getState().cameraOn, false)
  assert.equal(raw.readyState, 'ended')
  assert.equal(media.getState().local.camera, null)
  assert.equal(media.getState().background.status, 'error')
  assert.equal(media.getState().background.error, 'model')
  assert.equal(peers.alice.sent.has('camera'), false)

  shouldFail = false
  const restart = media.retryBackground()
  assert.equal(await media.retryBackground(), false)
  assert.equal(await restart, true)
  await untilIdle()
  const copy = peers.alice.sent.get('camera').stream.getVideoTracks()[0]
  assert.ok(copy.getSettings().processed)
  assert.equal(media.getState().background.backend, 'longpipe-webgl')
  assert.equal(cameraRequests, 2)

  options.onError(Object.assign(new Error('Synthetic camera frame failure'), { code: 'camera-frame' }))
  assert.equal(options.signal.aborted, true)
  assert.equal(media.getState().background.status, 'error')
  assert.equal(media.getState().background.error, 'camera-frame')
  assert.equal(media.getState().local.camera, null)
  assert.equal(copy.readyState, 'ended')
  assert.equal(peers.alice.sent.has('camera'), false)
  assert.equal(retryInput.readyState, 'ended')
  assert.equal(media.getState().cameraOn, false)
})

test('changing the measured renderer and recovering from device loss never publishes raw video', async t => {
  const effects = []
  const { media, peers, profile } = environment(t, {
    backgroundEffect: async (input, settings) => {
      const track = new Track('video', { processed: true })
      effects.push({ input, settings, track })
      return { track, backend: 'longpipe-' + settings.renderer, stop: () => track.stop() }
    }
  })
  t.after(() => rememberRenderer('blur', 'webgl'))
  profile('alice', 1, { camera: 'normal', screen: 'normal' })
  const settings = { mode: 'blur' }
  await media.setBackground(settings)
  await media.toggleCamera()
  await untilIdle()
  assert.equal(media.getState().background.backend, 'longpipe-webgl')
  rememberRenderer('blur', 'webgpu')
  await media.setBackground(settings)
  await untilIdle()
  assert.equal(effects[0].track.readyState, 'ended')
  assert.equal(media.getState().background.backend, 'longpipe-webgpu')
  const oldCopy = peers.alice.sent.get('camera').stream.getVideoTracks()[0]
  effects[1].settings.onError({ code: 'processing' })
  assert.equal(oldCopy.readyState, 'ended')
  assert.equal(media.getState().local.camera, null)
  await untilIdle()
  assert.equal(media.getState().background.backend, 'longpipe-webgl')
  assert.equal(preferredRenderer('blur'), 'webgl')
  assert.equal(effects[2].settings.excludeRenderer, 'webgpu')
  assert.equal(effects[0].input, effects[2].input)
  assert.ok(peers.alice.sent.get('camera').stream.getVideoTracks()[0].getSettings().processed)
  effects[2].settings.onError({ code: 'processing' })
  await untilIdle()
  assert.equal(media.getState().cameraOn, false)
  assert.equal(media.getState().background.error, 'processing')
  assert.equal(peers.alice.sent.has('camera'), false)
  assert.equal(effects.length, 3)
})

test('camera grain changes retain capture, revoke old copies and publish only processed tracks', async t => {
  const jobs = []
  const { media, peers, profile } = environment(t, {
    backgroundEffect: async (input, settings) => {
      const track = new Track('video', { processed: true })
      jobs.push({ input, settings, track })
      return { track, backend: 'longpipe-' + settings.renderer, stop: () => track.stop() }
    }
  })
  profile('alice', 1, { camera: 'normal', screen: 'normal' })
  await media.setBackground({ mode: 'blur' })
  await media.toggleCamera()
  await untilIdle()
  const shared = () => peers.alice.sent.get('camera').stream.getVideoTracks()[0]
  const publication = peers.alice.sent.get('camera')
  assert.equal(jobs[0].settings.denoise, false)
  for (const denoise of [true, false]) {
    const old = shared()
    const count = jobs.length
    const updated = media.setBackground({ mode: 'blur', denoise })
    assert.equal(old.readyState, 'ended')
    assert.equal(media.getState().local.camera, null)
    await updated
    await untilIdle()
    assert.equal(jobs.at(-1).input, jobs[0].input)
    assert.equal(jobs.at(-1).settings.denoise, denoise)
    assert.equal(peers.alice.sent.get('camera'), publication)
    assert.ok(shared().getSettings().processed)
    await media.setBackground({ mode: 'blur', denoise, blurLevel: 'high' })
    assert.equal(jobs.length, count + 1)
    if (denoise) {
      await media.setQuality('camera', { height: 540 })
      assert.equal(jobs.at(-1).settings.denoise, false)
      await media.setQuality('camera', { height: 720 })
      assert.equal(jobs.at(-1).settings.denoise, true)
      assert.equal(jobs.length, count + 3)
      await untilIdle()
      assert.ok(shared().getSettings().processed)
    }
  }
})

test('a saved WebGPU XL choice uses the automatic renderer when packed operations disappear', async t => {
  const jobs = []
  const { media } = environment(t, {
    backgroundEffect: async (input, settings) => {
      jobs.push(settings)
      const track = new Track('video', { processed: true })
      return { track, backend: 'longpipe-' + settings.renderer, stop: () => track.stop() }
    }
  })
  rememberRenderer('blur', 'webgl')
  const options = { mode: 'blur', detail: 'xl-webgpu' }
  await media.setBackground(options)
  await media.toggleCamera()
  await untilIdle()
  assert.equal(jobs[0].renderer, 'webgl')
  assert.equal(jobs[0].detail, 'auto')
  await media.setBackground({ ...options, blurLevel: 'high' })
  await media.setBackground({ ...options, detail: 'auto' })
  assert.equal(jobs.length, 1)
  assert.equal(media.getState().background.detail, 'auto')
})

test('WebGPU XL preserves the automatic preference and ignores late mask changes after recovery', async t => {
  const jobs = []
  const { media } = environment(t, {
    backgroundSupport: async () => ({ webgl: true, webgpu: true, packedXL: true }),
    backgroundEffect: async (input, settings) => {
      jobs.push(settings)
      const track = new Track('video', { processed: true })
      return { track, maskWidth: 448, backend: 'longpipe-' + settings.renderer, stop: () => track.stop() }
    }
  })
  rememberRenderer('blur', 'webgl')
  const options = { mode: 'blur', detail: 'xl-webgpu' }
  await media.setBackground(options)
  await media.toggleCamera()
  await untilIdle()
  assert.equal(jobs[0].renderer, 'webgpu')
  assert.equal(preferredRenderer('blur'), 'webgl')
  assert.equal(media.getState().background.maskWidth, 448)
  jobs[0].onMaskChange(1280)
  assert.equal(media.getState().background.maskWidth, 1280)
  jobs[0].onError({ code: 'processing' })
  await untilIdle()
  assert.equal(jobs[1].renderer, 'webgl')
  jobs[0].onMaskChange(1024)
  await media.setBackground({ ...options, blurLevel: 'high' })
  assert.equal(jobs.length, 2)
  assert.equal(media.getState().background.maskWidth, 448)
  assert.equal(media.getState().background.backend, 'longpipe-webgl')
})

test('a lost WebGL effect retries once on WebGPU without publishing raw video', async t => {
  const effects = []
  const { media, peers, profile } = environment(t, {
    backgroundEffect: async (input, settings) => {
      const filtered = new Track('video', { processed: true })
      effects.push({ input, settings, filtered })
      return {
        track: filtered,
        backend: 'longpipe-' + settings.renderer,
        stop: () => filtered.stop()
      }
    }
  })
  profile('alice', 1, { camera: 'normal', screen: 'normal' })
  t.after(() => rememberRenderer('blur', 'webgl'))
  await media.setBackground({ mode: 'blur' })
  await media.toggleCamera()
  await untilIdle()

  const [initial] = effects
  const initialCopy = peers.alice.sent.get('camera').stream.getVideoTracks()[0]
  initial.filtered.endFromDevice()

  assert.equal(media.getState().local.camera, null)
  assert.equal(media.getState().background.status, 'loading')
  assert.equal(initial.input.readyState, 'live')
  assert.equal(initial.settings.signal.aborted, true)
  assert.equal(initialCopy.readyState, 'ended')
  assert.equal(peers.alice.sent.get('camera').senders[0].track, initialCopy)
  await untilIdle()

  const backup = effects[1]
  assert.equal(backup.input, initial.input)
  assert.equal(backup.settings.renderer, 'webgpu')
  assert.equal(backup.settings.excludeRenderer, 'webgl')
  assert.equal(preferredRenderer('blur'), 'webgpu')
  assert.equal(media.getState().background.backend, 'longpipe-webgpu')
  const backupCopy = peers.alice.sent.get('camera').stream.getVideoTracks()[0]
  assert.ok(backupCopy.getSettings().processed)

  initial.settings.onError(new Error('Obsolete worker failure'))
  assert.equal(media.getState().background.status, 'active')
  backup.settings.onError(new Error('Synthetic processing failure'))
  assert.equal(media.getState().background.status, 'error')
  assert.equal(media.getState().background.error, 'processing')
  assert.equal(backupCopy.readyState, 'ended')
  assert.equal(backup.input.readyState, 'ended')
  assert.equal(media.getState().cameraOn, false)
  assert.equal(peers.alice.sent.has('camera'), false)
  assert.equal(effects.length, 2)
})

test('a failed standalone color filter keeps the ordinary camera available', async t => {
  const { media, peers, profile } = environment(t, {
    backgroundEffect: async () => { throw Error('Driver rejected shader') }
  })
  profile('alice', 1, { camera: 'normal', screen: 'off' })
  await media.setBackground({ mode: 'off', autoContrast: true, whiteBalance: true })
  assert.ok(await media.toggleCamera())
  await untilIdle()
  assert.equal(media.getState().background.status, 'bypassed')
  assert.equal(media.getState().local.camera.getVideoTracks()[0].readyState, 'live')
  assert.ok(peers.alice.sent.has('camera'))
  await media.setBackground({ mode: 'replace', autoContrast: true })
  await untilIdle()
  assert.equal(media.getState().background.status, 'error')
  assert.equal(media.getState().local.camera, null)
  assert.equal(peers.alice.sent.has('camera'), false)
})

test('a saved effect with no GPU prevents the camera request until Off is selected', async t => {
  let requests = 0
  const { media } = environment(t, {
    backgroundSupport: async () => ({ webgl: false, webgpu: false }),
    getUserMedia: async () => {
      requests++
      return new Stream([new Track('video')])
    }
  })
  await media.setBackground({ mode: 'blur' })
  assert.equal(await media.toggleCamera(), false)
  assert.equal(requests, 0)
  assert.equal(media.getState().background.error, 'unavailable')
  await media.setBackground({ mode: 'off', autoContrast: true, whiteBalance: true })
  assert.equal(await media.toggleCamera(), true)
  assert.equal(media.getState().background.status, 'bypassed')
  assert.equal(requests, 1)
})

test('canceling camera startup during the graphics check never opens the camera', async t => {
  let finish, requests = 0
  const { media } = environment(t, {
    backgroundSupport: () => new Promise(resolve => { finish = resolve }),
    getUserMedia: async () => { requests++ }
  })
  await media.setBackground({ mode: 'blur' })
  const starting = media.toggleCamera()
  await media.toggleCamera()
  finish({ webgl: true, webgpu: false })
  assert.equal(await starting, false)
  assert.equal(requests, 0)
})

test('unsupported effects keep the camera private until Off is explicitly selected', async t => {
  const sources = []
  const { media, peers, profile } = environment(t, {
    backgroundEffect: async input => {
      sources.push(input)
      throw Object.assign(new Error('Unsupported graphics'), { code: 'unavailable' })
    }
  })
  profile('alice', 1, { camera: 'normal', screen: 'off' })
  await media.setBackground({ mode: 'replace' })
  for (let i = 0; i < 2; i++) {
    await media.toggleCamera()
    await untilIdle()
    const state = media.getState()
    assert.equal(state.background.mode, 'replace')
    assert.equal(state.background.error, 'unavailable')
    assert.equal(state.local.camera, null)
    assert.equal(state.cameraOn, false)
    assert.equal(peers.alice.sent.has('camera'), false)
    assert.equal(sources[i].readyState, 'ended')
  }
  await media.setBackground({ mode: 'off' })
  assert.equal(media.getState().cameraOn, false)
  await media.toggleCamera()
  await untilIdle()
  assert.equal(media.getState().cameraOn, true)
  assert.equal(peers.alice.sent.has('camera'), true)
  assert.equal(sources.length, 2)
})

test('losing a sole renderer closes the camera and keeps the working preference for retry', async t => {
  const calls = []
  const { media, peers, profile } = environment(t, {
    backgroundEffect: async (input, options) => {
      calls.push({ input, options })
      if (options.excludeRenderer) throw Object.assign(new Error('No other renderer'), { code: 'unavailable' })
      const track = new Track('video', { processed: true })
      return { track, backend: 'longpipe-webgpu', stop: () => track.stop() }
    }
  })
  t.after(() => rememberRenderer('replace', 'webgl'))
  profile('alice', 1, { camera: 'normal', screen: 'off' })
  await media.setBackground({ mode: 'replace' })
  await media.toggleCamera()
  await untilIdle()
  assert.equal(calls[0].options.renderer, 'webgl')
  assert.equal(preferredRenderer('replace'), 'webgpu')
  calls[0].options.onError({ code: 'processing' })
  await untilIdle()
  assert.equal(calls.length, 2)
  assert.equal(calls[1].options.renderer, 'webgl')
  assert.equal(calls[1].options.excludeRenderer, 'webgpu')
  assert.equal(calls[0].input.readyState, 'ended')
  assert.equal(media.getState().background.error, 'processing')
  assert.equal(peers.alice.sent.has('camera'), false)
  assert.equal(preferredRenderer('replace'), 'webgpu')
  assert.equal(await media.retryBackground(), true)
  await untilIdle()
  assert.equal(calls[2].options.renderer, 'webgpu')
  assert.equal(calls[2].options.excludeRenderer, undefined)
  assert.ok(peers.alice.sent.get('camera').stream.getVideoTracks()[0].getSettings().processed)
})

test('a stalled background startup closes the camera and ignores a late result', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let pending
  const { media, peers, profile } = environment(t, {
    backgroundEffect: (input, settings) => new Promise(resolve => { pending = { input, settings, resolve } })
  })
  profile('alice', 1, { camera: 'normal', screen: 'normal' })
  await media.setBackground({ mode: 'blur' })
  await media.toggleCamera()
  assert.equal(media.getState().background.status, 'loading')
  assert.equal(pending.input.readyState, 'live')

  t.mock.timers.tick(45_000)
  assert.equal(media.getState().background.error, 'model')
  assert.equal(media.getState().cameraOn, false)
  assert.equal(pending.input.readyState, 'ended')
  assert.equal(pending.settings.signal.aborted, true)

  const late = new Track('video')
  pending.resolve({ track: late, stop: () => late.stop() })
  await untilIdle()
  assert.equal(late.readyState, 'ended')
  assert.equal(media.getState().local.camera, null)
  assert.equal(peers.alice.sent.has('camera'), false)
})

test('a superseded camera effect cannot publish after switching settings or leaving', async t => {
  const jobs = []
  const { media, peers, profile } = environment(t, {
    backgroundEffect: (input, settings) => new Promise(resolve => { jobs.push({ input, settings, resolve }) })
  })
  profile('alice', 1, { camera: 'normal', screen: 'normal' })
  await media.setBackground({ mode: 'blur' })
  await media.toggleCamera()
  const latest = media.setBackground({ mode: 'replace' })
  assert.equal(jobs[0].settings.signal.aborted, true)
  assert.equal(jobs[0].input, jobs[1].input)

  const obsolete = new Track('video')
  jobs[0].resolve({ track: obsolete, stop: () => obsolete.stop() })
  await untilIdle()
  assert.equal(obsolete.readyState, 'ended')
  assert.equal(peers.alice.sent.has('camera'), false)
  assert.equal(media.getState().background.status, 'loading')

  media.releaseCapture()
  const abandoned = new Track('video')
  assert.equal(jobs[1].input.readyState, 'ended')
  assert.equal(jobs[1].settings.signal.aborted, true)
  jobs[1].resolve({ track: abandoned, stop: () => abandoned.stop() })
  await latest
  assert.equal(abandoned.readyState, 'ended')
  assert.equal(media.getState().background.status, 'idle')
  assert.equal(media.getState().local.camera, null)
  assert.equal(peers.alice.sent.has('camera'), false)
})

test('a temporary device mute preserves the webcam and a device end can be retried', async t => {
  const { media } = environment(t)
  const notices = []
  media.addEventListener('notice', event => notices.push(event.detail))
  await media.toggleCamera()
  const camera = media.getState().local.camera.getVideoTracks()[0]

  camera.mute(true)
  assert.ok(media.getState().interrupted.has('camera'))
  assert.equal(camera.readyState, 'live')
  camera.mute(false)
  assert.equal(media.getState().interrupted.has('camera'), false)
  camera.endFromDevice()
  assert.equal(media.getState().local.camera, null)
  assert.match(notices[0], /camera.*stopped/i)
  assert.equal(await media.toggleCamera(), true)
})

test('unavailable encoding settings leave the live camera publication intact', async t => {
  const { media, peers, profile } = environment(t, { senderLimitsUnsupported: true })
  const notices = []
  media.addEventListener('notice', event => notices.push(event.detail))
  profile('alice', 1, { camera: 'normal', screen: 'normal' })
  await media.toggleCamera()
  await untilIdle()

  const track = peers.alice.sent.get('camera')?.stream.getVideoTracks()[0]
  assert.equal(track?.readyState, 'live')
  assert.equal(track.enabled, true)
  assert.deepEqual(notices, [])
})

test('a sender that rejects encoding limits is retried less often', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] })
  let attempts = 0
  const { media, peers, profile } = environment(t, {
    beforePublish(peerId, { kind }) {
      const sender = peers[peerId].sent.get(kind).senders[0]
      sender.getParameters = () => {
        attempts++
        throw new DOMException('Encoding unavailable', 'InvalidStateError')
      }
    }
  })
  profile('alice', 1, { camera: 'normal', screen: 'off' })
  await media.toggleCamera()
  await untilIdle()
  assert.equal(attempts, 2, 'full limits and bitrate-only fallback')

  for (let i = 0; i < 4; i++) {
    t.mock.timers.tick(1500)
    await untilIdle()
  }
  assert.equal(attempts, 2)
  assert.equal(peers.alice.sent.get('camera').stream.getVideoTracks()[0].enabled, true)

  profile('alice', 2, { camera: 'pinned', screen: 'off' })
  await untilIdle()
  assert.equal(attempts, 4, 'a new quality profile is applied immediately')
  for (let i = 0; i < 7; i++) {
    t.mock.timers.tick(1500)
    await untilIdle()
  }
  assert.equal(attempts, 6, 'try the same limits again after the backoff')
})

test('one stalled statistics request does not stop other peers or a later session', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const { media, peers, session } = environment(t)
  let aliceReads = 0
  let bobReads = 0
  let resolveOldStats
  const oldStats = new Promise(resolve => { resolveOldStats = resolve })
  peers.alice.connection.getStats = () => {
    aliceReads++
    return oldStats
  }
  const roundTrip = seconds => new Map([['pair', {
    type: 'candidate-pair', state: 'succeeded', nominated: true, currentRoundTripTime: seconds
  }]])
  peers.bob.connection.getStats = async () => roundTrip(++bobReads / 100)

  t.mock.timers.tick(1500)
  await untilIdle()
  assert.equal(media.getState().connections.get('bob').rttMs, 10)
  t.mock.timers.tick(1500)
  await untilIdle()
  assert.equal(media.getState().connections.get('bob').rttMs, 20)
  assert.equal(aliceReads, 1, 'avoid piling up more unresolved reads')

  session.id = 'session-two'
  peers.alice.connection.getStats = async () => roundTrip(0.03)
  t.mock.timers.tick(1500)
  await untilIdle()
  resolveOldStats(roundTrip(0.15))
  await untilIdle()
  assert.equal(media.getState().connections.get('alice').rttMs, 30)
  assert.equal(media.getState().connections.get('bob').rttMs, 30)
})

test('camera and screen tiles receive separate video measurements in both directions', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const { media, peers, profile, session, receiveStream } = environment(t)
  const incoming = { camera: new Stream([new Track('video')]), screen: new Stream([new Track('video')]) }
  for (const [kind, stream] of Object.entries(incoming)) {
    receiveStream(stream, { peerId: 'alice', metadata: { kind, sessionId: session.id, source: stream.id } })
  }
  profile('alice', 1, { camera: 'normal', screen: 'normal' }, { audio: null, camera: incoming.camera.id, screen: incoming.screen.id })
  profile('bob', 1, { camera: 'pinned', screen: 'pinned' })
  await media.toggleCamera()
  await media.toggleScreen()
  await untilIdle()
  assert.deepEqual(media.getState().localVideoQuality.screen, { width: 2560, height: 1440, fps: 24, kbps: null, capture: true })

  let secondSample = false
  const timestamp = () => secondSample ? 2500 : 1000
  const scopedScreen = () => ({ id: 'rx-screen', type: 'inbound-rtp', kind: 'video', timestamp: timestamp(),
    frameWidth: 1200, frameHeight: 800, bytesReceived: secondSample ? 136000 : 1000, framesDecoded: secondSample ? 25 : 10 })
  peers.alice.connection.getReceivers = () => [{ track: incoming.screen.getVideoTracks()[0],
    getStats: async () => new Map([['rx-screen', scopedScreen()]]) }]

  for (const peerId of ['alice', 'bob']) {
    peers[peerId].connection.getStats = async () => {
      const reports = []
      if (peerId === 'alice') reports.push({ id: 'rx-camera', type: 'inbound-rtp', kind: 'video', timestamp: timestamp(),
        trackIdentifier: incoming.camera.getVideoTracks()[0].id, frameWidth: 480, frameHeight: 360, framesPerSecond: 21 })
      for (const [kind, publication] of peers[peerId].sent) {
        const isScreen = kind === 'screen'
        const source = `source-${kind}`
        const frameWidth = isScreen ? (peerId === 'bob' ? 1600 : 1200) : 640
        reports.push({ id: source, type: 'media-source', kind: 'video', trackIdentifier: publication.stream.getVideoTracks()[0].id },
          { id: `tx-${kind}`, type: 'outbound-rtp', kind: 'video', timestamp: timestamp(), mediaSourceId: source,
            frameWidth, frameHeight: isScreen ? 900 : 480, framesPerSecond: isScreen ? 14 : 26,
            bytesSent: secondSample ? (isScreen ? 100000 : 61000) : 1000 })
      }
      return new Map(reports.map(report => [report.id, report]))
    }
  }

  t.mock.timers.tick(1500)
  await untilIdle()
  secondSample = true
  t.mock.timers.tick(1500)
  await untilIdle()
  const state = media.getState()
  assert.deepEqual(state.remote.get('alice').camera.quality, { width: 480, height: 360, fps: 21, kbps: null })
  assert.deepEqual(state.remote.get('alice').screen.quality, { width: 1200, height: 800, fps: 10, kbps: 720 })
  assert.deepEqual(state.localVideoQuality.camera, { width: 640, height: 480, fps: 26, kbps: 320 })
  assert.deepEqual(state.localVideoQuality.screen, { width: 1600, height: 900, fps: 14, kbps: 528 })
})

test('camera decode progress requires an exact track or mid and does not read extra stats', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const { media, peers, profile, session, receiveStream } = environment(t)
  media.setVideoMetrics(false)
  const track = new Track('video')
  const camera = new Stream([track])
  receiveStream(camera, { peerId: 'alice', metadata: { kind: 'camera', source: camera.id, sessionId: session.id } })
  profile('alice', 1, { camera: 'normal', screen: 'normal' }, { audio: null, camera: camera.id, screen: null })
  let extra = 0
  const screen = { type: 'inbound-rtp', kind: 'video', mid: '3', framesDecoded: 100, frameWidth: 1600, frameHeight: 1200 }
  const webcam = { type: 'inbound-rtp', kind: 'video', trackIdentifier: track.id, framesDecoded: 0 }
  peers.alice.connection.getTransceivers = () => [{ mid: '4', receiver: { track, getStats() { extra++ } } }]
  peers.alice.connection.getStats = async () => new Map([['screen', screen], ['webcam', webcam]])
  async function decoded() {
    t.mock.timers.tick(1500)
    await untilIdle()
    return media.getState().connections.get('alice').cameraDecoded
  }
  assert.equal(await decoded(), 0)
  delete webcam.trackIdentifier
  assert.equal(await decoded(), undefined)
  webcam.mid = '4'
  webcam.framesDecoded = 24
  assert.equal(await decoded(), 24)
  media.setPeerCamera('alice', false)
  assert.equal(await decoded(), undefined)
  assert.equal(extra, 0)
})

test('hidden tile metrics skip per-track reports and still detect audio congestion', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] })
  const { media, peers, profile, session, receiveStream } = environment(t)
  const camera = new Stream([new Track('video')])
  receiveStream(camera, { peerId: 'alice', metadata: { kind: 'camera', sessionId: session.id, source: camera.id } })
  profile('alice', 1, { camera: 'normal', screen: 'normal' }, { audio: null, camera: camera.id, screen: null })
  let videoReads = 0
  let received = 50
  let lost = 5
  let changes = 0
  let statsChanges = 0
  media.addEventListener('change', () => changes++)
  media.addEventListener('statschange', () => statsChanges++)
  peers.alice.connection.getReceivers = () => [{
    track: camera.getVideoTracks()[0], getStats: async () => {
      videoReads++
      return new Map([['camera', { id: 'camera', type: 'inbound-rtp', kind: 'video', frameWidth: 640 }]])
    }
  }]
  peers.alice.connection.getStats = async () => new Map([
    ['audio', { id: 'audio', type: 'inbound-rtp', kind: 'audio', packetsReceived: received, packetsLost: lost, jitter: 0.01 }],
    ['first', { type: 'candidate-pair', nominated: true, state: 'succeeded', currentRoundTripTime: 0.10 }],
    ['selected', { type: 'candidate-pair', currentRoundTripTime: 0.04 }],
    ['transport', { type: 'transport', selectedCandidatePairId: 'selected' }]
  ])
  const poll = async () => {
    t.mock.timers.tick(1500)
    await untilIdle()
    t.mock.timers.tick(0)
  }
  media.setVideoMetrics(false)
  await poll()
  assert.equal(media.shouldPauseTransfer('alice'), false)
  received += 90
  lost += 10
  await poll()
  assert.equal(media.shouldPauseTransfer('alice'), true)
  assert.equal(media.getState().connections.get('alice').audioLossPct, 10)
  assert.equal(media.getState().connections.get('alice').rttMs, 40)
  assert.equal(videoReads, 0)
  assert.equal(statsChanges, 2, 'batch results from both peers')
  assert.equal(changes, 0, 'stats should not trigger a full media refresh')
  media.setVideoMetrics(true)
  received += 100
  await poll()
  assert.equal(media.shouldPauseTransfer('alice'), false)
  assert.equal(videoReads, 1)
  assert.equal(media.getState().remote.get('alice').camera.quality.width, 640)
  media.setVideoMetrics(false)
  media.setVideoMetrics(true)
  assert.equal(media.getState().remote.get('alice').camera.quality, null)
})

test('hidden calls keep audio, video and congestion polling but suspend speaker and display sampling', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'setTimeout', 'Date'] })
  const hide = visibility(t)
  const { media, peers, session, profile, receiveStream } = environment(t)
  const mic = new Track('audio'), camera = new Track('video')
  const voice = new Stream([mic]), video = new Stream([camera])
  const pc = peers.alice.connection
  let samples = 0, rates = 0, polls = 0, notifications = 0, level = .1
  pc.getReceivers = () => [
    { track: mic, getSynchronizationSources() { samples++; return [{ timestamp: Date.now(), audioLevel: level }] } },
    { track: camera, async getStats() {
      rates++
      return new Map([['cam', { id: 'cam', type: 'inbound-rtp', kind: 'video', frameWidth: 640 }]])
    } }
  ]
  pc.getStats = async () => {
    polls++
    return new Map([['audio', { id: 'audio', type: 'inbound-rtp', kind: 'audio',
      packetsReceived: polls * 90, packetsLost: polls * 10, jitter: .01 }]])
  }
  media.addEventListener('statschange', () => notifications++)
  const poll = async () => {
    t.mock.timers.tick(1500)
    await untilIdle()
    t.mock.timers.tick(0)
  }
  for (const [kind, stream] of [['audio', voice], ['camera', video]]) {
    receiveStream(stream, { peerId: 'alice', metadata: { kind, source: stream.id, sessionId: session.id } })
  }
  const sources = { audio: voice.id, camera: video.id, screen: null }
  profile('alice', 1, { camera: 'normal', screen: 'off' }, sources)
  await media.toggleMicrophone()
  await media.toggleCamera()
  await poll()
  assert.ok(samples > 1)
  assert.ok(media.getState().speaking.has('alice'))
  assert.equal(rates, 1)
  const audioSender = peers.alice.sent.get('audio')
  const videoSender = peers.alice.sent.get('camera')
  const before = samples
  hide(true)
  profile('alice', 2, { camera: 'normal', screen: 'normal' }, sources)
  await poll()
  await poll()
  assert.equal(samples, before)
  assert.equal(rates, 1)
  assert.equal(notifications, 1)
  assert.equal(polls, 3)
  assert.ok(media.shouldPauseTransfer('alice'))
  const state = media.getState()
  assert.equal(state.remote.get('alice').audio.stream, voice)
  assert.equal(state.remote.get('alice').camera.stream, video)
  assert.equal(state.remote.get('alice').camera.quality, null)
  assert.equal(peers.alice.sent.get('audio'), audioSender)
  assert.equal(peers.alice.sent.get('camera'), videoSender)
  assert.equal(audioSender.stream.getAudioTracks()[0].enabled, true)
  assert.equal(videoSender.stream.getVideoTracks()[0].enabled, true)
  level = 0
  hide(false)
  assert.equal(media.getState().speaking.size, 0)
  assert.equal(samples, before + 1)
  level = .1
  await poll()
  assert.equal(rates, 2)
  assert.equal(notifications, 2)
  assert.ok(media.getState().speaking.has('alice'))
  media.dispose()
  assert.equal(getEventListeners(document, 'visibilitychange').length, 0)
})

test('a hidden join waits to sample audio and a stale fallback reading cannot revive a prior speaker', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] })
  const hide = visibility(t, true)
  const { media, peers, session, profile, receiveStream } = environment(t)
  const track = new Track('audio')
  const mic = new Stream([track])
  const first = Promise.withResolvers()
  let reads = 0
  peers.alice.connection.getReceivers = () => [{
    track, getStats: async () => ++reads === 1 ? first.promise : new Map()
  }]
  receiveStream(mic, { peerId: 'alice', metadata: { kind: 'audio', source: mic.id, sessionId: session.id } })
  profile('alice', 1, { camera: 'off', screen: 'off' }, { audio: mic.id, camera: null, screen: null })
  t.mock.timers.tick(1000)
  assert.equal(reads, 0)
  hide(false)
  assert.equal(reads, 1)
  hide(true)
  hide(false)
  first.resolve(new Map([['mic', { id: 'mic', type: 'inbound-rtp', kind: 'audio', audioLevel: .7 }]]))
  await untilIdle()
  assert.equal(reads, 2)
  assert.equal(media.getState().speaking.size, 0)
  hide(true)
  media.setRoom(null)
  hide(false)
  t.mock.timers.tick(1000)
  assert.equal(reads, 2)
})

test('fresh microphone levels batch speaker changes without requesting receiver reports', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] })
  const { media, peers, profile, session, receiveStream } = environment(t)
  let samples = 0
  let lookups = 0
  let reports = 0
  let level = 0
  let stale
  for (const peerId of ['alice', 'bob']) {
    const track = new Track('audio')
    const microphone = new Stream([track])
    peers[peerId].connection.getReceivers = () => {
      lookups++
      return [{
        track,
        getSynchronizationSources() {
          samples++
          return [{ timestamp: stale ?? Date.now(), audioLevel: level }]
        },
        async getStats() { reports++; return new Map() }
      }]
    }
    receiveStream(microphone, { peerId, metadata: { kind: 'audio', source: microphone.id, sessionId: session.id } })
    profile(peerId, 1, { camera: 'normal', screen: 'normal' }, { audio: microphone.id, camera: null, screen: null })
  }
  const highlights = []
  let changes = 0
  media.addEventListener('speakingchange', event => highlights.push([...event.detail]))
  media.addEventListener('change', () => changes++)
  level = 0.08
  const first = lookups
  for (let i = 0; i < 20; i++) t.mock.timers.tick(180)
  assert.equal(samples, 42)
  assert.equal(lookups, first, 'sampling unchanged tracks avoids receiver enumeration')
  assert.equal(reports, 0)
  assert.deepEqual(highlights, [['alice', 'bob']])
  stale = Date.now()
  for (let i = 0; i < 3; i++) t.mock.timers.tick(180)
  assert.deepEqual(highlights, [['alice', 'bob'], []], 'old loud packets must expire')
  assert.equal(changes, 0)
  media.setPeerCamera('bob', false)
  stale = null
  t.mock.timers.tick(180)
  assert.deepEqual(highlights.at(-1), ['alice', 'bob'])
  assert.deepEqual([...media.getState().speaking], ['alice', 'bob'])
  await untilIdle()
})

test('missing or unavailable source levels fall back to received audio reports', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] })
  const { media, peers, profile, session, receiveStream } = environment(t)
  const track = new Track('audio')
  const microphone = new Stream([track])
  let reads = 0
  peers.alice.connection.getReceivers = () => [{
    track,
    getSynchronizationSources() {
      if (!reads) throw new Error('Not supported')
      return [{ timestamp: Date.now() }]
    },
    async getStats() {
      reads++
      return new Map([['mic', { id: 'mic', kind: 'audio', type: 'inbound-rtp', audioLevel: 0.05 }]])
    }
  }]
  receiveStream(microphone, { peerId: 'alice', metadata: { kind: 'audio', source: microphone.id, sessionId: session.id } })
  profile('alice', 1, { camera: 'normal', screen: 'normal' }, { audio: microphone.id, camera: null, screen: null })
  await untilIdle()
  t.mock.timers.tick(180)
  await untilIdle()
  assert.equal(reads, 2)
  assert.deepEqual([...media.getState().speaking], ['alice'])
})

test('speaking follows received microphone level and holds through short pauses', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] })
  const { media, peers, profile, session, receiveStream } = environment(t)
  const microphone = new Track('audio')
  const screenAudio = new Track('audio')
  const mic = new Stream([microphone])
  const screen = new Stream([new Track('video'), screenAudio])
  let energy = 0
  let duration = 0
  let screenSamples = 0
  let waitingSamples = 0
  peers.alice.connection.getReceivers = () => [
    { track: screenAudio, getStats: async () => { screenSamples++; return new Map() } },
    { track: microphone, getStats: async () => new Map([['in-audio', {
      id: 'in-audio', type: 'inbound-rtp', kind: 'audio', trackIdentifier: microphone.id,
      totalAudioEnergy: energy, totalSamplesDuration: duration, audioLevel: 0
    }]]) }
  ]
  peers.waiting.connection.getReceivers = () => [
    { track: microphone, getStats: async () => { waitingSamples++; return new Map() } }
  ]
  for (const [peerId, kind, stream] of [['alice', 'screen', screen], ['alice', 'audio', mic], ['waiting', 'audio', mic]]) {
    receiveStream(stream, { peerId, metadata: { kind, source: stream.id, sessionId: session.id } })
  }
  const wants = { camera: 'normal', screen: 'normal' }
  profile('alice', 1, wants, { audio: null, camera: null, screen: screen.id })
  profile('waiting', 1, wants, { audio: mic.id, camera: null, screen: null })
  await untilIdle()
  assert.equal(media.getState().speaking.size, 0)

  profile('alice', 2, wants, { audio: mic.id, camera: null, screen: screen.id })
  await untilIdle()
  async function measure(level) {
    duration += 0.18
    energy += level ** 2 * 0.18
    t.mock.timers.tick(180)
    await untilIdle()
    return [...media.getState().speaking]
  }
  assert.deepEqual(await measure(0.008), [])
  assert.deepEqual(await measure(0.06), ['alice'])
  assert.deepEqual(await measure(0.015), ['alice'])
  assert.deepEqual(await measure(0), ['alice'])
  assert.deepEqual(await measure(0), ['alice'])
  assert.deepEqual(await measure(0), [])
  assert.equal(screenSamples, 0)
  assert.equal(waitingSamples, 0)
})

test('old receiver measurements cannot cross a room change', async t => {
  t.mock.timers.enable({ apis: ['setInterval', 'Date'] })
  const { media, peers, profile, session, receiveStream } = environment(t)
  const track = new Track('audio')
  const mic = new Stream([track])
  const report = new Map([['in-audio', { id: 'in-audio', type: 'inbound-rtp', kind: 'audio', trackIdentifier: track.id, audioLevel: 0.06 }]])
  let resolveMeasurement
  let requests = 0
  peers.alice.connection.getReceivers = () => [{ track, async getStats() {
    requests++
    return requests === 1 ? report : new Promise(resolve => { resolveMeasurement = resolve })
  } }]
  receiveStream(mic, { peerId: 'alice', metadata: { kind: 'audio', source: mic.id, sessionId: session.id } })
  profile('alice', 1, { camera: 'normal', screen: 'normal' }, { audio: mic.id, camera: null, screen: null })
  await untilIdle()
  assert.deepEqual([...media.getState().speaking], ['alice'])
  t.mock.timers.tick(180)
  assert.equal(requests, 2)
  session.id = 'different-session'
  media.syncPeers()
  resolveMeasurement(report)
  await untilIdle()
  assert.equal(media.getState().speaking.size, 0)
})

test('a stale receiver mute after renegotiation cannot silence a live, explicitly shared microphone', async t => {
  const { recordingInput } = await import('../recording-audio.js')
  const { media, peers, profile, session, receiveStream } = environment(t)
  const track = new Track('audio')
  const stream = new Stream([track])
  const person = { peerId: 'alice', muted: false }
  peers.alice.connection.getReceivers = () => [{
    track, getSynchronizationSources: () => [{ timestamp: Date.now(), audioLevel: .12 }],
  }]
  receiveStream(stream, { peerId: 'alice', metadata: { kind: 'audio', sessionId: session.id, source: stream.id } })
  const send = (sequence, on) => profile('alice', sequence, { camera: 'off', screen: 'off' },
    { audio: stream.id, camera: null, screen: null }, session.id, on)
  track.mute(true)
  send(1, true)
  const remote = () => media.getState().remote.get('alice')
  assert.equal(remote().microphoneOn, true)
  assert.ok(media.getState().speaking.has('alice'))
  assert.equal(recordingInput(person, media.getState()), track)
  assert.equal(recordingInput({ ...person, muted: true }, media.getState()), null)
  send(2, false)
  assert.equal(remote().microphoneOn, false)
  assert.equal(media.getState().speaking.has('alice'), false)
  assert.equal(recordingInput(person, media.getState()), null)
  track.mute(false)
  assert.equal(recordingInput(person, media.getState()), null)
  track.enabled = false
  send(3, true)
  assert.equal(remote().microphoneOn, false)
  assert.equal(recordingInput(person, media.getState()), null)
  track.enabled = true
  track.endFromDevice()
  assert.equal(recordingInput(person, media.getState()), null)
})
