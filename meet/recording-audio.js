import { recordingFiles, withDuration } from './recording-files.js'

function format() {
  if (!globalThis.AudioContext || !globalThis.MediaRecorder?.isTypeSupported) return null
  return ['audio/webm;codecs=opus', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/ogg;codecs=opus']
    .find(type => MediaRecorder.isTypeSupported(type))
}

export function canRecord() { return Boolean(format()) }

// Use a single clock and one stable mono destination per microphone.
// A stream can disappear entirely on mute, so swap the source node only.
// Never connect to the speakers, capture an extra device or stop a call track.
export function createAudioRecording(onFailure) {
  const mimeType = format()
  if (!mimeType) throw Error('No audio recorder')
  const context = new AudioContext()
  const tracks = []
  const channels = new Map()
  const gaps = []
  let mix, limiter, clock, start, gap, closed = false, bytes = 0, failed = false
  const elapsed = () => start === undefined ? 0 : Math.round((context.currentTime - start) * 1000)
  function fail() {
    if (failed) return
    failed = true
    if (!closed) onFailure()
  }

  // Unlock Web Audio in the organizer's click, before asking for consent.
  // No recorder or source node is created until everyone agrees.
  const ready = context.resume()
  ready.catch(fail)
  context.onstatechange = () => {
    if (!closed && mix && context.state !== 'running') fail()
  }

  function addTrack(label, audioBitsPerSecond) {
    const destination = context.createMediaStreamDestination()
    destination.channelCount = 1
    clock.connect(destination)
    const recorder = new MediaRecorder(destination.stream, { mimeType, audioBitsPerSecond })
    const parts = []
    const row = { destination, recorder, label, parts, offsetMs: elapsed() }
    row.done = new Promise(resolve => {
      recorder.ondataavailable = event => {
        if (!event.data.size) return
        parts.push(event.data)
        bytes += event.data.size
        // Leave headroom below the classic ZIP size limit for final chunks.
        if (bytes > 3 * 1024 ** 3) fail()
      }
      recorder.onerror = fail
      recorder.onstop = () => {
        resolve()
        if (!closed || !parts.length) fail()
      }
    })
    recorder.start(3000)
    tracks.push(row)
    return row
  }

  function setInput(row, track) {
    if (row.track === track) return
    row.source?.disconnect()
    row.track = track
    row.source = null
    if (!track) return
    row.source = context.createMediaStreamSource(new MediaStream([track]))
    row.source.connect(row.destination)
    row.source.connect(limiter)
  }

  function update(people, data) {
    if (closed) return
    if (!mix) {
      if (context.state !== 'running') throw Error('Audio context not ready')
      // A destination with no connected input can drop muted intervals,
      // including all time before the first unmute. Keep it fed with silence.
      clock = context.createConstantSource()
      clock.offset.value = 0
      clock.start()
      start = context.currentTime
      mix = addTrack('', 48000)
      limiter = context.createDynamicsCompressor()
      limiter.threshold.value = -6
      limiter.knee.value = 6
      limiter.ratio.value = 12
      limiter.attack.value = .003
      limiter.release.value = .15
      limiter.connect(mix.destination)
    }
    if (gap) {
      gap.endMs = elapsed()
      gap = null
    }
    const present = new Set()
    for (const person of people) {
      present.add(person.userId)
      let row = channels.get(person.userId)
      if (!row) {
        row = addTrack(person.name, 32000)
        channels.set(person.userId, row)
      }
      const remote = data.remote.get(person.peerId)
      const live = person.isSelf ? data.localMicrophoneOn : remote?.microphoneOn
      const stream = person.isSelf ? data.local.audio : remote?.audio?.stream
      const input = live && !person.muted && stream?.getAudioTracks().find(track => track.readyState === 'live')
      setInput(row, input || null)
    }
    for (const [key, row] of channels) if (!present.has(key)) setInput(row, null)
  }

  // Leave silence on the common timeline while waiting for a new arrival.
  function silence() {
    if (!mix || gap || closed) return
    for (const row of channels.values()) setInput(row, null)
    gap = { startMs: elapsed() }
    gaps.push(gap)
  }

  async function finish() {
    if (closed) return
    closed = true
    const durationMs = elapsed()
    if (gap) gap.endMs = durationMs
    context.onstatechange = null
    for (const row of channels.values()) setInput(row, null)
    for (const { recorder } of tracks) {
      if (recorder.state !== 'inactive') recorder.stop()
    }
    try {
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
      return { files, failed: failed || !files }
    } finally {
      clock?.stop()
      for (const row of tracks) for (const track of row.destination.stream.getTracks()) track.stop()
      await context.close().catch(() => {})
    }
  }

  return { ready, update, elapsed, silence, finish }
}
