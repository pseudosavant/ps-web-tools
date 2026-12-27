const milestoneLabels = {
  lobbyStart: 'Lobby discovery started',
  relayReady: 'Discovery relay available',
  lobbyNegotiation: 'Lobby connection attempted',
  lobbyConstructed: 'Lobby WebRTC connection created',
  lobbyIce: 'Lobby ICE connected',
  lobbyVerified: 'Lobby peer verified',
  callStart: 'Call discovery started',
  callNegotiation: 'Call connection attempted',
  callConstructed: 'Call WebRTC connection created',
  callIce: 'Call ICE connected',
  callVerified: 'Call peer verified',
  admitted: 'Entered the call',
  mediaPlaying: 'First remote playback',
  audioPlaying: 'First remote audio',
  cameraCaptured: 'Local camera opened',
  cameraPublished: 'Outgoing camera enabled',
  cameraEncoded: 'First encode observed',
  cameraSent: 'First send observed',
  cameraAttached: 'Camera stream attached',
  cameraReceived: 'Displayed frame received',
  cameraDecoded: 'First camera frame loaded',
  cameraPlaying: 'First remote camera video',
  cameraPresented: 'Camera frame sent to display',
  screenPlaying: 'First remote screen share',
}

const roomMilestones = {
  lobby: ['lobbyNegotiation', 'lobbyConstructed', 'lobbyIce', 'lobbyVerified'],
  call: ['callNegotiation', 'callConstructed', 'callIce', 'callVerified'],
}

const relaySampleMs = 100
const relayWatchMs = 30_000
const peerWatchMs = 90_000

export function createStartupTiming(now = () => performance.now()) {
  const started = now()
  const elapsed = () => now() - started
  const values = {}
  // Match the first camera to play with its own attachment, even when
  // several peers join together. Keep no peer identifiers or media samples.
  const attached = new WeakMap()
  const cleanups = new Set()
  let stopped = false
  return {
    elapsed,
    mark(stage, milliseconds = elapsed()) {
      if (stopped || !Object.hasOwn(milestoneLabels, stage) || Object.hasOwn(values, stage) ||
          !Number.isFinite(milliseconds) || milliseconds < 0) return false
      values[stage] = Math.round(milliseconds)
      return true
    },
    // One sender only, even in a large room. These samples are upper
    // bounds, not a measurement of the hardware encoder alone.
    observeSender(sender) {
      if (!this.mark('cameraPublished') || !sender?.getStats) return
      const track = sender.track
      const live = () => !stopped && sender.track === track && track?.readyState === 'live' && track.enabled
      let timer, samples = 0
      const unregister = this.whenStopped(() => clearTimeout(timer))
      const read = async () => {
        if (!live() || globalThis.document?.hidden) return unregister()
        try {
          const reports = await sender.getStats()
          if (!live()) return unregister()
          for (const r of reports.values()) {
            if (r.type !== 'outbound-rtp' || r.kind !== 'video') continue
            if (r.framesEncoded > 0) this.mark('cameraEncoded')
            if (r.framesSent > 0) this.mark('cameraSent')
          }
        } catch { return unregister() }
        if (++samples >= 30 || values.cameraSent !== undefined) return unregister()
        timer = setTimeout(read, samples < 6 ? 150 : 400)
      }
      timer = setTimeout(read, 100)
    },
    observeMedia(event) {
      const media = event.target
      if (stopped || !media.isConnected || !media.srcObject) return
      const audio = media.matches('.media-audio')
      if (!audio && !media.matches('.tile:not(.tile-self) video')) return
      const camera = !audio && !media.closest('.tile-screen')
      const at = elapsed()
      if (event.type === 'loadstart') {
        if (camera && values.cameraPlaying === undefined) attached.set(media.srcObject, { at })
        return
      }
      const stream = media.srcObject
      if (event.type === 'loadeddata') {
        if (camera && attached.has(stream)) attached.get(stream).decoded = at
        return
      }
      if (event.type !== 'playing') return
      this.mark('mediaPlaying', at)
      if (audio) this.mark('audioPlaying', at)
      else if (!camera) this.mark('screenPlaying', at)
      else if (this.mark('cameraPlaying', at)) {
        const info = attached.get(stream)
        if (info) this.mark('cameraAttached', info.at)
        if (info?.decoded !== undefined) this.mark('cameraDecoded', info.decoded)
        if (!media.requestVideoFrameCallback) return
        // The receive timestamp belongs to this exact frame and uses the
        // receiver's monotonic clock. Never subtract another device's time.
        const token = media.requestVideoFrameCallback((time, meta) => {
          unregister()
          if (stopped || !media.isConnected || media.srcObject !== stream) return
          const shown = (meta.presentationTime ?? time) - started
          this.mark('cameraPresented', shown)
          if (meta.receiveTime <= started + shown) this.mark('cameraReceived', meta.receiveTime - started)
        })
        const unregister = this.whenStopped(() => media.cancelVideoFrameCallback?.(token))
      }
    },
    read: () => ({ ...values }),
    whenStopped(cleanup) {
      if (stopped) cleanup()
      else cleanups.add(cleanup)
      return () => cleanups.delete(cleanup)
    },
    stop() {
      if (stopped) return
      stopped = true
      for (const cleanup of cleanups) cleanup()
      cleanups.clear()
    },
  }
}

export function observeDiscoveryRelay(timing, relaySockets) {
  if (Object.hasOwn(timing.read(), 'relayReady')) return
  let timer
  let unregister
  let active = true
  const watched = new Set()
  const end = timing.elapsed() + relayWatchMs
  function stop() {
    active = false
    clearTimeout(timer)
    for (const socket of watched) socket.removeEventListener('open', opened)
    watched.clear()
    unregister?.()
  }
  unregister = timing.whenStopped(stop)
  function opened() {
    timing.mark('relayReady')
    stop()
  }
  function sample() {
    if (!active) return
    for (const socket of relaySockets()) {
      if (socket?.readyState === 1) {
        opened()
        return
      }
      if (socket?.readyState === 0 && typeof socket.addEventListener === 'function' &&
          typeof socket.removeEventListener === 'function' && !watched.has(socket)) {
        watched.add(socket)
        socket.addEventListener('open', opened)
      }
    }
    if (timing.elapsed() < end) timer = setTimeout(sample, relaySampleMs)
    else stop()
  }
  sample()
}

// Trystero exposes peer connections to room listeners after verification.
// Its per-room constructor hook lets us observe ICE without replacing any browser globals.
export function observeRoomStartup(timing, phase, NativeConnection = globalThis.RTCPeerConnection) {
  const [negotiation, constructed, ice, verified] = roomMilestones[phase]
  const observations = new WeakMap()
  const listeners = new Set()
  let active = true
  let firstConnection
  let peerUnsubscribe
  let expiry
  let unregister
  unregister = timing.whenStopped(stop)

  function stop() {
    active = false
    for (const unsubscribe of listeners) unsubscribe()
    listeners.clear()
    clearTimeout(expiry)
    peerUnsubscribe?.()
    peerUnsubscribe = undefined
    firstConnection = undefined
    unregister?.()
  }

  const Connection = typeof NativeConnection === 'function' ? function(config) {
    const started = timing.elapsed()
    const connection = new NativeConnection(config)
    if (!active || typeof connection.addEventListener !== 'function' ||
        typeof connection.removeEventListener !== 'function') return connection
    try {
      // A browser's first native constructor can block before ICE starts.
      // Retain its completion time only for the eventual verified peer.
      const observation = { started, created: timing.elapsed() }
      const removeListener = () => {
        connection.removeEventListener('iceconnectionstatechange', checkIce)
        listeners.delete(removeListener)
      }
      const checkIce = () => {
        if (connection.iceConnectionState === 'connected' || connection.iceConnectionState === 'completed') {
          observation.ice = timing.elapsed()
          removeListener()
          if (firstConnection === connection) {
            timing.mark(ice, observation.ice)
            stop()
          }
        } else if (connection.iceConnectionState === 'failed' || connection.iceConnectionState === 'closed') {
          removeListener()
          if (firstConnection === connection) stop()
        }
      }
      connection.addEventListener('iceconnectionstatechange', checkIce)
      listeners.add(removeListener)
      observations.set(connection, observation)
      checkIce()
    } catch {
      // Older runtimes or wrappers can expose only part of the WebRTC event API.
    }
    return connection
  } : undefined

  return {
    Connection,
    watch(room) {
      if (!active) return
      expiry = setTimeout(stop, peerWatchMs)
      peerUnsubscribe = room.onPeerJoin(({ peerId }) => {
        if (!timing.mark(verified)) return
        const connection = room.getPeers()[peerId]?.connection
        const observation = connection && observations.get(connection)
        if (observation) {
          timing.mark(negotiation, observation.started)
          timing.mark(constructed, observation.created)
          if (observation.ice === undefined && connection.iceConnectionState !== 'failed' &&
              connection.iceConnectionState !== 'closed') {
            // Some browsers report ICE connectivity after Trystero verifies the peer.
            firstConnection = connection
            return
          }
          if (observation.ice !== undefined) timing.mark(ice, observation.ice)
        }
        stop()
      }, { replay: true })
      if (!active) {
        peerUnsubscribe?.()
        peerUnsubscribe = undefined
      }
    },
    stop,
  }
}

// Report measured delays only. This browser cannot tell whether a remote
// camera waited on the sender's encoder, the network or local decoding.
export function startupDelays(values) {
  const native = Math.max(...Object.values(roomMilestones).map(([start, end]) =>
    values[end] >= values[start] ? values[end] - values[start] : 0))
  const camera = values.cameraPlaying - values.cameraAttached
  const delays = []
  if (native >= 1000) delays.push(['This browser took {time} to start WebRTC.', native])
  if (camera >= 1000) delays.push(['Camera playback started {time} after the stream was attached.', camera])
  return delays
}

export function renderStartupTiming(section, timing, translate, locale) {
  const list = section.querySelector('dl')
  const values = timing?.read() ?? {}
  const milestones = Object.entries(values).sort((a, b) => a[1] - b[1])
  section.hidden = !milestones.length
  const key = JSON.stringify([locale, milestones])
  if (list.dataset.timing === key) return
  list.dataset.timing = key
  const duration = new Intl.NumberFormat(locale, { style: 'unit', unit: 'millisecond', unitDisplay: 'short' })
  const note = section.querySelector('[data-startup-delays]')
  const delays = startupDelays(values)
  note.hidden = !delays.length
  note.textContent = delays.map(([message, ms]) => translate(message, { time: duration.format(ms) })).join(' ')
  list.replaceChildren(...milestones.flatMap(([stage, ms]) => {
    // Preserve the original aggregate in saved reports, without a duplicate row.
    if (stage === 'mediaPlaying' && [values.audioPlaying, values.cameraPlaying, values.screenPlaying].includes(ms)) return []
    const term = list.ownerDocument.createElement('dt')
    const value = list.ownerDocument.createElement('dd')
    term.textContent = translate(milestoneLabels[stage])
    value.textContent = duration.format(ms)
    return [term, value]
  }))
}
