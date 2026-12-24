// Convert one locally recorded microphone at a time. Keep time in decoded
// samples until export so rounding does not accumulate across a long meeting.
const rate = 16000
const frame = rate / 50 // 20 ms
const padding = 12
const pause = 50
const limit = 25 * 50

function wav(pcm) {
  const data = new DataView(new ArrayBuffer(44 + pcm.length * 2))
  data.setUint32(0, 0x52494646) // RIFF
  data.setUint32(4, data.byteLength - 8, true)
  data.setUint32(8, 0x57415645) // WAVE
  data.setUint32(12, 0x666d7420) // fmt
  data.setUint32(16, 16, true)
  data.setUint16(20, 1, true) // PCM
  data.setUint16(22, 1, true) // mono
  data.setUint32(24, rate, true)
  data.setUint32(28, rate * 2, true)
  data.setUint16(32, 2, true)
  data.setUint16(34, 16, true)
  data.setUint32(36, 0x64617461) // data
  data.setUint32(40, pcm.length * 2, true)
  for (let i = 0; i < pcm.length; i++) {
    const value = Math.round(pcm[i] * 32768)
    data.setInt16(44 + i * 2, Math.max(-32768, Math.min(32767, value)), true)
  }
  return new Blob([data], { type: 'audio/wav' })
}

// Prefer the quietest 120 ms in the last six seconds over splitting a word.
function split(energy, at) {
  let best = Infinity, cut = at
  // Keep at least 300 ms in the next clip if speech stops right at the limit.
  for (let i = at - 15; i >= at - 300; i--) {
    let sum = 0
    for (let j = i - 3; j < i + 3; j++) sum += energy[j]
    if (sum < best) { best = sum; cut = i }
  }
  return cut
}

function turns(pcm, final) {
  const energy = new Float32Array(Math.ceil(pcm.length / frame))
  for (let i = 0; i < energy.length; i++) {
    const end = Math.min(pcm.length, (i + 1) * frame)
    let sum = 0
    for (let j = i * frame; j < end; j++) sum += pcm[j] * pcm[j]
    if (!Number.isFinite(sum)) throw Error('Invalid microphone samples')
    energy[i] = sum / frame
  }
  // This conservative gate skips muted tracks, including Opus comfort noise.
  // Require two adjacent active frames. Keep quiet words and short pauses.
  const active = i => energy[i] > 1e-7 // -70 dBFS
  const ranges = []
  let start, last, previous = 0
  for (let i = 0; i < energy.length; i++) {
    if (active(i) && (active(i - 1) || active(i + 1))) {
      start ??= Math.max(previous, i - padding)
      last = i
      if (i - start >= limit) {
        const cut = split(energy, i)
        ranges.push([start * frame, cut * frame])
        start = cut
      }
    }
    // The first active frame after a pause might be the last frame of the
    // decode window. Wait for its neighbor before deciding if the turn ended.
    if (!final && i === energy.length - 1 && active(i)) break
    if (start !== undefined && (i - last >= pause || (final && i === energy.length - 1))) {
      previous = Math.min(start + limit, last + 1 + padding)
      ranges.push([start * frame, Math.min(previous * frame, pcm.length)])
      start = undefined
    }
  }
  // An unfinished turn may straddle two decode windows. Otherwise retain
  // enough for the next onset, including a partial final frame.
  const keep = start ?? Math.max(previous, energy.length - padding - 2)
  return { ranges, keep: keep * frame }
}

// Chromium MediaRecorder emits unindexed WebM clusters with unknown size,
// each beginning with a timestamp. Only recognize this specific layout.
// Native decoding handles other containers and other WebM encoders.
async function clusters(blob, signal) {
  if (!blob.type.startsWith('audio/webm')) return []
  const marker = [0x1f, 0x43, 0xb6, 0x75, 1, 255, 255, 255, 255, 255, 255, 255, 0xe7]
  const stride = 256 * 1024
  const offsets = []
  for (let base = 0; base < blob.size; base += stride) {
    signal?.throwIfAborted()
    const bytes = new Uint8Array(await blob.slice(base, base + stride + marker.length - 1).arrayBuffer())
    for (let pos = bytes.indexOf(marker[0]); pos >= 0 && pos < stride; pos = bytes.indexOf(marker[0], pos + 1)) {
      if (marker.every((b, i) => b === bytes[pos + i])) offsets.push(base + pos)
    }
    if (!offsets.length || offsets[0] > 4096) return []
  }
  return offsets
}

async function* decoded(blob, signal) {
  const context = new OfflineAudioContext(1, 1, rate)
  async function read(part) {
    signal?.throwIfAborted()
    const bytes = await part.arrayBuffer()
    signal?.throwIfAborted()
    const audio = await context.decodeAudioData(bytes)
    signal?.throwIfAborted()
    const pcm = audio.getChannelData(0)
    if (!pcm.length || audio.numberOfChannels > 2) throw Error('Invalid microphone track')
    if (audio.numberOfChannels === 2) {
      const right = audio.getChannelData(1)
      for (let i = 0; i < pcm.length; i++) pcm[i] = (pcm[i] + right[i]) * .5
    }
    return pcm
  }
  const points = await clusters(blob, signal)
  const step = 6 // about 18 seconds with the recorder's three-second timeslice
  if (points.length <= step) {
    yield { pcm: await read(blob), final: true }
    return
  }
  const header = blob.slice(0, points[0])
  const part = (a, b) => new Blob([header, blob.slice(points[a], points[b])])
  for (let i = 0; i < points.length; i += step) {
    // Warm up the Opus decoder with the preceding cluster. Measure the
    // overlap in samples since actual cluster lengths and timestamps vary.
    const overlap = i ? (await read(part(i - 1, i))).length : 0
    const samples = await read(part(Math.max(0, i - 1), i + step))
    if (samples.length <= overlap) throw Error('Empty audio window')
    yield { pcm: samples.subarray(overlap), final: i + step >= points.length }
  }
}

// Times are relative to this mic file. The caller adds its meeting offset.
// A silent track yields no clips. A decoding failure must remain distinguishable.
export async function* speechClips(blob, signal, scanned) {
  signal?.throwIfAborted()
  let tail = new Float32Array(), offset = 0
  try {
    for await (const { pcm, final } of decoded(blob, signal)) {
      const buffer = new Float32Array(tail.length + pcm.length)
      buffer.set(tail)
      buffer.set(pcm, tail.length)
      const { ranges, keep } = turns(buffer, final)
      for (const [from, to] of ranges) {
        signal?.throwIfAborted()
        yield {
          blob: wav(buffer.subarray(from, to)),
          startMs: Math.round((offset + from) * 1000 / rate),
          endMs: Math.round((offset + to) * 1000 / rate),
        }
        signal?.throwIfAborted()
      }
      offset += keep
      // Even a completely silent microphone can span hours. Report only
      // samples we have finished, excluding any turn held for the next window.
      scanned?.(Math.round(offset * 1000 / rate))
      tail = buffer.slice(keep)
    }
  } catch {
    signal?.throwIfAborted()
    throw new DOMException('Could not decode the microphone recording.', 'EncodingError')
  }
}
