import { recordingFiles, withDuration } from './recording-files.js'
import { startRecovery } from './recording-recovery.js'

function format() {
  if (!globalThis.AudioContext || !globalThis.MediaRecorder?.isTypeSupported) return null
  return ['audio/webm;codecs=opus', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/ogg;codecs=opus']
    .find(type => MediaRecorder.isTypeSupported(type))
}

export function canRecord() { return Boolean(format()) }

const recordingLimit = 3 * 1024 ** 3
const mixBitrate = 48000
const micBitrate = 32000

// Browser quota is an estimate for this origin, not free disk space. Allow
// for 15 minutes of the requested mono bitrates or observed growth if higher.
export function recordingPressure({ bytes = 0, microphones, recovery, failed }, elapsed, estimate) {
  const rate = Math.max((mixBitrate + micBitrate * microphones) / 8, elapsed >= 30000 ? bytes * 1000 / elapsed : 0)
  const reserve = Math.max(16 * 1024 ** 2, rate * 900)
  if (bytes >= recordingLimit - reserve) return 'Recording near the size limit. Stop and download it soon.'
  if (failed) return 'Could not save the recovery copy. Recording continues in this tab.'
  if (recovery && Number.isFinite(estimate?.quota) && Number.isFinite(estimate.usage) &&
      estimate.quota - estimate.usage < reserve) return 'Browser storage is low. The recovery copy may be incomplete.'
  return ''
}

export function recordingInput(person, data) {
  const remote = data.remote.get(person.peerId)
  const live = person.isSelf ? data.localMicrophoneOn : remote?.microphoneOn
  const stream = person.isSelf ? data.local.audio : remote?.audio?.stream
  const input = live && !person.muted && stream?.getAudioTracks().find(track => track.readyState === 'live')
  return input || null
}

// Use a single clock and one stable mono destination per microphone.
// A stream can disappear entirely on mute, so swap the source node only.
// Never connect to the speakers, capture an extra device or stop a call track.
export function createAudioRecording(onFailure, { recovery = false, onRecoveryError, onInterruption } = {}) {
  const mimeType = format()
  if (!mimeType) throw Error('No audio recorder')
  const context = new AudioContext()
  const tracks = []
  const channels = new Map()
  const gaps = []
  const page = globalThis.document
  const storage = { bytes: 0, microphones: 0, recovery }
  let mix, limiter, clock, start, checkpoint, closed = false, failed = false, shared = false
  let pause, frozen = false, startup, deadline, automatic, lastFlush = -Infinity
  const elapsed = () => start === undefined ? 0 : pause?.atMs ?? Math.round((context.currentTime - start) * 1000)
  // A laptop can sleep without a freeze or audio state event. Detect a
  // stopped audio clock, even when the wall clock later gets corrected.
  // Do not count a delayed JS callback if the audio continued normally.
  let lastTime, lastAudio
  function sampleClock(reset = false) {
    if (start === undefined || pause) return
    const time = performance.now()
    const audio = elapsed()
    const missing = Math.round(time - lastTime) - (audio - lastAudio)
    if (!reset && missing >= 5000 && audio >= lastAudio) {
      gaps.push({ atMs: lastAudio, durationMs: missing })
    }
    lastTime = time
    lastAudio = audio
  }

  function fail() {
    if (failed) return
    failed = true
    if (!closed) onFailure()
  }

  // Unlock Web Audio in the click that starts the take. An OS interruption
  // during that click can leave the native promise pending indefinitely.
  const ready = new Promise((resolve, reject) => {
    startup = setTimeout(() => reject(Error('Audio context did not start')), 10000)
    context.resume().then(resolve, reject)
  }).finally(() => clearTimeout(startup))
  ready.catch(fail)

  // Request the tail of the current three-second interval before background
  // suspension. This is best effort. A browser may freeze before delivery.
  function flush() {
    // Hidden, freeze and audio state events can arrive back to back.
    if (!checkpoint || performance.now() - lastFlush < 200) return
    lastFlush = performance.now()
    for (const { recorder } of tracks) {
      try { if (recorder.state === 'recording') recorder.requestData() } catch {}
    }
  }

  function scheduleResume() {
    clearTimeout(deadline)
    clearTimeout(automatic)
    if (!pause || frozen || page?.hidden) return
    automatic = setTimeout(resume, 1000)
    deadline = setTimeout(fail, 20000)
  }

  function interrupt() {
    if (closed || failed || !mix || pause) return
    sampleClock()
    pause = { atMs: elapsed(), time: context.currentTime, wall: Date.now() }
    flush()
    try {
      for (const row of channels.values()) setInput(row, null)
      // Pause all encoders too. Otherwise WebM timestamps jump across the
      // missing wall time even though there are no decoded samples for it.
      for (const { recorder } of tracks) recorder.pause()
    } catch { return fail() }
    scheduleResume()
    onInterruption?.(true)
  }

  function closeGap() {
    const gap = { atMs: pause.atMs, durationMs: Math.max(0, Date.now() - pause.wall) }
    gaps.push(gap)
    start += context.currentTime - pause.time
    pause = null
    sampleClock(true)
    clearTimeout(automatic)
    clearTimeout(deadline)
  }

  function checkState() {
    if (closed || failed || !mix) return
    if (context.state === 'closed') return fail()
    if (context.state !== 'running') return interrupt()
    if (!pause || frozen || page?.hidden) return
    try { for (const { recorder } of tracks) recorder.resume() }
    catch { return fail() }
    closeGap()
    onInterruption?.(false)
  }
  context.onstatechange = checkState

  // A pending automatic resume must not block a retry from a user gesture.
  // Failure to resume within the foreground window finalizes the partial take.
  function resume() {
    if (!pause || closed || failed || frozen || page?.hidden) return
    if (context.state === 'running' || context.state === 'closed') return checkState()
    try { void context.resume().then(checkState, () => {}) } catch {}
  }

  function visibility() {
    if (closed) return
    if (page.hidden) flush()
    else {
      frozen = false
      checkState()
    }
    scheduleResume()
  }

  function freeze() {
    frozen = true
    interrupt()
    scheduleResume()
  }
  page?.addEventListener('visibilitychange', visibility)
  page?.addEventListener('freeze', freeze)
  page?.addEventListener('resume', visibility)

  function addTrack(label, audioBitsPerSecond) {
    const destination = context.createMediaStreamDestination()
    destination.channelCount = 1
    clock.connect(destination)
    const recorder = new MediaRecorder(destination.stream, { mimeType, audioBitsPerSecond })
    const parts = []
    const index = tracks.length
    const row = { destination, recorder, label, parts, offsetMs: elapsed() }
    row.done = new Promise(resolve => {
      row.settle = resolve
      recorder.ondataavailable = event => {
        if (!index && !closed) sampleClock()
        if (!event.data.size) return
        parts.push(event.data)
        storage.bytes += event.data.size
        checkpoint?.append(index, label, row.offsetMs, event.data.type || mimeType, elapsed(), event.data)
        // Leave headroom below the classic ZIP size limit for final chunks.
        if (storage.bytes > recordingLimit) fail()
      }
      recorder.onerror = fail
      recorder.onstop = () => {
        resolve()
        if (!closed || !parts.length) fail()
      }
    })
    recorder.start(3000)
    tracks.push(row)
    storage.microphones = index
    return row
  }

  function setInput(row, track, expires) {
    if (row.track !== track) {
      row.source?.disconnect()
      row.gate?.disconnect()
      row.track = track
      row.source = row.gate = row.expires = null
      if (!track) return
      row.source = context.createMediaStreamSource(new MediaStream([track]))
      if (expires !== undefined) {
        row.gate = context.createGain()
        row.gate.gain.value = 0
        row.source.connect(row.gate)
      }
      const input = row.gate ?? row.source
      input.connect(row.destination)
      input.connect(limiter)
      shared = true
    }
    if (row.gate && row.expires !== expires) {
      // Expire on the audio thread even if the browser throttles JS timers
      // and fresh recording notices can no longer be delivered.
      const now = context.currentTime
      const remaining = (expires - performance.now()) / 1000
      row.gate.gain.cancelScheduledValues(now)
      row.gate.gain.setValueAtTime(remaining > 0 ? 1 : 0, now)
      if (remaining > 0) row.gate.gain.setValueAtTime(0, now + remaining)
      row.expires = expires
    }
  }

  function update(people, data, leases) {
    if (closed || failed || pause || frozen) return
    if (!mix) {
      if (context.state !== 'running') throw Error('Audio context not ready')
      // A destination with no connected input can drop muted intervals,
      // including all time before the first unmute. Keep it fed with silence.
      clock = context.createConstantSource()
      clock.offset.value = 0
      clock.start()
      start = context.currentTime
      sampleClock(true)
      mix = addTrack('', mixBitrate)
      limiter = context.createDynamicsCompressor()
      limiter.threshold.value = -6
      limiter.knee.value = 6
      limiter.ratio.value = 12
      limiter.attack.value = .003
      limiter.release.value = .15
      limiter.connect(mix.destination)
      if (recovery) checkpoint = startRecovery(() => {
        storage.failed = true
        onRecoveryError?.()
      }, gaps)
    }
    const present = new Set()
    for (const person of people) {
      present.add(person.userId)
      let row = channels.get(person.userId)
      if (!row) {
        row = addTrack(person.name, micBitrate)
        channels.set(person.userId, row)
      }
      setInput(row, recordingInput(person, data), person.isSelf ? undefined : leases?.get(person.peerId))
    }
    for (const [key, row] of channels) if (!present.has(key)) setInput(row, null)
  }

  async function finish() {
    if (closed) return
    closed = true
    sampleClock()
    const durationMs = elapsed()
    clearTimeout(startup)
    if (pause) closeGap()
    context.onstatechange = null
    page?.removeEventListener('visibilitychange', visibility)
    page?.removeEventListener('freeze', freeze)
    page?.removeEventListener('resume', visibility)
    try {
      for (const row of channels.values()) {
        try { setInput(row, null) } catch { failed = true }
      }
      for (const { recorder, settle } of tracks) {
        try { if (recorder.state !== 'inactive') recorder.stop() }
        catch { failed = true; settle() }
      }
      if (!tracks.length) return { files: null, failed }
      // The last dataavailable event precedes stop, even on a short take.
      let deadline
      try {
        await Promise.race([Promise.all(tracks.map(row => row.done)),
          new Promise(resolve => { deadline = setTimeout(() => { failed = true; resolve() }, 10000) })])
      } finally { clearTimeout(deadline) }
      const rows = await Promise.all(tracks.map(async ({ parts, label, offsetMs }) => {
        const raw = new Blob(parts, { type: parts[0]?.type || mimeType })
        const blob = await withDuration(raw, durationMs - offsetMs).catch(() => raw)
        return { label, offsetMs, blob }
      }))
      const files = recordingFiles(rows, durationMs, gaps)
      const interrupted = gaps.length > 0
      const recoveryId = await checkpoint?.finish(durationMs, failed || !files || interrupted) ?? null
      checkpoint = null
      return { files, shared, failed: failed || !files, recoveryId, interrupted }
    } finally {
      checkpoint?.finish(durationMs, true)
      try { clock?.stop() } catch {}
      for (const row of tracks) for (const track of row.destination.stream.getTracks()) {
        try { track.stop() } catch {}
      }
      // A suspended device may defer the close promise until foregrounded.
      try { void context.close().catch(() => {}) } catch {}
    }
  }

  return { ready, update, elapsed, resume, finish, storage }
}
