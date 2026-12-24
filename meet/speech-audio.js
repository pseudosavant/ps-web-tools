// Convert one locally recorded microphone at a time. Keep time in decoded
// samples until export so rounding does not accumulate across a long meeting.
const rate = 16000
const frame = rate / 50 // 20 ms
const padding = 12
const pause = 50
const limit = 25 * 50

function wav(parts, start, end) {
  const size = (end - start) * 2
  const data = new DataView(new ArrayBuffer(44 + size))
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
  data.setUint32(40, size, true)
  let pos = 44
  for (const pcm of parts) {
    const stop = Math.min(end, pcm.length)
    for (let i = Math.max(0, start); i < stop; i++) {
      const value = Math.round(pcm[i] * 32768)
      data.setInt16(pos, Math.max(-32768, Math.min(32767, value)), true)
      pos += 2
    }
    start -= pcm.length
    end -= pcm.length
    if (end <= 0) break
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

// Only unfinished frames need a running sum. Reuse complete frames from
// a turn crossing the decode boundary, even when it splits a 20 ms frame.
function addFrames(pcm, held, previous, remainder) {
  const energy = new Float32Array(Math.ceil((held + pcm.length) / frame))
  energy.set(previous)
  let j = 0, sum = remainder
  for (let i = previous.length; i < energy.length; i++) {
    const boundary = (i + 1) * frame - held
    const end = Math.min(pcm.length, boundary)
    for (; j < end; j++) sum += pcm[j] * pcm[j]
    energy[i] = sum / frame
    if (!Number.isFinite(energy[i])) throw Error('Invalid microphone samples')
    if (boundary <= pcm.length) sum = 0
  }
  return { energy, remainder: sum }
}

function turns(energy, length, final) {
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
      ranges.push([start * frame, Math.min(previous * frame, length)])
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
const marker = [0x1f, 0x43, 0xb6, 0x75, 1, 255, 255, 255, 255, 255, 255, 255, 0xe7]

async function* clusters(blob, signal) {
  if (!blob.type.startsWith('audio/webm')) return
  const stride = 256 * 1024
  let found = false
  for (let base = 0; base < blob.size; base += stride) {
    signal?.throwIfAborted()
    const bytes = new Uint8Array(await blob.slice(base, base + stride + marker.length - 1).arrayBuffer())
    for (let pos = bytes.indexOf(marker[0]); pos >= 0 && pos < stride; pos = bytes.indexOf(marker[0], pos + 1)) {
      if (!marker.every((b, i) => b === bytes[pos + i])) continue
      if (!found && pos > 4096) return
      found = true
      yield base + pos
    }
    if (!found) return
  }
}

// Start decoding before scanning the whole file. Retain just the offsets
// of six new clusters (about 18 seconds) and one for decoder warm-up.
async function* windows(blob, signal) {
  const step = 6
  const points = []
  let header, overlap = 0
  function part(end) {
    const input = new Blob([header, blob.slice(points[0], end)])
    const boundary = overlap ? header.size + points[1] - points[0] : 0
    return { input, boundary, headerSize: header.size }
  }
  for await (const start of clusters(blob, signal)) {
    header ??= blob.slice(0, start)
    if (points.length === step + overlap) {
      yield part(start)
      points.splice(0, points.length - 1)
      overlap = 1
    }
    points.push(start)
  }
  yield overlap ? part(blob.size) : { input: blob }
}

// Only use packet counts for the recorder's mono Opus layout with zero
// pre-skip. These are unlaced SimpleBlocks with three 20 ms frames each.
// Never estimate overlap from the cluster's wall-clock timestamp.
function opusWindow(bytes, headerSize, boundary) {
  const header = new TextDecoder().decode(bytes.subarray(0, headerSize))
  if (!header.includes('OpusHead\x01\x01\0\0')) return
  let pos = headerSize, samples = 0, overlap = 0
  while (pos < bytes.length) {
    if (bytes[pos] === marker[0] && marker.every((b, i) => b === bytes[pos + i])) {
      if (pos === boundary) overlap = samples
      pos += marker.length
      const length = bytes[pos++] - 128
      if (!(length >= 1 && length <= 8)) return
      pos += length
      continue
    }
    if (bytes[pos++] !== 0xa3) return
    const size = bytes[pos++]
    if (size < 64 || size === 255) return
    const length = size >= 128 ? size - 128 : (size - 64) * 256 + bytes[pos++]
    if (!(length >= 6) || bytes[pos] !== 0x81 || bytes[pos + 3] !== 0x80) return
    const toc = bytes[pos + 4]
    if (toc !== 0x6b && toc !== 0x7b && toc !== 0xdb && toc !== 0xfb) return
    if ((bytes[pos + 5] & 63) !== 3) return
    samples += frame * 3
    pos += length
  }
  if (pos === bytes.length && overlap) return { samples, overlap }
}

async function* decoded(blob, signal) {
  const context = new OfflineAudioContext(1, 1, rate)
  async function read({ input, boundary, headerSize }) {
    signal?.throwIfAborted()
    const bytes = await input.arrayBuffer()
    signal?.throwIfAborted()
    const count = boundary && opusWindow(new Uint8Array(bytes), headerSize, boundary)
    const audio = await context.decodeAudioData(bytes)
    signal?.throwIfAborted()
    const pcm = audio.getChannelData(0)
    if (!pcm.length || (audio.numberOfChannels !== 1 && audio.numberOfChannels !== 2)) {
      throw Error('Invalid microphone track')
    }
    if (audio.numberOfChannels === 2) {
      const right = audio.getChannelData(1)
      for (let j = 0; j < pcm.length; j++) pcm[j] = (pcm[j] + right[j]) * .5
    }
    if (!boundary) return pcm
    // Warm up Opus with the preceding cluster. If its packet layout is
    // unfamiliar or the total disagrees, measure the overlap by decoding it.
    const overlap = count?.samples === pcm.length
      ? count.overlap : (await read({ input: input.slice(0, boundary) })).length
    if (pcm.length <= overlap) throw Error('Empty audio window')
    return pcm.subarray(overlap)
  }

  // Decode a few windows at a time, in order. A slow consumer cannot
  // grow this queue. Observe rejections even if the consumer stops early.
  const cores = globalThis.navigator?.hardwareConcurrency || 2
  const depth = cores >= 8 ? 4 : cores >= 4 ? 2 : 1
  const pending = []
  async function take(final) {
    const result = await pending.shift()
    signal?.throwIfAborted()
    if ('error' in result) throw result.error
    return { pcm: result.pcm, final }
  }
  for await (const part of windows(blob, signal)) {
    signal?.throwIfAborted()
    if (pending.length >= depth) yield await take(false)
    pending.push(read(part).then(pcm => ({ pcm }), error => ({ error })))
  }
  while (pending.length) yield await take(pending.length === 1)
}

// Times are relative to this mic file. The caller adds its meeting offset.
// A silent track yields no clips. A decoding failure must remain distinguishable.
export function speechClips(blob, signal, scanned) {
  return extract(blob, signal, scanned, true)
}

// Use the same gate, padding and cuts to preview exactly what would be sent.
// Do not construct any WAV data until the user requests a transcription.
export function speechRanges(blob, signal, scanned) {
  return extract(blob, signal, scanned, false)
}

async function* extract(blob, signal, scanned, includeAudio) {
  signal?.throwIfAborted()
  let offset = 0, held = 0, partial = 0
  let levels = new Float32Array()
  const parts = []
  try {
    for await (const { pcm, final } of decoded(blob, signal)) {
      if (includeAudio) parts.push(pcm)
      const length = held + pcm.length
      const { energy, remainder } = addFrames(pcm, held, levels, partial)
      const { ranges, keep } = turns(energy, length, final)
      for (const [from, to] of ranges) {
        signal?.throwIfAborted()
        const clip = {
          startMs: Math.round((offset + from) * 1000 / rate),
          endMs: Math.round((offset + to) * 1000 / rate),
        }
        if (includeAudio) clip.blob = wav(parts, from, to)
        yield clip
        signal?.throwIfAborted()
      }
      offset += final ? length : keep
      // Even a completely silent microphone can span hours. Report only
      // samples we have finished, excluding any turn held for the next window.
      scanned?.(Math.round(offset * 1000 / rate))
      signal?.throwIfAborted()
      if (!final) {
        held = length - keep
        levels = energy.slice(keep / frame, Math.floor(length / frame))
        partial = remainder
        // Retain views only while a WAV clip needs them. Preflight keeps
        // just the energy values, never an unfinished turn of raw audio.
        let drop = keep
        while (parts.length && drop >= parts[0].length) drop -= parts.shift().length
        if (parts.length && drop) parts[0] = parts[0].subarray(drop)
      }
    }
  } catch {
    signal?.throwIfAborted()
    throw new DOMException('Could not decode the microphone recording.', 'EncodingError')
  }
}
