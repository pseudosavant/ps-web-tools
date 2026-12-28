import {
  createTopicStrategy, createUserIdentity, deferredNostrRelays, exportUserIdentity, forgetRoomKeys, getRelaySockets,
  importUserIdentity, nostrTopics, prepareRoomKeys, releasePeerCaches,
} from './vendor/trystero-0.27.0.js'
import { CallDiscovery } from './call-discovery.js'
import { importOrganizerKeys, isToken, toToken } from './invite.js'
import { observeDiscoveryRelay, observeRoomStartup } from './startup-timing.js'

const lobbyAppId = 'ps-web-tools.meeting.lobby.v2'
const callAppId = 'ps-web-tools.meeting.call.v2'
const identityPrefix = 'ps-meeting-identity-v1:'
// Keep five rendezvous points shared with the first beta. The separate
// deferred call fallback still uses Trystero's call-specific relay pool.
export const lobbyRelays = Object.freeze([
  'wss://relay.mostro.network',
  'wss://yabu.me',
  'wss://relay.ditto.pub',
  'wss://fanfares.nostr1.com',
  'wss://nostr.overmind.lol',
  'wss://relay.primal.net',
  'wss://relay.snort.social',
])
const redundancy = lobbyRelays.length
const encoder = new TextEncoder()
const stun = [
  { urls: 'stun:stun.cloudflare.com:3478' },
  { urls: 'stun:stun.l.google.com:19302' },
]

async function storedIdentity(roomId) {
  try {
    const serialized = sessionStorage.getItem(identityPrefix + roomId)
    if (serialized) return await importUserIdentity(serialized)
  } catch {
    // Storage can be denied in a private browser or stale after an interrupted update.
  }
  return null
}

// A new window can inherit a copy of the opener's session storage. Keep one
// live connection per saved identity so the two windows can see each other.
function reserveIdentity(roomId, identity) {
  const locks = globalThis.navigator?.locks
  if (!locks) return Promise.resolve(() => {})
  return new Promise(resolve => {
    const name = `${identityPrefix}${roomId}:${identity.userId}`
    locks.request(name, { ifAvailable: true }, lock => {
      if (!lock) { resolve(null); return }
      return new Promise(release => resolve(release))
    }).catch(() => resolve(() => {}))
  })
}

async function loadIdentity(roomId, signal) {
  const saved = await storedIdentity(roomId)
  signal?.throwIfAborted()
  if (saved) {
    const release = await reserveIdentity(roomId, saved)
    if (release) return { identity: saved, release }
  }

  signal?.throwIfAborted()
  const identity = await createUserIdentity()
  signal?.throwIfAborted()
  const release = await reserveIdentity(roomId, identity)
  return { identity, release, fresh: true }
}

export function clearMeetingIdentity(roomId) {
  try { sessionStorage.removeItem(identityPrefix + roomId) } catch {}
}

const lobbyRendezvous = invite => `${invite.roomId}:${invite.mode}:${invite.organizerKey ?? ''}`

let encoderCheckStarted = false

// On Windows the first WebRTC constructor can block the UI for seconds
// while Media Foundation discovers encoders. Start that same work locally
// during setup. Never wait for, store or transmit a capability result.
export function prepareVideoEncoder() {
  if (encoderCheckStarted || !/Windows/.test(globalThis.navigator?.userAgent)) return
  encoderCheckStarted = true
  try {
    void globalThis.VideoEncoder?.isConfigSupported?.({
      codec: 'vp8', width: 640, height: 360, bitrate: 500_000, framerate: 15,
    }).catch(() => {})
  } catch { /* WebCodecs is optional. Joining does not depend on this hint. */ }
}

// Only the invite's lobby keys can be prepared locally. No sockets, ICE,
// identity reservation, device access, or call credentials before Join.
export function prepareLobby(invite) {
  prepareVideoEncoder()
  const rendezvous = lobbyRendezvous(invite)
  const password = invite.secret
  void prepareRoomKeys(password, lobbyAppId, rendezvous).catch(() => {
    // Trystero evicts failed derivations and will retry when joining.
  })
  return () => forgetRoomKeys(password, lobbyAppId, rendezvous)
}

export async function privateCallRendezvous(roomId, { id, secret } = {}) {
  if (!isToken(roomId, 16) || !isToken(id, 16) || !isToken(secret, 32)) {
    throw new Error('Invalid active call credential')
  }
  // The signed admission policy exposes the session ID and a different commitment.
  const input = encoder.encode(JSON.stringify(['meeting-call-rendezvous/2', roomId, id, secret]))
  return toToken(new Uint8Array(await crypto.subtle.digest('SHA-256', input)))
}

// The same Trystero peer manager, encrypted signals and verification serve
// both the admitted lobby route and the public discovery fallback.
const joinWithLobby = createTopicStrategy({
  init: config => [config.discovery, ...deferredNostrRelays(config, config.discovery.fallback)],
  subscribeTopic: (client, topic, receive, context) => client instanceof CallDiscovery
    ? client.subscribe(topic, receive)
    : nostrTopics.subscribeTopic(client, topic, receive, context),
  publishTopic: (client, topic, payload, context) => client instanceof CallDiscovery
    ? client.publish(topic, payload, context)
    : nostrTopics.publishTopic(client, topic, payload, context),
})

// Windows Edge can show black frames when a phone sends landscape pixels
// with a 90 degree RTP rotation. Ask for upright pixels on that connection.
// Keep the browser in charge of SDP, including all other header extensions.
export function callConnection(Connection, agent = globalThis.navigator?.userAgent) {
  if (!/Windows.*\bEdg\//.test(agent)) return Connection
  return function(config) {
    const connection = new Connection(config)
    const configure = () => {
      for (const transceiver of connection.getTransceivers()) {
        if (transceiver.receiver.track.kind !== 'video') continue
        try {
          const extensions = transceiver.getHeaderExtensionsToNegotiate?.()
          const rotation = extensions?.find(item => item.uri === 'urn:3gpp:video-orientation')
          // Inactive still negotiates this extension in Chromium.
          if (!rotation || rotation.direction === 'stopped') continue
          rotation.direction = 'stopped'
          transceiver.setHeaderExtensionsToNegotiate(extensions)
        } catch { /* Keep browser defaults if changing the extension is unsupported. */ }
      }
    }
    // Before a local offer, and after a remote offer creates new transceivers.
    connection.addEventListener('negotiationneeded', configure)
    connection.addEventListener('signalingstatechange', () => {
      if (connection.signalingState === 'have-remote-offer') configure()
    })
    return connection
  }
}

// Trystero announces again when a peer disconnects, then backs off to a
// minute. Those first announcements may all run while Wi-Fi is still down.
// Repeat only the existing lobby announcements, never offers or credentials.
function lobbyRecovery(signal) {
  const topics = nostrTopics
  const pending = new Map()
  let timer, last = -Infinity, needed = false
  const join = createTopicStrategy({
    ...topics,
    publishTopic(client, topic, payload, context) {
      if (!signal?.aborted && context.kind === 'announce') {
        pending.set(client, () => topics.publishTopic(client, topic, payload, context))
      }
      return topics.publishTopic(client, topic, payload, context)
    },
  })
  // Share one rate limit across outage recovery and newly proven members
  // without a direct route. The relay never receives a list of missing IDs.
  function rediscover() {
    if (signal?.aborted || Date.now() - last < 3500 || !pending.size || globalThis.navigator?.onLine === false) return
    last = Date.now()
    for (const announce of pending.values()) {
      try { Promise.resolve(announce()).catch(() => {}) } catch { /* Standard discovery continues. */ }
    }
  }
  const refresh = () => { if (needed) rediscover() }
  const resume = () => { if (!globalThis.document?.hidden) refresh() }
  function stop() {
    clearTimeout(timer)
    needed = false
    pending.clear()
    globalThis.removeEventListener?.('online', refresh)
    globalThis.removeEventListener?.('pageshow', resume)
    globalThis.document?.removeEventListener('visibilitychange', resume)
    globalThis.document?.removeEventListener('resume', resume)
  }
  if (!signal?.aborted) {
    globalThis.addEventListener?.('online', refresh)
    globalThis.addEventListener?.('pageshow', resume)
    globalThis.document?.addEventListener('visibilitychange', resume)
    globalThis.document?.addEventListener('resume', resume)
    signal?.addEventListener('abort', stop, { once: true })
  }
  function sync(participants) {
    const missing = participants.some(peer => !peer.isSelf && peer.connected === false)
    if (missing === needed || signal?.aborted) return
    needed = missing
    clearTimeout(timer)
    // A short Wi-Fi interruption may never change navigator.onLine.
    if (needed) {
      const delays = [8000, 12000, 14000, 17000]
      function retry() {
        refresh()
        if (needed && delays.length) timer = setTimeout(retry, delays.shift())
      }
      timer = setTimeout(retry, delays.shift())
    }
  }
  return { join, sync, stop, rediscover }
}

function joinMeetingRoom(appId, rendezvous, password, identity, timing, phase, discovery, signal, lobby) {
  // A provisional open call may lose the room election on a slow lobby.
  // Keep the original start time but observe the replacement transport too.
  timing?.mark(`${phase}Start`)
  const startup = timing && !Object.hasOwn(timing.read(), `${phase}Verified`) ? observeRoomStartup(timing, phase) : null
  if (startup) signal?.addEventListener('abort', startup.stop, { once: true })
  let room
  try {
    const join = discovery ? joinWithLobby : lobby.join
    const Connection = startup?.Connection ?? globalThis.RTCPeerConnection
    room = join({
      appId,
      password,
      identity,
      discovery,
      relayConfig: phase === 'lobby' ? { urls: lobbyRelays, redundancy } : { redundancy },
      rtcConfig: { iceServers: stun, iceTransportPolicy: 'all' },
      rtcPolyfill: phase === 'call' ? callConnection(Connection) : Connection,
      maxReceiveBytes: 4 * 1024 * 1024,
    }, rendezvous)
  } catch (error) {
    startup?.stop()
    throw error
  }
  // A diagnostic observer must not turn a working connection into a failed join.
  try {
    startup?.watch(room)
    if (timing && phase === 'lobby') observeDiscoveryRelay(timing, () => Object.values(getRelaySockets()))
  } catch {
    startup?.stop()
  }
  return room
}

let activeLobbies = 0

export async function connectMeeting(invite, { signal, timing } = {}) {
  signal?.throwIfAborted()
  // Verify the invite locally before signaling opens connections to the discovery relays.
  const organizerKeys = await importOrganizerKeys(invite)
  signal?.throwIfAborted()
  const { identity, release, fresh } = await loadIdentity(invite.roomId, signal)
  const lobby = lobbyRecovery(signal)
  const rendezvous = lobbyRendezvous(invite)
  activeLobbies++
  let released = false
  function releaseIdentity() {
    if (released) return
    released = true
    lobby.stop()
    forgetRoomKeys(invite.secret, lobbyAppId, rendezvous)
    release?.()
    if (--activeLobbies === 0) releasePeerCaches()
  }
  try {
    signal?.throwIfAborted()
    const room = joinMeetingRoom(lobbyAppId, rendezvous, invite.secret, identity, timing, 'lobby', null, signal, lobby)
    if (fresh) {
      try { sessionStorage.setItem(identityPrefix + invite.roomId, exportUserIdentity(identity)) } catch {}
    }
    return {
      room, organizerKeys, syncRecovery: lobby.sync, rediscover: lobby.rediscover, releaseIdentity,
      async joinCall({ id, secret } = {}, { signal: callSignal, discovery } = {}) {
        signal?.throwIfAborted()
        callSignal?.throwIfAborted()
        const rendezvous = await privateCallRendezvous(invite.roomId, { id, secret })
        signal?.throwIfAborted()
        callSignal?.throwIfAborted()
        const activeRoom = joinMeetingRoom(callAppId, rendezvous, secret, identity, timing, 'call', discovery, callSignal)
        callSignal?.addEventListener('abort', () => forgetRoomKeys(secret, callAppId, rendezvous), { once: true })
        return activeRoom
      },
    }
  } catch (error) {
    releaseIdentity()
    throw error
  }
}

export function relayStatus() {
  const states = Object.values(getRelaySockets())
  return { ready: states.filter(socket => socket?.readyState === 1).length, total: states.length || redundancy }
}
