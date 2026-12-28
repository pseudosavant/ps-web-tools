import { t } from './i18n.js'
import { isMobileDevice } from './mobile.js'
import { normalizeBlurLevel, normalizeOutputHeight, isXL, availableDetail } from './background-settings.js'
import { detectBackgroundSupport, preferredRenderer, rememberRenderer } from './longpipe-selection.js'
import { AdaptiveVideoQuality, maxVideoFrameRate, processingHeight, profiles } from './video-quality.js'
import { CameraEncoders, sameCodec } from './camera-encoding.js'
import { cameraHealth, checkResolution, hasHeadroom, recoveryRate } from './camera-health.js'

const kinds = ['audio', 'camera', 'screen']
const videoKinds = ['camera', 'screen']
const processingKeys = ['echoCancellation', 'noiseSuppression', 'autoGainControl']
const captureHandle = 'ps-web-tools-meeting'
const captureLabels = { audio: 'microphone', camera: 'camera', screen: 'screen sharing' }
const backgroundModes = ['off', 'blur', 'replace']
const processingCamera = (settings, cap) => settings.mode !== 'off' || settings.autoContrast ||
  settings.whiteBalance || (settings.denoise && (cap || 720) >= 720)
const backgroundErrors = new Set(['unavailable', 'camera-frame', 'model', 'image', 'processing'])
const backgroundRenderers = new Map([['longpipe-webgl', 'webgl'], ['longpipe-webgpu', 'webgpu']])
const backgroundStartupDeadline = 45_000
const cameraRetryDelay = 350
const retryableCameraErrors = new Set([
  'NotReadableError', 'TrackStartError', 'AbortError', 'OverconstrainedError', 'ConstraintNotSatisfiedError'
])
const senderLimitRetryDelay = 10_000
const cameraStallDelay = 4500
const speakerInterval = 180
const speakerHold = 460
const speakerStartLevel = 0.018
const speakerKeepLevel = 0.012
let profileSequence = 0

// addTrack cannot reuse a slot that has already sent. Only retire it
// from the side that observed the other peer sending, after both sides
// negotiated it inactive. A never-used slot can still carry a new mic.
function retireIdleReceivers(pc, received) {
  if (!pc.getTransceivers) return
  const idle = []
  for (const slot of pc.getTransceivers()) {
    if (slot.currentDirection === 'recvonly' || slot.currentDirection === 'sendrecv') received.add(slot)
    else if (slot.currentDirection === 'inactive' && slot.direction === 'recvonly' &&
        !slot.sender.track && received.has(slot) && slot.stop) idle.push(slot)
  }
  // Stopping a transceiver requests another offer. Batch that cost instead
  // of repeating it for every mute, push-to-talk release or camera toggle.
  if (idle.length < 6) return
  for (const slot of idle) {
    received.delete(slot)
    try { slot.stop() } catch { /* Some browsers already retired the slot. */ }
  }
}

function missingInput(error) {
  return error.constraint === 'deviceId' || ['NotFoundError', 'DevicesNotFoundError'].includes(error.name)
}

function inputFailure(kind, error) {
  if (['NotAllowedError', 'PermissionDeniedError', 'SecurityError'].includes(error.name)) {
    return kind === 'audio'
      ? 'Microphone access is blocked. Check your browser and device permissions.'
      : 'Camera access is blocked. Check your browser and device permissions.'
  }
  if (missingInput(error)) {
    return kind === 'audio'
      ? 'No microphone found. Connect one or choose another input.'
      : 'No camera found. Check the connection and try again.'
  }
  return kind === 'audio'
    ? 'The microphone couldn’t start. Close other apps using it or choose another input.'
    : 'The camera couldn’t start. Close other apps or tabs using it and try again.'
}

const preferences = enabled => Object.fromEntries(processingKeys.map(key => [key, enabled]))
const automaticQuality = () => ({ height: null, frameRate: null, bitrate: null })
const mainTracks = (stream, kind) => (kind === 'audio' ? stream?.getAudioTracks() : stream?.getVideoTracks()) ?? []
const microphoneOn = stream => mainTracks(stream, 'audio').some(track => track.readyState === 'live' && track.enabled && !track.muted)
// Edge can leave a receiver track marked muted after renegotiation while
// audio samples are still arriving. Use the current sender's explicit state.
// For older profiles fall back to the receiver flag. Always respect a stopped
// or disabled track and never apply this exception to a local microphone.
function receivingMic(record, track) {
  return track?.readyState === 'live' && track.enabled && (record.active?.microphoneOn ?? !track.muted)
}

const stopTracks = stream => stream?.getTracks().forEach(track => track.stop())

function wrongDevice(track, requested) {
  if (!requested || requested === 'default' || requested === 'communications') return false
  const actual = track.getSettings().deviceId
  return Boolean(actual && actual !== requested)
}

function stopEffect(effect, input) {
  try { effect?.stop?.() } catch { /* Still revoke an orphaned output track. */ }
  if (effect?.track !== input && effect?.track?.readyState === 'live') effect.track.stop()
}

const serialId = value => typeof value === 'string' && value.length > 0 && value.length <= 128
const number = value => Number.isFinite(value) ? value : null

async function loadBackgroundEffect(source, settings) {
  const { createBackgroundEffect } = await import('./background-effects.js').catch(() => {
    throw Object.assign(new Error('Background effect code could not load'), { code: 'model' })
  })
  return createBackgroundEffect(source, settings)
}

function qualityValue(value, min, max) {
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? Math.max(min, Math.min(max, parsed)) : null
}

// A mic change can renegotiate a completely unchanged camera. Rewriting
// the same settings can restart an active hardware encoder for seconds.
// Compare the browser's current limits too. A new answer may have reset them.
function encodingMatches(encoding, limits, codec) {
  for (const key of Object.keys(limits)) if (encoding[key] !== limits[key]) return false
  if (codec === undefined) return true
  if (codec === null) return !encoding.codec
  const active = encoding.codec
  // The negotiated codec has a payload type. The per-encoding dictionary
  // can omit it, but the profile and packetization mode must still match.
  return active && sameCodec(codec, { ...active, payloadType: active.payloadType ?? codec.payloadType })
}

async function setEncodingLimits(sender, limits, preference, codec, force = false) {
  const parameters = sender.getParameters()
  if (!parameters.encodings?.length) return false
  // A new offer may have changed payload types while probing capabilities.
  const current = codec && parameters.codecs?.find(candidate => sameCodec(codec, candidate))
  if (!force && (!preference || parameters.degradationPreference === preference) &&
      parameters.encodings.every(encoding => encodingMatches(encoding, limits, codec))) return true
  for (const encoding of parameters.encodings) {
    Object.assign(encoding, limits)
    if (current) encoding.codec = current
    else if (codec === null) delete encoding.codec
  }
  if (preference) parameters.degradationPreference = preference
  try {
    await sender.setParameters(parameters)
  } catch (error) {
    // Retry without an optional codec if the browser cannot switch it.
    if (current || codec === null) return setEncodingLimits(sender, limits, preference)
    // An unsupported hint should never cost us the resolution or fps caps.
    if (preference) return setEncodingLimits(sender, limits)
    // Preserve the frame-rate ceiling on browsers that reject scaling.
    if (limits.scaleResolutionDownBy !== undefined) {
      const { maxBitrate, maxFramerate } = limits
      return setEncodingLimits(sender, { maxBitrate, maxFramerate })
    }
    throw error
  }
  return true
}

function canUseScreenAudio(video, audio, identifyOwnTab) {
  try {
    const handle = video.getCaptureHandle?.()?.handle
    if (handle === captureHandle) return false
    if (audio.getSettings().restrictOwnAudio === true) return true
    return identifyOwnTab && video.getSettings().displaySurface === 'browser' && typeof video.getCaptureHandle === 'function'
  } catch { return false }
}

const pixels = (width, height) => (width || 0) * (height || 0)

function largestVideoReport(reports, type, matches = () => true) {
  let chosen
  for (const report of reports?.values() ?? []) {
    const kind = report.kind ?? report.mediaType
    if (report.type !== type || (kind && kind !== 'video') || report.active === false || !matches(report)) continue
    if (!chosen || pixels(report.frameWidth, report.frameHeight) > pixels(chosen.frameWidth, chosen.frameHeight)) chosen = report
  }
  return chosen
}

function matchVideoReport(reports, track, connection, sending) {
  const side = sending ? 'sender' : 'receiver'
  const type = sending ? 'outbound-rtp' : 'inbound-rtp'
  const transceiver = connection.getTransceivers?.().find(item => item[side]?.track === track)
  const report = largestVideoReport(reports, type, report => {
    const trackId = sending ? reports.get(report.mediaSourceId)?.trackIdentifier : report.trackIdentifier
    return trackId ? trackId === track.id : transceiver?.mid != null && report.mid === transceiver.mid
  })
  return { report, transceiver, side, type }
}

// A shared effect needs one signal for the whole camera. Keep isolated
// network problems in the existing per-viewer sender controls.
function sampleCameraPressure(batch, record, reports) {
  const camera = record.sent.camera
  if (!camera?.ready || camera.replacing || !['normal', 'pinned'].includes(record.requests?.camera) ||
      record.connection.connectionState !== 'connected') return
  const track = camera.stream.getVideoTracks()[0]
  if (!track?.enabled || track.muted || track.readyState !== 'live') return
  const { report } = matchVideoReport(reports, track, record.connection, true)
  if (!report || (Number.isFinite(report.timestamp) && report.timestamp <= camera.lastPressureTime)) return
  camera.lastPressureTime = report.timestamp
  batch.viewers++
  if (report.qualityLimitationReason === 'cpu') batch.cpu = true
  const remote = reports.get(report.remoteId) ?? (report.id &&
    [...reports.values()].find(r => r.type === 'remote-inbound-rtp' && r.localId === report.id))
  const loss = remote?.fractionLost > 0.05 && (!Number.isFinite(remote.timestamp) || remote.timestamp > (camera.lastLossTime ?? -Infinity))
  if (remote) camera.lastLossTime = remote.timestamp
  if (loss || (report.qualityLimitationReason === 'bandwidth' &&
      camera.motionCameraId === track.id && report.framesPerSecond < 12)) batch.congested++
}

async function videoReport(reports, track, connection, sending) {
  const { report, transceiver, side, type } = matchVideoReport(reports, track, connection, sending)
  if (report) return report
  const endpoint = transceiver?.[side] ?? (sending ? connection.getSenders() : connection.getReceivers()).find(item => item.track === track)
  return largestVideoReport(await endpoint?.getStats?.(), type)
}

function difference(previous, report, key) {
  if (!Number.isFinite(previous?.[key]) || !Number.isFinite(report[key])) return null
  const delta = report[key] - previous[key]
  return delta >= 0 ? delta : null
}

function receivedMicReport(reports, track) {
  for (const report of reports?.values() ?? []) {
    const kind = report.kind ?? report.mediaType
    if (report.type === 'inbound-rtp' && (!kind || kind === 'audio') &&
        (!report.trackIdentifier || report.trackIdentifier === track.id)) return report
  }
  return null
}

function receivedMicLevel(previous, report) {
  if (!report) return 0
  if (previous?.id !== report.id) previous = null
  const duration = difference(previous, report, 'totalSamplesDuration')
  const energy = difference(previous, report, 'totalAudioEnergy')
  if (duration > 0 && energy !== null) return Math.sqrt(energy / duration)
  if (duration === 0 || difference(previous, report, 'packetsReceived') === 0 ||
      difference(previous, report, 'timestamp') === 0) return 0
  return number(report.audioLevel) ?? 0
}

function recentMicLevel(receiver, now) {
  try {
    // The receiver returns the newest source first, but retains old packets for up to 10 seconds.
    const source = receiver?.getSynchronizationSources?.()[0]
    if (!Number.isFinite(source?.timestamp) || !Number.isFinite(source.audioLevel) ||
        source.audioLevel < 0 || source.audioLevel > 1) return null
    const age = now - source.timestamp
    if (age < -speakerInterval || age > 10_000) return null // Incompatible timestamp clock.
    return age < speakerInterval ? source.audioLevel : 0
  } catch {
    return null
  }
}

function updateSpeaking(speaker, level, now) {
  const wasSpeaking = speaker.until > now
  if (level < (wasSpeaking ? speakerKeepLevel : speakerStartLevel)) return false
  speaker.until = now + speakerHold
  return !wasSpeaking
}

function measuredQuality(previous, report, sending) {
  const elapsed = difference(previous, report, 'timestamp')
  const bytes = difference(previous, report, sending ? 'bytesSent' : 'bytesReceived')
  const frames = difference(previous, report, sending ? 'framesEncoded' : 'framesDecoded')
  return {
    width: number(report.frameWidth), height: number(report.frameHeight),
    fps: number(report.framesPerSecond) ?? (elapsed > 0 && frames !== null ? frames * 1000 / elapsed : null),
    kbps: elapsed > 0 && bytes !== null ? bytes * 8 / elapsed : null
  }
}

function captureQuality(stream) {
  const settings = stream?.getVideoTracks()[0]?.getSettings()
  if (!settings) return null
  // A manually paced canvas can report 0 here. Wait for actual RTP counters.
  const fps = settings.frameRate > 0 ? number(settings.frameRate) : null
  return { width: number(settings.width), height: number(settings.height), fps, kbps: null, capture: true }
}

async function updateVideoQuality(metrics, connection, reports, entry, sending) {
  const track = entry?.stream.getVideoTracks()[0]
  if (!track || track.readyState !== 'live') return
  try {
    const report = await videoReport(reports, track, connection, sending)
    if (!report) return metrics.delete(entry)
    const previous = metrics.get(entry)?.report
    const quality = measuredQuality(previous?.id === report.id ? previous : null, report, sending)
    metrics.set(entry, { report, quality })
  } catch { /* Stats may be unavailable for a track during negotiation or disconnect. */ }
}

function connectionStats(record, reports) {
  const { connection } = record
  const sampledAt = Date.now()
  let selected
  let nominated
  let received = 0
  let lost = 0
  let remoteLoss = null
  let jitter = 0
  let hasAudio = false
  let incoming = 0
  let missing = 0
  // Keep just the counters needed for loss estimates between polls.
  const packetSamples = new Map()
  for (const report of reports.values()) {
    if (report.type === 'transport') selected ??= reports.get(report.selectedCandidatePairId)
    if (report.type === 'candidate-pair' && report.nominated && report.state === 'succeeded') nominated ??= report
    const inbound = report.type === 'inbound-rtp'
    const audio = (report.kind ?? report.mediaType) === 'audio'
    if (!inbound && !(audio && report.type === 'remote-inbound-rtp')) continue
    const sample = record.packetSamples?.get(report.id)
    const receivedDelta = difference(sample, report, 'packetsReceived')
    const lostDelta = difference(sample, report, 'packetsLost')
    const { packetsReceived, packetsLost, timestamp } = report
    packetSamples.set(report.id, { packetsReceived, packetsLost, timestamp })
    if (audio) {
      // An unchanged receiver report is not a second warning. A muted
      // incoming mic can also retain its last jitter value indefinitely.
      if (sample && (timestamp <= sample.timestamp ||
          (receivedDelta === 0 && !(lostDelta > 0)))) continue
      hasAudio = true
      if (receivedDelta !== null && lostDelta !== null) {
        received += receivedDelta
        lost += lostDelta
      }
      // Remote reports often have a fraction but no packet total. Do
      // not dilute that uplink signal with a healthy incoming microphone.
      if (!inbound && Number.isFinite(report.fractionLost) && report.fractionLost >= 0 && report.fractionLost <= 1) {
        remoteLoss = Math.max(remoteLoss ?? 0, report.fractionLost * 100)
      }
      jitter = Math.max(jitter, number(report.jitter) ?? 0)
    }
    if (inbound && receivedDelta !== null && lostDelta !== null) {
      incoming += receivedDelta
      missing += lostDelta
    }
  }
  record.packetSamples = packetSamples
  const pair = selected ?? nominated
  const local = reports.get(pair?.localCandidateId)?.candidateType ?? null
  const remote = reports.get(pair?.remoteCandidateId)?.candidateType ?? null
  return {
    sampledAt, state: connection.connectionState, iceState: connection.iceConnectionState,
    route: local === 'relay' || remote === 'relay' ? 'relay' : local && remote ? 'direct' : null,
    localCandidateType: local, remoteCandidateType: remote,
    rttMs: Number.isFinite(pair?.currentRoundTripTime) && pair.currentRoundTripTime >= 0 ? pair.currentRoundTripTime * 1000 : null,
    // One lost packet on a nearly idle stream is too little data for a useful estimate.
    incomingLossPct: incoming + missing >= 20 ? missing * 100 / (incoming + missing) : null,
    audioJitterMs: hasAudio ? jitter * 1000 : null,
    audioLossPct: received + lost >= 20 ? Math.max(remoteLoss ?? 0, lost * 100 / (received + lost)) : remoteLoss
  }
}

export class MeetingMedia extends EventTarget {
  #isAdmitted
  #displayPeers
  #getParticipantId
  #getSessionId
  #createBackgroundEffect
  #backgroundSupport
  #effectCapabilities
  #sessionId = null
  #room = null
  #action = null
  #unsubscribes = []
  #pollTimer = null
  #speakerTimer = null
  #statsChangeTimer = null
  #videoMetrics = new WeakMap()
  #disposed = false
  #records = new Map()
  #tilePreferences = new Map()
  #hiddenCameras = new Set()
  #hiddenSession = null
  #local = { audio: null, camera: null, screen: null }
  #captureEvents = {}
  #captureChecks = {}
  #grantedTracks = new WeakMap()
  #audioRevision = 0
  #cameraInput = null
  #previewDemand = 'normal'
  #cameraError = null
  #microphoneError = null
  #inputDevices = { audio: '', camera: '' }
  #background = { mode: 'off', image: null, blurLevel: 'low', outputHeight: 720, detail: 'auto', denoise: false, renderer: 'webgl' }
  #backgroundStatus = { status: 'idle', backend: null }
  #backgroundWork = null
  #pending = new Map()
  #pushToTalk = null
  #receiving = { camera: true, screen: true }
  #quality = { camera: automaticQuality(), screen: automaticQuality() }
  #hardwareEncoding = true
  #encoders = new CameraEncoders()
  #mobile = isMobileDevice()
  #adaptive = new AdaptiveVideoQuality({ mobile: this.#mobile })
  #modeProcessing = { meeting: preferences(true), music: preferences(false) }
  #music = false
  #handRaised = false
  #ownCaptureKnown = false
  #startup

  constructor({
    isAdmitted = () => false, displayPeers, getSessionId = () => null, getParticipantId = peerId => peerId,
    backgroundEffect = loadBackgroundEffect, backgroundSupport = detectBackgroundSupport, startup = () => null
  } = {}) {
    super()
    this.#startup = startup
    this.#isAdmitted = isAdmitted
    this.#displayPeers = displayPeers
    this.#getParticipantId = getParticipantId
    this.#getSessionId = getSessionId
    this.#createBackgroundEffect = backgroundEffect
    this.#backgroundSupport = backgroundSupport
    this.#markMeetingTab()
  }

  #change() { this.dispatchEvent(new Event('change')) }

  #notice(message) { this.dispatchEvent(new CustomEvent('notice', { detail: message })) }

  #connectionStats(record) {
    const { connectionState: state, iceConnectionState: iceState } = record.connection
    return record.stats.state === state && record.stats.iceState === iceState
      ? record.stats : { state, iceState }
  }

  // Sampling playback does not need to enumerate tracks or read device settings.
  connectionSnapshot() {
    const sessionId = this.#getSessionId()
    const connections = new Map()
    for (const [peerId, record] of this.#records) {
      if (this.#canShare(record, sessionId)) connections.set(peerId, this.#connectionStats(record))
    }
    return connections
  }

  get effectProgress() { return this.#backgroundWork?.effect?.progress }

  getState() {
    const remote = new Map()
    const connections = new Map()
    const speaking = new Set()
    const hiddenCameras = new Set()
    const localVideoQuality = {}
    const sessionId = this.#getSessionId()
    const now = Date.now()
    for (const [peerId, record] of this.#records) {
      if (!this.#canShare(record, sessionId)) continue
      if (this.#hiddenCameras.has(record.participantId)) hiddenCameras.add(peerId)
      const streams = {}
      for (const kind of kinds) {
        const entry = record.incoming[kind]?.get(record.active?.[kind])
        if (!entry || (kind !== 'audio' && !this.#wantsVideo(record, kind))) continue
        if (!mainTracks(entry.stream, kind).some(track => track.readyState === 'live')) continue
        streams[kind] = {
          stream: entry.stream, quality: this.#videoMetrics?.get(entry)?.quality ?? null,
          hasAudio: entry.stream.getAudioTracks().some(track => track.readyState === 'live')
        }
      }
      streams.handRaised = record.active?.handRaised === true
      streams.microphoneOn = Boolean(record.active?.audio && record.active.microphoneOn !== false &&
        (!record.incoming.audio?.has(record.active.audio) || receivingMic(record, streams.audio?.stream.getAudioTracks()[0])))
      if (this.#isSpeaking(record, now)) speaking.add(peerId)
      remote.set(peerId, streams)
      connections.set(peerId, this.#connectionStats(record))
      if (!this.#videoMetrics) continue
      for (const kind of videoKinds) {
        const quality = this.#videoMetrics.get(record.sent[kind])?.quality
        const current = localVideoQuality[kind]
        if (quality && (!current || pixels(quality.width, quality.height) > pixels(current.width, current.height))) {
          localVideoQuality[kind] = quality
        }
      }
    }
    if (this.#videoMetrics) {
      for (const kind of videoKinds) localVideoQuality[kind] ??= captureQuality(this.#local[kind])
    }
    const actualProcessing = this.#local.audio?.getAudioTracks()[0]?.getSettings() ?? {}
    return {
      local: { ...this.#local }, localVideoQuality, remote, connections, speaking,
      inputDevices: { ...this.#inputDevices },
      activeInputDevices: {
        audio: actualProcessing.deviceId ?? '',
        camera: this.#cameraInput?.getVideoTracks()[0]?.getSettings().deviceId ?? ''
      },
      cameraOn: Boolean(this.#cameraInput),
      cameraError: this.#cameraError,
      microphoneError: this.#microphoneError,
      background: {
        mode: this.#background.mode, blurLevel: this.#background.blurLevel,
        outputHeight: this.#background.outputHeight, detail: this.#background.detail, ...this.#backgroundStatus
      },
      receiving: { ...this.#receiving },
      dataSaver: this.#adaptive.dataSaver,
      quality: { camera: { ...this.#quality.camera }, screen: { ...this.#quality.screen } },
      processing: { ...this.#processing },
      actualProcessing,
      localMicrophoneOn: microphoneOn(this.#local.audio),
      handRaised: this.#handRaised,
      pushToTalkActive: Boolean(this.#pushToTalk && (this.#local.audio || this.#pending.has('audio'))),
      music: this.#music,
      screenAvailable: typeof globalThis.navigator?.mediaDevices?.getDisplayMedia === 'function',
      screenAudio: Boolean(this.#local.screen?.getAudioTracks().length),
      interrupted: new Set(kinds.filter(kind => mainTracks(this.#captured(kind), kind).some(track => track.readyState === 'live' && track.muted))),
      pending: new Set(this.#pending.keys()), hiddenCameras
    }
  }

  setRoom(room) {
    if (this.#disposed || this.#room === room) return
    clearInterval(this.#pollTimer)
    for (const unsubscribe of this.#unsubscribes.splice(0)) unsubscribe()
    this.#resetPeers()
    this.#sessionId = null
    this.#room = room
    this.#action = room?.makeAction('meeting-media-v1') ?? null
    if (room) {
      const stopGate = this.#action.onReceive?.(({ peerId, byteLength }) => {
        const record = this.#records.get(peerId)
        return Boolean(this.#room === room && record && byteLength <= 4096 && this.#canShare(record))
      })
      if (stopGate) this.#unsubscribes.push(stopGate)
      this.#unsubscribes.push(
        this.#action.onMessage((data, { peerId }) => {
          if (this.#room === room) this.#onProfile(peerId, data)
        }),
        room.onPeerStream((stream, context) => {
          if (this.#room === room) this.#onStream(stream, context)
        }),
        room.onPeerJoin(() => this.syncPeers()),
        room.onPeerLeave(() => this.syncPeers())
      )
      const page = globalThis.document
      if (page?.addEventListener) {
        const visibility = () => {
          if (page.hidden) {
            // Discard the UI samples and any outstanding receiver reads.
            // Connection health, delivery limits and audio continue normally.
            clearInterval(this.#speakerTimer)
            this.#speakerTimer = null
            for (const record of this.#records.values()) record.speaker = null
            clearTimeout(this.#statsChangeTimer)
            this.#statsChangeTimer = null
            if (this.#videoMetrics) this.#videoMetrics = new WeakMap()
          } else {
            this.#refreshSpeakers(true)
            this.#speakingChanged()
          }
        }
        page.addEventListener('visibilitychange', visibility)
        this.#unsubscribes.push(() => page.removeEventListener('visibilitychange', visibility))
      }
      this.#pollTimer = setInterval(() => void this.#poll(), 1500)
    }
    this.syncPeers()
  }

  syncPeers() {
    const candidate = this.#room ? this.#getSessionId() : null
    const sessionId = serialId(candidate) ? candidate : null
    let changed = this.#sessionId !== sessionId
    if (changed) {
      this.#resetPeers()
      this.#sessionId = sessionId
      // Rekeying can temporarily detach the call and replace every peer ID.
      // Keep local choices for the same authenticated participant and call.
      if (sessionId && this.#hiddenSession !== sessionId) {
        this.#hiddenCameras.clear()
        this.#hiddenSession = sessionId
      }
    }
    const peers = sessionId ? this.#room.getPeers() : {}
    const added = new Set()
    for (const [peerId, record] of this.#records) {
      if (!Object.hasOwn(peers, peerId) || !this.#isAdmitted(peerId) || record.connection !== peers[peerId].connection) {
        this.#forget(record)
        changed = true
      }
    }
    for (const [peerId, peer] of Object.entries(peers)) {
      if (!peer.connection || !this.#isAdmitted(peerId) || this.#records.has(peerId)) continue
      const record = {
        peerId, sessionId, participantId: this.#getParticipantId(peerId) ?? peerId, connection: peer.connection, room: this.#room,
        sent: {}, incoming: {}, active: null, requests: null,
        remoteSequence: -1, lastProfile: '', applying: false, dirty: false,
        packetSamples: null, stats: { state: peer.connection.connectionState }
      }
      this.#records.set(peerId, record)
      const pc = record.connection
      // React immediately to an interrupted path, even if stats are unavailable.
      // Both events can fire for the same transition.
      let previousState = pc.connectionState
      let previousIce = pc.iceConnectionState
      record.connectionChanged = () => {
        if (!this.#canShare(record) || (pc.connectionState === previousState && pc.iceConnectionState === previousIce)) return
        previousState = pc.connectionState
        previousIce = pc.iceConnectionState
        this.#refreshSpeakers()
        this.#change()
      }
      const received = new WeakSet()
      // getParameters().codecs can be empty until the answer is applied.
      record.negotiated = () => {
        if (pc.signalingState !== 'stable' || !this.#canShare(record)) return
        retireIdleReceivers(pc, received)
        if (!record.sent.camera) return
        record.sent.camera.recheckCodecs = true
        record.sent.camera.limit = ''
        this.#schedule(record)
      }
      pc.addEventListener?.('signalingstatechange', record.negotiated)
      pc.addEventListener?.('connectionstatechange', record.connectionChanged)
      pc.addEventListener?.('iceconnectionstatechange', record.connectionChanged)
      // An older camera-only peer may assign video to the first audio slot.
      // With our mic already on, ask for video once they confirm audio-first
      // ordering or the browser finishes negotiating our initial audio.
      if (this.#local.audio && pc.getTransceivers?.().length === 0) {
        record.waitForAudio = () => {
          if (pc.signalingState === 'stable') this.#publishProfile(record)
        }
        pc.addEventListener('signalingstatechange', record.waitForAudio)
      }
      this.#publishProfile(record, true)
      this.#schedule(record)
      changed = true
      added.add(peerId)
    }
    if (added.size) {
      // Authentication is asynchronous. A stream may already exist when this peer becomes admitted.
      const stopReplay = this.#room.onPeerStream((stream, context) => {
        if (added.has(context.peerId)) this.#onStream(stream, context)
      }, { replay: true })
      stopReplay()
    }
    if (changed || !this.#room) {
      this.#updateAudience()
      this.#refreshSpeakers()
      this.#change()
    }
  }

  #canShare(record, sessionId = this.#getSessionId()) {
    return record.sessionId === sessionId && this.#records.get(record.peerId) === record && this.#isAdmitted(record.peerId)
  }

  #resetPeers() {
    clearInterval(this.#speakerTimer)
    this.#speakerTimer = null
    clearTimeout(this.#statsChangeTimer)
    this.#statsChangeTimer = null
    if (this.#backgroundWork) {
      this.#backgroundWork.pressure = null
      this.#backgroundWork.effect?.samplePressure?.(0)
    }
    for (const record of this.#records.values()) this.#forget(record)
    this.#tilePreferences.clear()
  }

  #clearAudioWait(record) {
    if (record.waitForAudio) record.connection.removeEventListener('signalingstatechange', record.waitForAudio)
    record.waitForAudio = null
  }

  #forget(record) {
    this.#records.delete(record.peerId)
    record.connection.removeEventListener?.('signalingstatechange', record.negotiated)
    record.connection.removeEventListener?.('connectionstatechange', record.connectionChanged)
    record.connection.removeEventListener?.('iceconnectionstatechange', record.connectionChanged)
    this.#clearAudioWait(record)
    for (const kind of kinds) {
      for (const entry of record.incoming[kind]?.values() ?? []) entry.events.abort()
      this.#unpublish(record, kind)
    }
  }

  setHandRaised(raised) {
    if (this.#disposed || this.#handRaised === raised) return
    this.#handRaised = Boolean(raised)
    for (const record of this.#records.values()) this.#publishProfile(record)
    this.#change()
  }

  #publishProfile(record, request = false) {
    if (!this.#canShare(record)) return
    const pc = record.connection
    if (record.waitForAudio && (!this.#local.audio || record.audioFirst ||
        (pc.signalingState === 'stable' && pc.getTransceivers().some(item => item.currentDirection)))) {
      this.#clearAudioWait(record)
    }
    const preferences = this.#tilePreferences.get(record.peerId) ?? {}
    const state = {
      wants: Object.fromEntries(videoKinds.map(kind => [kind, this.#wantsVideo(record, kind) && !record.waitForAudio ? (preferences[kind] ?? 'normal') : 'off'])),
      sources: Object.fromEntries(kinds.map(kind => [kind, record.sent[kind]?.ready ? record.sent[kind].stream.id : null])),
      audioFirst: typeof pc.addTransceiver === 'function',
      microphoneOn: microphoneOn(this.#local.audio),
      handRaised: this.#handRaised
    }
    // Ask for a smaller stream without sending device or display details.
    // Older peers ignore the optional hint and still understand the profile.
    if (this.#mobile && state.wants.camera !== 'off') state.wants.compactCamera = true
    if (preferences.galleryCamera && state.wants.camera !== 'off') state.wants.galleryCamera = preferences.galleryCamera
    if (this.#adaptive.dataSaver && state.wants.camera !== 'off') {
      // Leave plain filmstrip thumbnails small. Older peers can ignore
      // the optional gallery hint and still send a low-cost thumbnail.
      if (state.wants.camera !== 'thumbnail' || state.wants.galleryCamera) state.wants.galleryCamera = 'medium'
      state.wants.camera = 'thumbnail'
    }
    const next = JSON.stringify(state)
    if (!request && next === record.lastProfile) return
    record.lastProfile = next
    // A new local controller can resume on a live transport whose remote sequence watermark persists.
    this.#action.send({ ...state, sessionId: record.sessionId, sequence: ++profileSequence, request }, { target: record.peerId }).catch(() => {
      if (record.lastProfile === next) record.lastProfile = ''
    })
  }

  #onProfile(peerId, data) {
    const record = this.#records.get(peerId)
    if (!record || !this.#canShare(record) || data?.sessionId !== record.sessionId ||
        !Number.isSafeInteger(data.sequence) || data.sequence <= record.remoteSequence) return
    if (!data.wants || !data.sources || !videoKinds.every(kind => {
      const mode = data.wants[kind]
      return typeof mode === 'string' && (mode === 'off' || Object.hasOwn(profiles[kind], mode))
    })) return
    if (!kinds.every(kind => data.sources[kind] === null || serialId(data.sources[kind])) ||
        (data.microphoneOn !== undefined && typeof data.microphoneOn !== 'boolean') ||
        (data.handRaised !== undefined && typeof data.handRaised !== 'boolean') ||
        (data.request !== undefined && typeof data.request !== 'boolean')) return
    record.remoteSequence = data.sequence
    record.audioFirst = data.audioFirst === true
    const compactCamera = data.wants.compactCamera === true
    const galleryCamera = ['normal', 'thumbnail'].includes(data.wants.camera) && ['medium', 'large'].includes(data.wants.galleryCamera)
      ? data.wants.galleryCamera : null
    const demandChanged = videoKinds.some(kind => record.requests?.[kind] !== data.wants[kind]) ||
      record.requests?.compactCamera !== compactCamera || record.requests?.galleryCamera !== galleryCamera
    const handRaised = data.handRaised === true
    const raise = handRaised && !record.active?.handRaised
    const unchanged = !demandChanged && record.active.handRaised === handRaised &&
      kinds.every(kind => record.active[kind] === data.sources[kind]) && record.active.microphoneOn === data.microphoneOn
    if (!unchanged) {
      record.requests = { camera: data.wants.camera, screen: data.wants.screen, compactCamera, galleryCamera }
      record.active = { audio: data.sources.audio, camera: data.sources.camera, screen: data.sources.screen, microphoneOn: data.microphoneOn, handRaised }
      // Stop capture bytes immediately while the targeted negotiation removes the stream.
      for (const kind of videoKinds) if (record.requests[kind] === 'off') this.#unpublish(record, kind)
    }
    if (data.request || (record.waitForAudio && record.audioFirst)) {
      record.lastProfile = ''
      this.#publishProfile(record)
    }
    if (unchanged) return
    if (raise && (!record.lastRaise || Date.now() - record.lastRaise > 4000)) {
      record.lastRaise = Date.now()
      this.dispatchEvent(new CustomEvent('handraised', { detail: peerId }))
    }
    if (demandChanged) this.#updateAudience({ changedViewer: record })
    this.#refreshSpeakers()
    this.#change()
  }

  #onStream(stream, { peerId, metadata }) {
    const record = this.#records.get(peerId)
    const kind = metadata?.kind
    if (!record || !this.#canShare(record) || metadata?.sessionId !== record.sessionId || !kinds.includes(kind) || metadata.source !== stream.id) return
    const tracks = stream.getTracks()
    if (kind === 'audio' && (tracks.length !== 1 || tracks[0].kind !== 'audio')) return
    if (kind === 'camera' && (tracks.length !== 1 || tracks[0].kind !== 'video')) return
    if (kind === 'screen' && (stream.getVideoTracks().length !== 1 || stream.getAudioTracks().length > 1)) return
    const incoming = record.incoming[kind] ??= new Map()
    if (incoming.get(stream.id)?.stream !== stream) {
      incoming.get(stream.id)?.events.abort()
      const events = new AbortController()
      incoming.set(stream.id, { stream, events })
      const updated = () => {
        if (record.active?.[kind] !== stream.id || !this.#canShare(record)) return
        if (kind === 'audio') this.#refreshSpeakers()
        this.#change()
      }
      // A renegotiation may change the tracks on the same MediaStream.
      // Detach old listeners immediately, even before a new profile arrives.
      let trackEvents
      const watchTracks = () => {
        trackEvents?.abort()
        trackEvents = new AbortController()
        const { signal } = trackEvents
        for (const track of stream.getTracks()) {
          track.addEventListener('ended', updated, { once: true, signal })
          if (kind === 'audio') {
            track.addEventListener('mute', updated, { signal })
            track.addEventListener('unmute', updated, { signal })
          }
        }
      }
      const membership = () => { watchTracks(); updated() }
      watchTracks()
      events.signal.addEventListener('abort', () => trackEvents.abort(), { once: true })
      stream.addEventListener('removetrack', membership, { signal: events.signal })
      stream.addEventListener('addtrack', membership, { signal: events.signal })
    }
    // The profile and the native track event can arrive in either order. Keep the selected source while a new one arrives.
    for (const source of incoming.keys()) {
      if (incoming.size <= 3) break
      if (source !== stream.id && source !== record.active?.[kind]) {
        incoming.get(source).events.abort()
        incoming.delete(source)
      }
    }
    this.#applyReceiverLatency(record)
    if (kind === 'audio') this.#refreshSpeakers()
    this.#change()
  }

  #desired(record, kind) {
    if (kind !== 'audio' && (!record.requests || record.requests[kind] === 'off')) return []
    const stream = this.#local[kind]
    const granted = this.#grantedTracks.get(stream)
    return granted ? stream.getTracks().filter(track => track.readyState === 'live' && granted.includes(track)) : []
  }

  #schedule(record) {
    record.dirty = true
    if (!record.applying) void this.#apply(record)
  }

  setPreviewDemand(value) {
    if (this.#previewDemand === value) return
    this.#previewDemand = value
    this.#updateProcessingSize()
  }

  #processingHeight() {
    const height = processingHeight(this.#previewDemand, this.#records, this.#backgroundWork?.viewHeight)
    return this.#adaptive.dataSaver ? Math.min(height, 360) : height
  }

  #updateProcessingSize() {
    const work = this.#backgroundWork
    // A pending viewer needs normal cadence before their sender starts.
    // Only an empty room or explicit camera opt-outs mean preview only.
    if (work?.effect?.setPreviewOnly) {
      let preview = true
      for (const record of this.#records.values()) {
        if (record.requests?.camera !== 'off' || record.sent.camera) {
          preview = false
          break
        }
      }
      work.effect.setPreviewOnly(preview)
    }
    if (!work?.effect?.setViewHeight) return
    const next = this.#processingHeight()
    if (next < work.viewHeight) {
      // Opening a panel or changing pins is often temporary. Reduce after
      // the layout settles, restore on the first larger request.
      work.sizeTimer ??= setTimeout(() => {
        work.sizeTimer = null
        if (work !== this.#backgroundWork) return
        work.viewHeight = this.#processingHeight()
        work.effect.setViewHeight(work.viewHeight)
      }, 1500)
      return
    }
    clearTimeout(work.sizeTimer)
    work.sizeTimer = null
    if (next === work.viewHeight) return
    clearTimeout(work.shrinkTimer)
    clearTimeout(work.expandTimer)
    work.previousHeight = work.viewHeight
    work.viewHeight = next
    // A low resolution input might never resize. Release any pending
    // sender updates even when the dimensions stay the same.
    work.expandTimer = setTimeout(() => this.#finishExpansion(work), 500)
    work.effect.setViewHeight(next)
  }

  #finishExpansion(work) {
    if (work !== this.#backgroundWork || !work.expandTimer) return
    clearTimeout(work.expandTimer)
    work.expandTimer = null
    for (const record of this.#records.values()) this.#schedule(record)
  }

  #resizeSenders(work, width, height) {
    if (this.#backgroundWork !== work || !work.effect) return
    clearTimeout(work.shrinkTimer)
    // A cloned canvas track can still report its previous dimensions on
    // the first larger frame. Use the actual processed size for every copy.
    const apply = () => {
      if (work !== this.#backgroundWork) return
      work.dimensions = { width, height }
      for (const record of this.#records.values()) this.#schedule(record)
    }
    if (work.expandTimer) {
      // Change thumbnail scales first. Wait a few frames for the browser
      // to apply them before feeding it the larger image. Otherwise even
      // a single pin can start a full-size encoder for every viewer.
      const timer = work.expandTimer
      apply()
      return new Promise(resolve => setTimeout(resolve, 160)).then(() => {
        if (timer === work.expandTimer) this.#finishExpansion(work)
      })
    }
    // In the other direction, let the last large frames drain before
    // relaxing their scale. Retain the old cap throughout that interval.
    if (work.viewHeight <= 480) work.shrinkTimer = setTimeout(apply, 180)
    else apply()
  }

  #updateAudience({ changedViewer, sourceChanged = false } = {}) {
    this.#updateProcessingSize()
    const tierChanged = this.#adaptive.updateAudience(this.#records.values(), this.#local)
    if (tierChanged || sourceChanged) {
      for (const record of this.#records.values()) this.#schedule(record)
    } else if (changedViewer) this.#schedule(changedViewer)
  }

  async #apply(record) {
    record.applying = true
    try {
      while (record.dirty && this.#canShare(record)) {
        record.dirty = false
        for (const kind of kinds) {
          if (!this.#canShare(record)) break
          const tracks = this.#desired(record, kind)
          // Keep the sender's identity while the replacement graph starts.
          // The old clone is stopped. Off, failure and leave revoke it normally.
          if (kind === 'camera' && record.sent.camera?.replacing && !tracks.length &&
              (record.sent.camera.retireTimer || this.#cameraInput || this.#pending.has('camera')) && record.requests?.camera !== 'off') continue
          const signature = tracks.map(track => track.id).join(' ')
          // A quick on/off can return to the same physical track while its
          // old per-viewer clone is already stopped. It needs a fresh clone.
          if (record.sent[kind]?.signature !== signature || record.sent[kind]?.replacing) {
            if (record.sent[kind]?.replacing && tracks.length === 1) {
              await this.#replaceInput(record, kind, tracks[0])
            } else {
              this.#unpublish(record, kind)
              if (tracks.length) await this.#publish(record, kind, tracks, signature)
            }
          } else if (kind === 'camera' && record.sent.camera?.refresh) {
            record.sent.camera.refresh = false
            await this.#replaceInput(record, kind, tracks[0], true)
          }
          if (kind !== 'audio') await this.#applySenderLimit(record, kind)
        }
        this.#publishProfile(record)
      }
    } finally {
      record.applying = false
      // A handoff can finish between losing permission and the next peer
      // notification. Revoke every sender now so a later rejoin starts clean.
      if (this.#records.get(record.peerId) === record && !this.#canShare(record)) this.syncPeers()
    }
  }

  async #replaceInput(record, kind, source, refresh = false) {
    // Preserve the remote stream and its sender so that both ends can
    // switch devices simultaneously without overlapping renegotiations.
    const published = record.sent[kind]
    clearTimeout(published.retireTimer)
    published.retireTimer = null
    const previous = published.stream.getTracks()[0]
    if (refresh && (!source?.enabled || source.muted || previous.muted || globalThis.document?.hidden)) return
    let clone
    try {
      clone = source.clone()
      // A refresh reuses the already authorized, already published camera.
      // Leave the original attached until its replacement succeeds. This
      // avoids feeding another disabled black frame into a stalled encoder.
      if (!refresh) clone.enabled = false
      if ('contentHint' in clone) clone.contentHint = source.contentHint
      // Keep the replacement in the stream while pending so mute, removal
      // and leave can revoke the new clone immediately.
      published.stream.addTrack(clone)
      if (!refresh) published.stream.removeTrack(previous)
      await record.room.replaceTrack(previous, clone, { target: record.peerId })
      if (!this.#canShare(record) || record.sent[kind] !== published) {
        clone.stop()
        return
      }
      if (!record.connection.getSenders().some(sender => sender.track === clone)) throw new Error('Sender unavailable')
      if (refresh) {
        published.stream.removeTrack(previous)
        previous.stop()
      }
      published.refresh = false
      published.signature = source.id
      if (kind === 'camera') {
        published.encoder = null
        published.recovery = null
        published.limit = ''
        published.limitRetry = null
        published.scaleCheck = null
        await this.#applySenderLimit(record, kind)
      }
      if (this.#canShare(record) && record.sent[kind] === published && clone.readyState === 'live' &&
          this.#desired(record, kind)[0] === source) {
        published.replacing = false
        clone.enabled = true
        published.ready = true
      }
    } catch {
      clone?.stop()
      if (refresh) {
        if (clone) published.stream.removeTrack(clone)
        return
      }
      if (this.#canShare(record) && record.sent[kind] === published) {
        // Browsers can reject a different capture format. Publish normally
        // on the next pass, rechecking current admission and camera state.
        this.#unpublish(record, kind)
        record.dirty = true
      }
    }
  }

  async #publish(record, kind, tracks, signature) {
    const clones = []
    let published
    try {
      for (const track of tracks) {
        const clone = track.clone()
        clones.push(clone)
        if ('contentHint' in clone) clone.contentHint = track.contentHint
        clone.enabled = false
      }
      const stream = new MediaStream(clones)
      published = { stream, signature, ready: false, limit: '' }
      record.sent[kind] = published
      // With simultaneous first offers, Chromium can reject a rollback that
      // reuses the same media section for different RTP header extensions.
      // Keep the first slot audio on both sides, even for a camera-only join.
      // A receive-only slot opens no device and has no track to send.
      const pc = record.connection
      const audioFirst = record.audioFirst || record.active?.microphoneOn || record.active?.audio
      if (audioFirst && kind !== 'audio' && typeof pc.addTransceiver === 'function' && pc.getTransceivers?.().length === 0) {
        pc.addTransceiver('audio', { direction: 'recvonly' })
      }
      await record.room.addStream(stream, { target: record.peerId, metadata: { kind, source: stream.id, sessionId: record.sessionId } })
      if (kind !== 'audio' && this.#canShare(record)) await this.#applySenderLimit(record, kind)
      const desired = this.#desired(record, kind).map(track => track.id).join(' ')
      if (this.#canShare(record) && record.sent[kind] === published && desired === signature) {
        for (const track of clones) track.enabled = true
        published.ready = true
        if (kind === 'camera') this.#startup()?.observeSender(pc.getSenders().find(s => s.track === clones[0]))
      } else {
        if (record.sent[kind] === published) delete record.sent[kind]
        this.#removePublication(record, published)
      }
    } catch {
      if (this.#canShare(record) && record.sent[kind] === published) {
        delete record.sent[kind]
        if (kind === 'audio') this.#clearAudioWait(record)
        this.#notice(t('A direct {source} connection could not be opened.', { source: t(captureLabels[kind]) }))
      }
      if (published) this.#removePublication(record, published)
      else for (const track of clones) track.stop()
    }
  }

  #unpublish(record, kind) {
    const published = record.sent[kind]
    if (!published) return
    delete record.sent[kind]
    this.#removePublication(record, published)
  }

  #removePublication(record, published) {
    clearTimeout(published.retireTimer)
    stopTracks(published.stream)
    try {
      Promise.resolve(record.room.removeStream(published.stream, { target: record.peerId })).catch(() => {})
    } catch { /* The transport can close before media is removed. */ }
  }

  setHardwareEncoding(enabled) {
    if (this.#disposed || Boolean(enabled) === this.#hardwareEncoding) return
    this.#hardwareEncoding = Boolean(enabled)
    for (const record of this.#records.values()) {
      if (!record.sent.camera) continue
      record.sent.camera.encoder = null
      record.sent.camera.recovery = null
      this.#schedule(record)
    }
  }

  #cameraCodec(record, published, sender, size) {
    if (!globalThis.navigator?.mediaCapabilities?.encodingInfo) return
    const key = JSON.stringify(size)
    const previous = published.encoder
    if ((previous?.key === key && !published.recheckCodecs) ||
        published.limitRetry?.until > Date.now()) return previous?.codec
    if (record.connection.signalingState && record.connection.signalingState !== 'stable') return
    let codecs
    try { codecs = sender.getParameters().codecs } catch { return }
    published.recheckCodecs = false
    // Retain the selected profile and any in-progress recovery only if the
    // entire negotiated list still matches, including order and payloads.
    if (previous?.key === key && codecs?.length && codecs.length === previous.codecs?.length &&
        codecs.every((codec, i) => sameCodec(codec, previous.codecs[i]))) return previous.codec
    // While a new size is being checked, keep the current selection live.
    const current = previous?.codec && codecs?.find(codec => sameCodec(codec, previous.codec))
    const decision = published.encoder = { key, size, codecs, codec: current }
    if (!codecs?.length) return
    const preferred = published.recovery?.selected
    if (preferred) codecs = [...codecs].sort((a, b) => Number(sameCodec(b, preferred)) - Number(sameCodec(a, preferred)))
    void this.#encoders.choose(codecs, size, this.#hardwareEncoding).then(codec => {
      // A publish, renegotiation, preference change or leave can overtake
      // the result. Only the current camera may update its own sender.
      if (!this.#canShare(record) || record.sent.camera !== published || published.encoder !== decision) return
      decision.codec = codec ?? (published.selectedCodec || previous?.codec ? null : undefined)
      if (decision.codec !== undefined) this.#schedule(record)
    }).catch(() => {})
    return decision.codec
  }

  #checkEncoder(record, camera, reports, report, stressed) {
    const decision = camera.encoder
    const recovery = camera.recovery
    const allowed = !stressed && this.#hardwareEncoding && !camera.replacing &&
      record.connection.signalingState === 'stable' && record.connection.connectionState === 'connected'
    // Hold the conservative cap for one poll before and one poll after the
    // switch. Restore the current adaptive limit even if the report vanished.
    if (recovery?.cap) {
      if (allowed && decision === recovery.decision && !recovery.selected && report?.codecId === recovery.id &&
          report.timestamp > recovery.at && hasHeadroom(reports, report, recovery.cap)) {
        decision.codec = recovery.selected = recovery.alternate
      } else {
        recovery.cap = null
      }
      this.#schedule(record)
      return
    }
    if (recovery || !allowed || !report || !decision?.codec ||
        reports.get(report.codecId)?.payloadType !== decision.codec.payloadType) return
    const cap = recoveryRate(camera, reports, report)
    if (!cap) return
    const sender = record.connection.getSenders().find(s => s.track === camera.stream.getVideoTracks()[0])
    let parameters
    try { parameters = sender?.getParameters() } catch { return }
    if (!parameters?.codecs || parameters.encodings?.length !== 1) return
    // Attempt once per publication. No renegotiation, replacement capture,
    // new connection, software fallback or change to screen sharing.
    const observed = record.stats
    const attempt = camera.recovery = { decision, id: report.codecId, at: report.timestamp }
    void this.#encoders.alternate(parameters.codecs, decision.size, decision.codec).then(alternate => {
      if (!alternate || !this.#canShare(record) || record.sent.camera !== camera || camera.recovery !== attempt ||
          record.stats !== observed || Date.now() - observed.sampledAt > 1500 ||
          camera.encoder !== decision || camera.replacing || record.connection.signalingState !== 'stable') return
      attempt.alternate = alternate
      attempt.cap = cap
      this.#schedule(record)
    }).catch(() => {})
  }

  async #applySenderLimit(record, kind) {
    const published = record.sent[kind]
    if (!published || !this.#canShare(record)) return
    const cap = this.#adaptive.limits(record, kind, this.#quality[kind])
    if (!cap) return
    const track = published.stream.getVideoTracks()[0]
    const sender = record.connection.getSenders().find(item => item.track === track)
    if (!sender) return
    let settings = track.getSettings()
    const work = kind === 'camera' && this.#backgroundWork
    if (work?.effect && work.effect.track.id === published.signature) {
      if (work.expandTimer && published.ready && published.limit && cap.height > work.previousHeight) return
      if (work.dimensions) settings = { ...settings, ...work.dimensions }
    }
    // Camera profiles use the short edge (720p, 1080p). Phones can swap
    // width and height on rotation. Scaling by the long edge in portrait
    // would resize the encoder mid-call and reduce 360p to about 202p.
    // A screen's vertical pixel budget is independent of camera orientation.
    const height = kind === 'camera' && settings.width > 0 && settings.height > 0
      ? Math.min(settings.width, settings.height) : settings.height || cap.height
    // A static screen, thumbnail or intentionally slow camera can have
    // very few outgoing frames without indicating congestion.
    // A manually paced canvas reports a zero capture rate even while moving.
    const fps = settings.frameRate === 0 && this.#backgroundWork && kind === 'camera'
      ? this.#cameraInput?.getVideoTracks()[0]?.getSettings().frameRate : settings.frameRate
    published.motionCameraId = kind === 'camera' && Math.min(fps ?? cap.frameRate, cap.frameRate) > 12
      ? track.id : null
    const limit = {
      scaleResolutionDownBy: Math.max(1, height / cap.height),
      maxFramerate: cap.frameRate, maxBitrate: cap.bitrate * 1000
    }
    // Without a preference Edge can spend most of the first minute at
    // half resolution, even on a fast local connection. Restore balanced
    // adaptation when a smaller or congested stream replaces the HD one.
    const detail = kind === 'camera' && this.#adaptive.preferDetail(record, Math.min(height, cap.height), cap.bitrate)
    const codec = kind === 'camera' && this.#cameraCodec(record, published, sender, {
      width: Math.ceil((settings.width || height * 16 / 9) / limit.scaleResolutionDownBy),
      height: Math.ceil((settings.height || height) / limit.scaleResolutionDownBy),
      framerate: Math.min(fps || cap.frameRate, cap.frameRate), bitrate: limit.maxBitrate
    })
    if (kind === 'camera' && published.recovery?.cap && published.encoder === published.recovery.decision) {
      limit.maxBitrate = Math.min(limit.maxBitrate, published.recovery.cap)
    }
    const key = JSON.stringify([limit, detail, codec === null ? 'auto' : codec])
    const retry = published.limitRetry
    if (published.limit === key || (retry?.key === key && retry.until > Date.now())) return
    try {
      const preference = detail ? 'maintain-resolution' : published.detail ? 'balanced' : null
      const force = published.forceLimit
      published.forceLimit = false
      if (await setEncodingLimits(sender, limit, preference, codec, force)) {
        published.limit = key
        if (kind === 'camera' && codec !== undefined) published.selectedCodec = !!codec
        published.detail = detail
      }
    } catch {
      // Some browsers implement bitrate limits without the video scaling controls.
      try {
        if (await setEncodingLimits(sender, { maxBitrate: limit.maxBitrate })) published.limit = key
      } catch {
        // Keep streaming and give a busy or incompatible sender time before trying the same settings again.
        published.limitRetry = { key, until: Date.now() + senderLimitRetryDelay }
      }
    }
  }

  get #processing() { return this.#modeProcessing[this.#music ? 'music' : 'meeting'] }

  #audioSettings() {
    const desired = { ...this.#processing }
    if (this.#music) {
      desired.latency = { ideal: 0.01 }
      desired.channelCount = { ideal: 2 }
    }
    return desired
  }

  #cameraSettings(fallback = false) {
    const mobileEffect = processingCamera(this.#background, this.#quality.camera.height) && this.#mobile
    const { height, frameRate } = this.#quality.camera
    const rows = fallback ? Math.min(height ?? 480, 480) : height ?? (mobileEffect ? this.#background.outputHeight : 1080)
    const fps = fallback ? Math.min(frameRate ?? 24, 24) : frameRate ?? maxVideoFrameRate
    return { width: { ideal: Math.round(rows * (fallback ? 4 / 3 : 16 / 9)) }, height: { ideal: rows }, frameRate: { ideal: fps, max: maxVideoFrameRate } }
  }

  async #openCamera(token, deviceId) {
    const devices = globalThis.navigator?.mediaDevices
    if (!devices?.getUserMedia) throw new DOMException('Camera unavailable', 'SecurityError')
    try {
      const video = this.#cameraSettings()
      if (deviceId) video.deviceId = { exact: deviceId }
      const stream = await devices.getUserMedia({ audio: false, video })
      if (this.#pending.get('camera') !== token || this.#disposed) {
        stopTracks(stream)
        return null
      }
      const track = stream.getVideoTracks()[0]
      if (track?.readyState === 'live') {
        // Permission may have stayed open while the output preference changed.
        if (this.#mobile && video.height.ideal !== this.#cameraSettings().height.ideal) void this.#updateCameraHeight(track)
        return stream
      }
      stopTracks(stream)
      deviceId ||= track?.getSettings?.().deviceId
    } catch (error) {
      if (!retryableCameraErrors.has(error.name) || error.constraint === 'deviceId') throw error
    }
    // A driver may still be releasing a previous capture. Retry once within this request.
    await new Promise(resolve => setTimeout(resolve, cameraRetryDelay))
    if (this.#pending.get('camera') !== token || this.#disposed) return null
    const video = this.#cameraSettings(true)
    if (deviceId) video.deviceId = { exact: deviceId }
    return devices.getUserMedia({ audio: false, video })
  }

  async #updateCameraHeight(track) {
    try { await track.applyConstraints(this.#cameraSettings()) } catch { /* Keep the available source resolution. */ }
  }

  #markMeetingTab() {
    try {
      const devices = globalThis.navigator?.mediaDevices
      if (devices?.setCaptureHandleConfig) {
        devices.setCaptureHandleConfig({ handle: captureHandle, permittedOrigins: [location.origin] })
        this.#ownCaptureKnown = true
      }
    } catch { this.#ownCaptureKnown = false }
  }

  #captured(kind) { return kind === 'camera' ? this.#cameraInput : this.#local[kind] }

  // A stream's membership can change. Keep the original grant as the
  // publication boundary even before an addtrack event reaches the page.
  #registerTracks(stream, signal) {
    const granted = stream.getTracks()
    this.#grantedTracks.set(stream, granted)
    stream.addEventListener('addtrack', () => {
      for (const track of stream.getTracks()) if (!granted.includes(track)) {
        track.stop()
        stream.removeTrack(track)
      }
    }, { signal })
  }

  // A suspended page may miss the final source event. Reconcile only
  // existing captures on return. Never request a new input from here.
  checkCapture() {
    for (const kind of kinds) this.#captureChecks[kind]?.()
    const work = this.#backgroundWork
    if (work?.effect?.track?.readyState === 'ended') this.#backgroundFailed(work, { code: 'processing' })
  }

  #resetInput(kind) {
    // A disconnected headset must never turn on the built-in mic by itself.
    // Reset only this tab's selection and wait for another explicit start.
    this.#inputDevices[kind] = ''
    return kind === 'audio'
      ? 'Selected microphone unavailable. Retry to use the default microphone.'
      : 'Camera unavailable. Retry to use the default camera.'
  }

  async setInputDevice(kind, deviceId) {
    if (this.#disposed || !Object.hasOwn(this.#inputDevices, kind) || typeof deviceId !== 'string' ||
        this.#pending.has(kind)) return false
    this.#captureChecks[kind]?.()
    if (this.#inputDevices[kind] === deviceId) return true
    const stream = this.#captured(kind)
    // Choosing a source is never permission to turn on a muted or idle device.
    if (!stream || (deviceId && mainTracks(stream, kind)[0]?.getSettings().deviceId === deviceId)) {
      this.#inputDevices[kind] = deviceId
      if (kind === 'camera') this.#cameraError = null
      if (kind === 'audio') this.#microphoneError = null
      this.#change()
      return true
    }
    return this.#startInput(kind, deviceId)
  }

  #startInput(kind, replacement) {
    const deviceId = replacement ?? this.#inputDevices[kind]
    if (kind === 'camera') return this.#capture(kind, token => this.#openCamera(token, deviceId), null, replacement)
    return this.#capture(kind, () => {
      const audio = this.#audioSettings()
      if (deviceId) audio.deviceId = { exact: deviceId }
      return navigator.mediaDevices.getUserMedia({ audio, video: false })
    }, stream => {
      const track = stream.getAudioTracks()[0]
      if ('contentHint' in track) track.contentHint = this.#music ? 'music' : 'speech'
    }, replacement)
  }

  async #capture(kind, getStream, prepare, replacement) {
    if (this.#disposed) return false
    if (replacement === undefined && (this.#captured(kind) || this.#pending.has(kind))) {
      // Only Windows Edge showed long hardware restarts in the browser
      // comparison. Elsewhere remove the sender on every toggle as usual.
      const quickRestart = kind === 'camera' && this.#cameraInput && !this.#mobile &&
        this.#hardwareEncoding && /Windows.*\bEdg\//.test(globalThis.navigator?.userAgent)
      this.#release([kind], false, quickRestart)
      return false
    }
    const token = Symbol(kind)
    const audioRevision = this.#audioRevision
    if (kind === 'camera') this.#cameraError = null
    if (kind === 'audio') this.#microphoneError = null
    this.#pending.set(kind, token)
    // Phones may only allow a single physical camera at a time. Elsewhere,
    // keep the current input live until the new one has actually opened.
    if (replacement !== undefined && kind === 'camera' && this.#mobile) {
      this.#retireCapture(kind, true)
      for (const record of this.#records.values()) this.#publishProfile(record)
      this.#updateAudience()
    }
    this.#change()
    let stream
    try {
      // A saved effect can outlive GPU support. Check before requesting camera access.
      if (kind === 'camera' && !this.#cameraInput && processingCamera(this.#background, this.#quality.camera.height)) {
        const support = await this.#backgroundSupport()
        const { webgl, webgpu } = support
        if (this.#pending.get(kind) !== token || this.#disposed) return false
        this.#effectCapabilities = support
        // A saved preference can start the camera before Settings opens.
        const detail = this.#background.mode === 'off' ? 'auto' : availableDetail(this.#background.detail, support, this.#mobile)
        if (!isXL(detail)) {
          this.#background = { ...this.#background, detail, renderer: preferredRenderer(this.#background.mode, support, this.#mobile) }
        }
        if (!webgl && !webgpu && this.#background.mode !== 'off') {
          this.#backgroundStatus = { status: 'error', backend: null, error: 'unavailable' }
          this.#notice('Camera processing failed. Camera off.')
          return false
        }
      }
      // A change listener can synchronously cancel a pending request.
      if (this.#pending.get(kind) !== token || this.#disposed) return false
      stream = await getStream(token)
      if (this.#pending.get(kind) !== token || this.#disposed) {
        stopTracks(stream)
        return false
      }
      // A picker can resolve after the user has already ended the share.
      // Never retain or publish its audio without a live screen track.
      const track = mainTracks(stream, kind)[0]
      if (track?.readyState !== 'live') throw new Error('No live input track')
      // Only a display share may include audio alongside its main track.
      for (const extra of stream.getTracks()) {
        if (extra === track || (kind === 'screen' && extra.kind === 'audio')) continue
        extra.stop()
        stream.removeTrack(extra)
      }
      if (kind !== 'screen') {
        const requested = replacement ?? this.#inputDevices[kind]
        if (wrongDevice(track, requested)) {
          throw new DOMException('Selected input unavailable', 'NotFoundError')
        }
        prepare?.(stream)
        if (replacement !== undefined) {
          if (this.#captured(kind)) this.#retireCapture(kind, true)
          this.#inputDevices[kind] = replacement
        }
      }
      if (kind === 'camera') {
        this.#cameraInput = stream
        this.#startup()?.mark('cameraCaptured')
      }
      else this.#local[kind] = stream
      const events = this.#captureEvents[kind] = new AbortController()
      const { signal } = events
      const verifyAudio = kind === 'screen' ? prepare(stream, signal) : null
      if (signal.aborted) return false
      this.#registerTracks(stream, signal)
      this.#watchCapture(kind, stream, track, token, signal, verifyAudio)
      if (kind === 'camera') void this.#refreshCamera()
      else this.#updateAudience({ sourceChanged: true })
      if (kind === 'audio' && audioRevision !== this.#audioRevision) void this.#applyAudioSettings()
      return true
    } catch (error) {
      if (stream && this.#captured(kind) === stream) this.#retireCapture(kind)
      else stopTracks(stream)
      if (this.#pending.get(kind) === token) {
        const label = captureLabels[kind]
        const denied = ['NotAllowedError', 'PermissionDeniedError'].includes(error.name)
        if (kind === 'camera' || kind === 'audio') {
          const message = replacement === undefined && this.#inputDevices[kind] && missingInput(error)
            ? this.#resetInput(kind) : inputFailure(kind, error)
          // A failed switch can leave the previous input working.
          if (kind === 'camera' && !this.#cameraInput) this.#cameraError = message
          if (kind === 'audio' && !this.#local.audio) this.#microphoneError = message
          this.#notice(t(message))
        } else {
          this.#notice(t(denied ? 'Permission for {source} was canceled or blocked.' : 'This device could not start {source}.', { source: t(label) }))
        }
      }
      return false
    } finally {
      if (this.#pending.get(kind) === token) {
        this.#pending.delete(kind)
        if (kind === 'audio' && !this.#local.audio) this.#pushToTalk = null
        if (kind === 'camera' && replacement !== undefined && !this.#cameraInput) this.#hideCamera()
      }
      this.#change()
    }
  }

  #watchCapture(kind, stream, track, token, signal, verifyAudio) {
    const ended = () => {
      if (this.#captured(kind) !== stream) return
      // An old input can disappear while its replacement is opening.
      // An explicit mute, key release or leave still cancels that request.
      const switching = this.#pending.has(kind) && this.#pending.get(kind) !== token
      this.#release([kind], switching)
      if (switching) return
      if (this.#inputDevices[kind]) {
        const message = this.#resetInput(kind)
        if (kind === 'audio') this.#microphoneError = message
        else this.#cameraError = message
        this.#notice(t(message))
        this.#change()
        return
      }
      const label = captureLabels[kind]
      this.#notice(kind === 'screen' ? 'Screen sharing stopped.' : t('The {source} stopped. You can turn it on again when the device is available.', { source: t(label) }))
    }
    const check = this.#captureChecks[kind] = () => {
      if (this.#captured(kind) !== stream) return false
      if (track.readyState === 'live' && stream.getTracks().includes(track) && !wrongDevice(track, this.#inputDevices[kind])) {
        verifyAudio?.()
        return true
      }
      // A removed live track is absent when we release the stream.
      if (track.readyState === 'live') track.stop()
      ended()
      return false
    }
    const updated = () => {
      if (!check()) return
      if (kind === 'audio') {
        for (const record of this.#records.values()) this.#publishProfile(record)
      }
      this.#change()
    }
    track.addEventListener('ended', ended, { once: true, signal })
    track.addEventListener('mute', updated, { signal })
    track.addEventListener('unmute', updated, { signal })
    track.addEventListener('configurationchange', check, { signal })
    stream.addEventListener('removetrack', check, { signal })
    stream.addEventListener('inactive', check, { signal })
  }

  #retireCapture(kind, replacing = false, quickRestart = false) {
    const stream = this.#captured(kind)
    this.#captureEvents[kind]?.abort()
    delete this.#captureEvents[kind]
    delete this.#captureChecks[kind]
    this.#local[kind] = null
    if (kind === 'audio') this.#microphoneError = null
    if (kind === 'camera') {
      this.#cameraInput = null
      this.#cameraError = null
      this.#stopBackground()
      this.#backgroundStatus = { status: 'idle', backend: null }
    }
    stopTracks(stream)
    for (const record of this.#records.values()) {
      const published = record.sent[kind]
      // A hardware encoder can take seconds to initialize. On an explicit
      // camera toggle stop every track and announce camera off immediately.
      // Keep only the existing sender briefly for a same-call restart.
      if (quickRestart && published?.ready && !published.replacing && published.selectedCodec &&
          record.room.replaceTrack && this.#canShare(record)) {
        published.ready = false
        published.replacing = true
        stopTracks(published.stream)
        published.retireTimer = setTimeout(() => {
          if (record.sent[kind] === published && published.retireTimer) this.#unpublish(record, kind)
        }, 12000)
      } else if (replacing && published?.ready && record.room.replaceTrack) {
        published.replacing = true
        stopTracks(published.stream)
      } else this.#unpublish(record, kind)
    }
  }

  #release(captures, keepRequest = false, quickRestart = false) {
    for (const kind of captures) {
      if (!keepRequest) {
        if (kind === 'audio') this.#pushToTalk = null
        this.#pending.delete(kind)
      }
      this.#retireCapture(kind, false, quickRestart)
    }
    for (const record of this.#records.values()) this.#publishProfile(record)
    this.#updateAudience()
    this.#change()
  }

  releaseCapture() { this.#release(kinds) }

  #stopBackground() {
    const work = this.#backgroundWork
    this.#backgroundWork = null
    clearTimeout(work?.startupTimer)
    clearTimeout(work?.sizeTimer)
    clearTimeout(work?.expandTimer)
    clearTimeout(work?.shrinkTimer)
    work?.controller.abort()
    stopEffect(work?.effect, work?.input)
  }

  #hideCamera(replacing = false) {
    this.#local.camera = null
    for (const record of this.#records.values()) {
      const published = record.sent.camera
      if (replacing && published?.ready && record.room.replaceTrack) {
        published.replacing = true
        stopTracks(published.stream)
      } else this.#unpublish(record, 'camera')
      this.#publishProfile(record)
    }
    this.#updateAudience()
  }

  #backgroundFailed(work, error) {
    if (this.#backgroundWork !== work) return
    let reason = backgroundErrors.has(error?.code) ? error.code : 'processing'
    // A missing alternative after device loss does not rule out retrying
    // the renderer that worked earlier.
    if (reason === 'unavailable' && work.excludeRenderer) reason = 'processing'
    if (this.#backgroundStatus.status === 'active' && !work.excludeRenderer &&
        (reason === 'processing' || reason === 'unavailable')) {
      // Revoke every copy immediately. Only the other renderer can resume video.
      const renderer = work.renderer === 'webgl' ? 'webgpu' : 'webgl'
      void this.#refreshCamera({ renderer, excludeRenderer: work.renderer })
      return
    }

    // Color and grain are cosmetic. Their failure must never prevent an
    // ordinary camera call. A selected background must still fail closed.
    if (this.#background.mode === 'off' && this.#cameraInput?.getVideoTracks()[0]?.readyState === 'live') {
      void this.#refreshCamera({ bypass: true })
      return
    }
    this.#hideCamera()
    this.#retireCapture('camera')
    this.#backgroundStatus = { status: 'error', backend: null, error: reason }
    this.#change()
    this.#notice('Camera processing failed. Camera off.')
  }

  async #refreshCamera({ renderer = this.#background.renderer, excludeRenderer, bypass = false } = {}) {
    const source = this.#cameraInput
    if (this.#backgroundWork) this.#hideCamera(!!source)
    this.#stopBackground()
    const needed = processingCamera(this.#background, this.#quality.camera.height)
    const support = this.#effectCapabilities
    const skip = this.#background.mode === 'off' && (bypass || (support && !support.webgl && !support.webgpu))
    if (!source || !needed || skip) {
      this.#backgroundStatus = { status: source && needed && skip ? 'bypassed' : 'idle', backend: null }
      if (this.#local.camera !== source) {
        this.#local.camera = source
        this.#updateAudience({ sourceChanged: true })
      }
      this.#change()
      return
    }

    // Revoke every copy synchronously so a delayed negotiation cannot send raw frames.
    if (this.#local.camera) this.#hideCamera(true)
    else for (const record of this.#records.values()) this.#publishProfile(record)
    // A fixed-resolution camera can ignore capture constraints. Respect a
    // low sender cap even if the camera still supplies high-resolution video.
    const denoise = this.#background.denoise && (this.#quality.camera.height || 720) >= 720
    const work = { controller: new AbortController(), effect: null, excludeRenderer, denoise,
      viewHeight: this.#processingHeight() }
    this.#backgroundWork = work
    this.#backgroundStatus = { status: 'loading', backend: null }
    const settings = {
      ...this.#background,
      renderer, excludeRenderer, denoise,
      viewHeight: work.viewHeight,
      onOutputResize: (width, height) => this.#resizeSenders(work, width, height),
      signal: work.controller.signal,
      onError: error => this.#backgroundFailed(work, error),
      onMaskChange: width => {
        if (this.#backgroundWork !== work || !work.effect || !isXL(settings.detail)) return
        this.#backgroundStatus.maskWidth = width
        this.#change()
      }
    }
    this.#change()

    try {
      if (this.#backgroundWork !== work) return
      const input = source.getVideoTracks()[0]
      work.input = input
      if (input?.readyState !== 'live') {
        this.#backgroundFailed(work, { code: 'camera-frame' })
        return
      }
      work.startupTimer = setTimeout(() => this.#backgroundFailed(work, { code: 'model' }), backgroundStartupDeadline)
      const effect = await this.#createBackgroundEffect(input, settings)
      if (this.#backgroundWork !== work) {
        stopEffect(effect, input)
        return
      }
      work.effect = effect
      if (!this.#captureChecks.camera?.()) return
      work.renderer = backgroundRenderers.get(effect.backend)
      if (!work.renderer || work.renderer === excludeRenderer || effect.track === input ||
          effect.track?.kind !== 'video' || effect.track.readyState !== 'live') {
        throw new Error('Processed camera unavailable')
      }
      if (settings.mode === 'blur' && settings.blurLevel !== this.#background.blurLevel) {
        effect.setBlurLevel?.(this.#background.blurLevel)
      }
      if (settings.outputHeight !== this.#background.outputHeight) effect.setOutputHeight?.(this.#background.outputHeight)
      if (work.renderer !== this.#background.renderer && !isXL(settings.detail)) {
        rememberRenderer(settings.mode, work.renderer)
        this.#background.renderer = work.renderer
      }
      effect.track.addEventListener('ended', settings.onError, { once: true, signal: work.controller.signal })
      this.#local.camera = new MediaStream([effect.track])
      this.#registerTracks(this.#local.camera, work.controller.signal)
      this.#backgroundStatus = { status: 'active', backend: effect.backend }
      if (settings.mode !== 'off' && isXL(settings.detail)) this.#backgroundStatus.maskWidth = effect.maskWidth
      this.#updateAudience({ sourceChanged: true })
      this.#change()
    } catch (error) {
      this.#backgroundFailed(work, error)
    } finally {
      clearTimeout(work.startupTimer)
    }
  }

  setBackground({ mode = 'off', image = null, blurLevel, outputHeight, detail, denoise, autoContrast, whiteBalance } = {}) {
    if (this.#disposed || !backgroundModes.includes(mode)) return
    detail = mode === 'off' ? 'auto' : availableDetail(detail, this.#effectCapabilities, this.#mobile)
    const next = {
      mode, image, blurLevel: normalizeBlurLevel(blurLevel), outputHeight: normalizeOutputHeight(outputHeight),
      detail, denoise: denoise === true,
      autoContrast: autoContrast === true, whiteBalance: whiteBalance === true,
      renderer: detail === 'xl' ? 'webgl' : detail === 'xl-webgpu' ? 'webgpu' : preferredRenderer(mode, this.#effectCapabilities, this.#mobile)
    }
    const previous = this.#background
    this.#background = next
    const resized = next.outputHeight !== previous.outputHeight
    if (resized && this.#mobile && this.#cameraInput && processingCamera(next, this.#quality.camera.height) && !this.#quality.camera.height) {
      void this.#updateCameraHeight(this.#cameraInput.getVideoTracks()[0])
    }
    if (next.mode === previous.mode && next.image === previous.image && next.detail === previous.detail &&
        next.renderer === previous.renderer && next.denoise === previous.denoise &&
        next.autoContrast === previous.autoContrast && next.whiteBalance === previous.whiteBalance) {
      const effect = this.#backgroundWork?.effect
      if (resized && this.#backgroundWork) {
        this.#backgroundWork.pressure = null
        effect?.setOutputHeight?.(next.outputHeight)
      }
      if (mode === 'blur' && next.blurLevel !== previous.blurLevel) effect?.setBlurLevel?.(next.blurLevel)
      if (resized || next.blurLevel !== previous.blurLevel) this.#change()
      return
    }
    return this.#refreshCamera()
  }

  toggleMicrophone() { return this.#startInput('audio') }

  async startPushToTalk() {
    if (this.#disposed || this.#local.audio || this.#pending.has('audio')) return false
    const hold = Symbol('push-to-talk')
    this.#pushToTalk = hold
    const started = await this.toggleMicrophone()
    // An earlier permission request must not affect a new hold after release.
    if (this.#pushToTalk !== hold) return false
    if (!started) this.#pushToTalk = null
    return started
  }

  stopPushToTalk() {
    if (this.#pushToTalk) this.#release(['audio'])
  }

  toggleCamera() { return this.#startInput('camera') }

  retryBackground() {
    if ((!this.#cameraError && this.#backgroundStatus.status !== 'error') || this.#cameraInput || this.#pending.has('camera')) {
      return Promise.resolve(false)
    }
    return this.toggleCamera()
  }

  toggleScreen({ audio = false } = {}) {
    const devices = globalThis.navigator?.mediaDevices
    if (typeof devices?.getDisplayMedia !== 'function' && !this.#local.screen && !this.#pending.has('screen')) {
      this.#notice('Screen sharing is unavailable in this browser. You can still use the camera, microphone, chat and files.')
      return Promise.resolve(false)
    }
    return this.#capture('screen', () => {
      if (!this.#ownCaptureKnown) this.#markMeetingTab()
      const ownAudioRestriction = devices.getSupportedConstraints?.()?.restrictOwnAudio === true
      return devices.getDisplayMedia({
        video: { frameRate: { ideal: this.#quality.screen.frameRate ?? maxVideoFrameRate, max: maxVideoFrameRate } },
        audio: audio ? (ownAudioRestriction ? { restrictOwnAudio: true } : true) : false,
        selfBrowserSurface: 'exclude', surfaceSwitching: 'exclude',
        systemAudio: audio && ownAudioRestriction ? 'include' : 'exclude',
        windowAudio: audio && ownAudioRestriction ? 'system' : 'exclude'
      })
    }, (stream, signal) => {
      const video = stream.getVideoTracks()[0]
      // Favor legibility. A rejected hint should never cancel capture.
      try { if ('contentHint' in video) video.contentHint = 'detail' } catch {}
      const removeAudio = (tracks, notify) => {
        if (this.#local.screen !== stream) return
        for (const track of tracks) {
          track.stop()
          if (stream.getAudioTracks().includes(track)) stream.removeTrack(track)
        }
        if (tracks.length) {
          for (const record of this.#records.values()) {
            this.#unpublish(record, 'screen')
            this.#schedule(record)
          }
          if (notify) this.#notice('The browser could not exclude the call from shared audio. Screen video is still sharing.')
          this.#change()
        }
      }
      const verifyAudio = () => {
        const unsafe = stream.getAudioTracks().filter(track =>
          track.readyState !== 'live' || !audio || !canUseScreenAudio(video, track, this.#ownCaptureKnown))
        removeAudio(unsafe, audio && unsafe.some(track => track.readyState === 'live'))
      }
      video.addEventListener('capturehandlechange', verifyAudio, { signal })
      for (const track of stream.getAudioTracks()) {
        track.addEventListener('configurationchange', verifyAudio, { signal })
        track.addEventListener('ended', () => removeAudio([track], false), { once: true, signal })
        stream.addEventListener('removetrack', () => {
          if (track.readyState === 'live' && !stream.getAudioTracks().includes(track)) removeAudio([track], false)
        }, { signal })
      }
      verifyAudio()
      return verifyAudio
    })
  }

  #wantsVideo(record, kind) {
    return this.#receiving[kind] && (kind !== 'camera' || !this.#hiddenCameras.has(record.participantId))
  }

  setPeerCamera(peerId, enabled) {
    const record = this.#records.get(peerId)
    if (!record || !this.#canShare(record)) return
    const wasEnabled = !this.#hiddenCameras.has(record.participantId)
    if (wasEnabled === Boolean(enabled)) return
    if (enabled) this.#hiddenCameras.delete(record.participantId)
    else this.#hiddenCameras.add(record.participantId)
    this.#publishProfile(record)
    this.#change()
  }

  setReceiving(kind, enabled) {
    if (!videoKinds.includes(kind) || this.#receiving[kind] === Boolean(enabled)) return
    this.#receiving[kind] = Boolean(enabled)
    for (const record of this.#records.values()) this.#publishProfile(record)
    this.#change()
  }

  setDataSaver(enabled) {
    if (this.#disposed || Boolean(enabled) === this.#adaptive.dataSaver) return
    this.#adaptive.dataSaver = Boolean(enabled)
    this.#updateProcessingSize()
    // Preserve the original preferences, active tracks and publications.
    for (const record of this.#records.values()) {
      this.#publishProfile(record)
      this.#schedule(record)
    }
    this.#change()
  }

  setVideoMetrics(enabled) {
    // A late stats read can only update the cache it started with.
    if (enabled) this.#videoMetrics ??= new WeakMap()
    else this.#videoMetrics = null
  }

  // One layout change can affect both streams. Send only the final pair
  // so a pin never asks the other side to enlarge both at once.
  setTileQuality(peerId, camera, screen, gallery = null) {
    if (!Object.hasOwn(profiles.camera, camera) || !Object.hasOwn(profiles.screen, screen)) return
    const prior = this.#tilePreferences.get(peerId)
    const galleryCamera = camera === 'pinned' || screen === 'pinned' ? null : gallery
    if (prior?.camera === camera && prior.screen === screen && prior.galleryCamera === galleryCamera) return
    this.#tilePreferences.set(peerId, { camera, screen, galleryCamera })
    const record = this.#records.get(peerId)
    if (record) this.#publishProfile(record)
  }

  async setQuality(kind, settings = {}) {
    if (!videoKinds.includes(kind)) return
    const previous = this.#quality[kind]
    const value = settings ?? {}
    this.#quality[kind] = {
      height: qualityValue(value.height, 120, 2160),
      frameRate: qualityValue(value.frameRate, 1, maxVideoFrameRate),
      bitrate: qualityValue(value.bitrate, 64, 12000)
    }
    if (kind === 'camera' && this.#cameraInput &&
        (previous.height !== this.#quality.camera.height || previous.frameRate !== this.#quality.camera.frameRate)) {
      // Clones keep independent constraints. Update them too so a live
      // quality increase reaches the sender. Never reconfigure effect outputs.
      const tracks = this.#cameraInput.getVideoTracks()
      if (this.#local.camera === this.#cameraInput) {
        for (const record of this.#records.values()) {
          if (record.sent.camera) tracks.push(...record.sent.camera.stream.getVideoTracks())
        }
      }
      const constraints = this.#cameraSettings()
      await Promise.allSettled(tracks.map(async track => track.applyConstraints(constraints)))
      if (this.#background.denoise && ((previous.height || 720) >= 720) !== ((this.#quality.camera.height || 720) >= 720)) {
        await this.#refreshCamera()
      }
    }
    for (const record of this.#records.values()) this.#schedule(record)
    this.#change()
  }

  async #applyAudioSettings() {
    const revision = ++this.#audioRevision
    const track = this.#local.audio?.getAudioTracks()[0]
    if (track) {
      const copies = Array.from(this.#records.values()).flatMap(record => record.sent.audio?.stream.getAudioTracks() ?? [])
      const settings = this.#audioSettings()
      const hint = this.#music ? 'music' : 'speech'
      const updates = [track, ...copies].map(async current => {
        if ('contentHint' in current) current.contentHint = hint
        await current.applyConstraints(settings)
      })
      const [source] = await Promise.allSettled(updates)
      if (revision !== this.#audioRevision || track !== this.#local.audio?.getAudioTracks()[0]) return
      if (source.status === 'rejected') this.#notice('The microphone could not apply all requested audio settings.')
    }
    this.#change()
  }

  #applyReceiverLatency(record) {
    for (const receiver of record.connection.getReceivers()) {
      if (receiver.track.kind !== 'audio') continue
      try {
        if ('jitterBufferTarget' in receiver) receiver.jitterBufferTarget = this.#music ? 20 : null
        else if ('playoutDelayHint' in receiver) receiver.playoutDelayHint = this.#music ? 0.02 : null
      } catch { /* The browser controls its own playout buffer. */ }
    }
  }

  async setMusicMode(enabled) {
    if (this.#music === Boolean(enabled)) return
    this.#music = Boolean(enabled)
    if (this.#music) this.#release(videoKinds)
    for (const record of this.#records.values()) this.#applyReceiverLatency(record)
    await this.#applyAudioSettings()
  }

  async setProcessing(name, enabled) {
    if (!processingKeys.includes(name)) return
    this.#processing[name] = Boolean(enabled)
    await this.#applyAudioSettings()
  }

  applyRoomMute() { this.#release(['audio']) }

  #speakerTrack(record, peers) {
    if (!record.active?.audio || record.active.microphoneOn === false ||
        ['disconnected', 'failed', 'closed'].includes(record.connection.connectionState)) return null
    if (peers ? peers.get(record.peerId) !== record.participantId || record.sessionId !== this.#getSessionId() :
        !this.#canShare(record)) return null
    const track = record.incoming.audio?.get(record.active.audio)?.stream.getAudioTracks()[0]
    return track?.readyState === 'live' ? track : null
  }

  #isSpeaking(record, now) {
    const speaker = record.speaker
    return speaker?.until > now && speaker.track === this.#speakerTrack(record) &&
      receivingMic(record, speaker.track)
  }

  #speakingChanged() {
    const now = Date.now()
    const speaking = new Set()
    for (const [peerId, record] of this.#records) if (this.#isSpeaking(record, now)) speaking.add(peerId)
    this.dispatchEvent(new CustomEvent('speakingchange', { detail: speaking }))
  }

  #refreshSpeakers(sample = false) {
    if (globalThis.document?.hidden) return false
    const now = Date.now()
    let peers
    let observe = false
    let changed = false
    for (const record of this.#records.values()) {
      if (record.active?.audio && this.#records.size > 1) peers ??= this.#displayPeers?.()
      const track = this.#speakerTrack(record, peers)
      observe ||= Boolean(track || (record.active?.audio && record.connection.connectionState === 'disconnected'))
      const receiving = receivingMic(record, track)
      if (record.speaker && (track !== record.speaker.track || !receiving)) {
        changed ||= Boolean(record.speaker.until)
        record.speaker = null
      }
      if (!receiving) continue
      const first = !record.speaker
      const speaker = record.speaker ??= { track, report: null, until: 0, pending: false }
      if (speaker.until && speaker.until <= now) {
        speaker.until = 0
        changed = true
      }
      // Trust the interval tick. Checking a second wall-clock deadline skips samples on small timer jitter.
      if (!speaker.pending && (first || sample)) {
        // A receiver owns its track for its lifetime. This speaker record
        // is dropped on mute, a new track, a hidden tab or disconnect.
        // Keep retrying if the stream arrived before its receiver.
        try { speaker.receiver ??= record.connection.getReceivers().find(item => item.track === track) } catch { continue }
        const receiver = speaker.receiver
        const level = recentMicLevel(receiver, now)
        if (level === null) {
          void this.#readSpeakerStats(record, speaker, receiver, now)
        } else {
          speaker.report = null
          if (updateSpeaking(speaker, level, now)) changed = true
        }
      }
    }
    if (observe && this.#speakerTimer === null) {
      this.#speakerTimer = setInterval(() => { if (this.#refreshSpeakers(true)) this.#speakingChanged() }, speakerInterval)
    } else if (!observe && this.#speakerTimer !== null) {
      clearInterval(this.#speakerTimer)
      this.#speakerTimer = null
    }
    return changed
  }

  async #readSpeakerStats(record, speaker, receiver, requestedAt) {
    speaker.pending = true
    let report
    try {
      report = receivedMicReport(await receiver?.getStats?.(), speaker.track)
    } catch { /* Audio level stats can disappear during track changes. */ }
    speaker.pending = false

    const now = Date.now()
    if (now - requestedAt > speakerHold || record.speaker !== speaker || speaker.track !== this.#speakerTrack(record) ||
        !receivingMic(record, speaker.track)) return
    const level = receivedMicLevel(speaker.report, report)
    speaker.report = report
    if (updateSpeaking(speaker, level, now)) this.#speakingChanged()
  }

  shouldPauseTransfer(peerId) {
    const record = this.#records.get(peerId)
    if (!record || !this.#canShare(record)) return false
    const { stats } = record
    return ['failed', 'disconnected'].includes(stats.state) ||
      stats.audioLossPct > (this.#music ? 2 : 5) || stats.audioJitterMs > (this.#music ? 25 : 55)
  }

  #poll() {
    if (!this.#room) return
    this.syncPeers()
    // Consume only the previous interval. Late or hanging stats requests
    // cannot delay another peer or keep HD disabled after viewers leave.
    const work = this.#backgroundWork
    if (work?.effect?.samplePressure && this.#background.outputHeight === 1080) {
      const prior = work.pressure
      if (prior) work.effect.samplePressure(Number(prior.cpu || prior.congested * 2 > prior.viewers))
      work.pressure = { viewers: 0, congested: 0, cpu: false }
    }
    for (const record of this.#records.values()) {
      if (!record.requests) this.#publishProfile(record, true)
      this.#schedule(record)
      if (!record.readingStats) void this.#readStats(record, work?.pressure)
    }
  }

  #checkMobileCamera(record, reports, audioStressed) {
    const camera = record.sent.camera
    if (!camera?.ready || camera.replacing || camera.retried === camera.signature || !record.room.replaceTrack) return
    const previous = camera.progress
    camera.progress = null
    const track = camera.stream.getVideoTracks()[0]
    const { connection, stats } = record
    if (globalThis.document?.hidden || audioStressed || connection.connectionState !== 'connected' ||
        (connection.signalingState && connection.signalingState !== 'stable') ||
        ['disconnected', 'failed', 'closed'].includes(stats.iceState) ||
        !track?.enabled || track.muted || track.readyState !== 'live' || this.#cameraInput?.getVideoTracks()[0]?.muted) return
    const { report } = matchVideoReport(reports, track, connection, true)
    const frames = report?.framesEncoded ?? report?.framesSent
    if (!Number.isFinite(frames) || !Number.isFinite(report.timestamp) || report.targetBitrate === 0 ||
        ['bandwidth', 'cpu'].includes(report.qualityLimitationReason)) return

    // Detect a stopped encoder without reading camera pixels. Ignore repeated
    // reports, long gaps (a sleeping phone), different sources and progress.
    const stalled = previous?.track === track && previous.id === report.id && previous.frames === frames &&
      report.timestamp > previous.timestamp && report.timestamp - previous.timestamp < 3000
    const since = stalled ? previous.since : report.timestamp
    camera.progress = { track, id: report.id, timestamp: report.timestamp, frames, since }
    if (report.timestamp - since < cameraStallDelay) return

    // One attempt per viewer and camera source. Never restart capture,
    // negotiate a new stream or disturb the other camera copies.
    camera.retried = camera.signature
    camera.refresh = true
    this.#schedule(record)
  }

  async #readStats(record, pressure) {
    record.readingStats = true
    try {
      const reports = await record.connection.getStats()
      if (!this.#canShare(record)) return
      record.stats = connectionStats(record, reports)
      // Decode progress is useful even when tile metrics are hidden. Never
      // use a screen's counters or issue another getStats() to find it.
      const received = record.incoming.camera?.get(record.active?.camera)
      const incoming = received?.stream.getVideoTracks()[0]
      if (incoming?.readyState === 'live' && this.#wantsVideo(record, 'camera')) {
        const { report } = matchVideoReport(reports, incoming, record.connection, false)
        if (Number.isFinite(report?.framesDecoded)) record.stats.cameraDecoded = report.framesDecoded
        if (report) record.stats.receiving = cameraHealth(received, reports, report, false)
      }
      const audioStressed = this.shouldPauseTransfer(record.peerId)
      const camera = record.sent.camera
      const outgoing = camera?.ready && camera.stream.getVideoTracks()[0]
      if (outgoing?.readyState === 'live') {
        const { report } = matchVideoReport(reports, outgoing, record.connection, true)
        if (report) record.stats.sending = cameraHealth(camera, reports, report, true)
        const source = outgoing.getSettings()
        const cap = this.#adaptive.limits(record, 'camera', this.#quality.camera)
        const sent = record.stats.sending
        if (sent && cap) {
          sent.source = Math.min(source.width, source.height)
          sent.ceiling = cap.height
          sent.limitation = report.qualityLimitationReason
          sent.thumbnail = record.requests.camera === 'thumbnail'
        }
        const action = checkResolution(camera, reports, report, source, cap, !this.#mobile && !record.applying &&
          !camera.replacing && !camera.recovery?.cap && !audioStressed && !globalThis.document?.hidden &&
          outgoing.enabled && !outgoing.muted && record.connection.connectionState === 'connected' &&
          record.connection.signalingState === 'stable' && camera.retried !== camera.signature)
        if (action === 'reapply') {
          // A stalled resolution needs a real write even if the browser
          // still reports the requested settings.
          camera.forceLimit = true
          camera.limit = ''
          this.#schedule(record)
        } else if (action === 'refresh' && record.room.replaceTrack) {
          camera.retried = camera.signature
          camera.refresh = true
          this.#schedule(record)
        }
        this.#checkEncoder(record, camera, reports, report, audioStressed || !outgoing.enabled || outgoing.muted)
      }
      if (this.#mobile) this.#checkMobileCamera(record, reports, audioStressed)
      if (this.#adaptive.sample(record, reports, audioStressed, camera?.motionCameraId, camera?.detail)) this.#schedule(record)
      if (pressure && pressure === this.#backgroundWork?.pressure) sampleCameraPressure(pressure, record, reports)
      if (globalThis.document?.hidden) return
      const metrics = this.#videoMetrics
      if (metrics) {
        await Promise.all(videoKinds.flatMap(kind => [
          this.#wantsVideo(record, kind) && updateVideoQuality(metrics, record.connection, reports, record.incoming[kind]?.get(record.active?.[kind]), false),
          record.sent[kind]?.ready && updateVideoQuality(metrics, record.connection, reports, record.sent[kind], true)
        ]))
      }
      if (!globalThis.document?.hidden && this.#canShare(record) && this.#statsChangeTimer === null) {
        this.#statsChangeTimer = setTimeout(() => {
          this.#statsChangeTimer = null
          this.dispatchEvent(new Event('statschange'))
        }, 0)
      }
    } catch { /* Connection statistics are optional and can disappear during a disconnect. */ }
    finally { record.readingStats = false }
  }

  dispose() {
    if (this.#disposed) return
    this.setRoom(null)
    this.#hiddenCameras.clear()
    this.#disposed = true
    this.releaseCapture()
  }
}
