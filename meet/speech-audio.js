// Convert one locally recorded microphone at a time. Keep time in decoded
// samples until export so rounding does not accumulate across a long meeting.
const rate = 16000
const frame = rate / 50 // 20 ms
const padding = 12
const pause = 50
// A short first request gets the upload queue moving. Keep this decision
// per microphone so estimates and retries use exactly the same boundaries.
const firstLimit = 12 * 50
const limit = 60 * 50
const quiet = 1e-7 // -70 dBFS

// Browser decodes and Blob reads lack an abort option. Stop waiting when
// requested, even if a device interruption leaves a native promise pending.
function waitForRead(operation, signal) {
  if (!signal) return operation
  return new Promise((resolve, reject) => {
    const cancel = () => reject(signal.reason)
    signal.addEventListener('abort', cancel, { once: true })
    Promise.resolve(operation).then(resolve, reject).finally(() => signal.removeEventListener('abort', cancel))
    if (signal.aborted) cancel()
  })
}

function wav(parts, start, end, energy) {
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
  // Reuse the decoder's 20 ms power readings. On cached preflight
  // replays collect them during encoding, without retaining another WAV.
  const levels = energy || new Float32Array(Math.ceil((end - start) / frame))
  let pos = 44, count = 0, power = 0, index = 0
  for (const pcm of parts) {
    const stop = Math.min(end, pcm.length)
    for (let i = Math.max(0, start); i < stop; i++) {
      if (!energy) {
        power += pcm[i] * pcm[i]
        if (++count === frame) {
          levels[index++] = power / frame
          count = power = 0
        }
      }
      const value = Math.round(pcm[i] * 32768)
      data.setInt16(pos, Math.max(-32768, Math.min(32767, value)), true)
      pos += 2
    }
    start -= pcm.length
    end -= pcm.length
    if (end <= 0) break
  }
  if (count) levels[index] = power / frame
  return { blob: new Blob([data], { type: 'audio/wav' }), energy: levels }
}

// Within the last six seconds, favor a sustained break over a brief dip
// inside a word. Never trim or overlap the audio to create that break.
function split(energy, start, at, cap = limit) {
  // The first active frame after a pause can be past the clip limit.
  // Include up to 240 ms of trailing padding in the next clip's 300 ms
  // minimum. The last decoded frame can itself be shorter than 20 ms.
  const latest = Math.min(start + cap, at - (15 - padding), energy.length - 16)
  let best = Infinity, cut = latest
  for (let i = latest; i >= at - 300; i--) {
    let sum = 0
    for (let j = i - 3; j < i + 3; j++) sum += energy[j]
    if (sum < best) { best = sum; cut = i }
  }
  // A steady fan can keep an entire pause above the mute gate. Accept
  // frames close to the quietest 120 ms, provided they are at least 12 dB
  // below the local mean. This threshold only selects a cut, never a mute.
  let left = cut, right = cut
  const from = at - 300
  let total = 0
  for (let i = from; i < at; i++) total += energy[i]
  const floor = Math.max(quiet, Math.min(best / 6 * 1.3, total / 300 / 16))
  // Keep at least 80 ms on each side. Favor the later of equal pauses.
  let edge = from, margin = 4
  for (let i = from; i <= at; i++) {
    if (i < at && energy[i] <= floor) continue
    const middle = Math.min(latest, Math.round((edge + i) / 2))
    const distance = Math.min(middle - edge, i - middle)
    if (distance >= margin) {
      margin = distance
      left = edge
      right = i
    }
    edge = i + 1
  }
  if (left === right) {
    // No sustained pause. Use the quietest 120 ms as before.
    if (energy[cut - 1] > quiet || energy[cut] > quiet) return cut
    while (left > at - 300 && energy[left - 1] <= quiet) left--
    while (right < at && energy[right] <= quiet) right++
  }
  // Center the cut in a genuine pause to give both words some context.
  // A nearby whole second also avoids rounding up a request. Only use it
  // with 120 ms of silence on either side and within 100 ms of the middle.
  const middle = Math.min(latest, Math.round((left + right) / 2))
  const whole = start + Math.round((middle - start) / 50) * 50
  return whole >= left + 6 && whole <= right - 6 && whole <= latest && Math.abs(whole - middle) <= 5 ? whole : middle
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

function turns(energy, length, final, continuing, first) {
  // This conservative gate skips muted tracks, including Opus comfort noise.
  // Require two adjacent active frames. Keep quiet words and short pauses.
  const active = i => energy[i] > quiet
  const ranges = []
  let cap = first ? firstLimit : limit
  let start = continuing ? 0 : undefined, last, previous = 0
  for (let i = 0; i < energy.length; i++) {
    if (active(i) && (active(i - 1) || active(i + 1))) {
      start ??= Math.max(previous, i - padding)
      last = i
      if (i - start >= cap) {
        // If the tail is still unknown, decide on the next decode window.
        if (!final && i + 16 > energy.length) break
        const cut = split(energy, start, i, cap)
        ranges.push([start * frame, cut * frame])
        cap = limit
        start = cut
      }
    }
    // The first active frame after a pause might be the last frame of the
    // decode window. Wait for its neighbor before deciding if the turn ended.
    if (!final && i === energy.length - 1 && active(i)) break
    if (start !== undefined && (i - last >= pause || (final && i === energy.length - 1))) {
      previous = Math.min(start + cap, last + 1 + padding)
      ranges.push([start * frame, Math.min(previous * frame, length)])
      cap = limit
      start = undefined
    }
  }
  // An unfinished turn may straddle two decode windows. Otherwise retain
  // enough for the next onset, including a partial final frame.
  const keep = start ?? Math.max(previous, energy.length - padding - 2)
  return { ranges, keep: keep * frame, open: start !== undefined }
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
    const chunk = blob.slice(base, base + stride + marker.length - 1)
    const bytes = new Uint8Array(await waitForRead(chunk.arrayBuffer(), signal))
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
  let headerSize, overlap = 0
  function part(end) {
    const from = points[0]
    const boundary = overlap ? headerSize + points[1] - from : 0
    return { from, end, boundary, headerSize }
  }
  for await (const start of clusters(blob, signal)) {
    headerSize ??= start
    if (points.length === step + overlap) {
      yield part(start)
      points.splice(0, points.length - 1)
      overlap = 1
    }
    points.push(start)
  }
  yield overlap ? part(blob.size) : {}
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

async function* decoded(blob, signal, plan, omitted) {
  let context
  async function read({ input, boundary, headerSize, from, end }) {
    signal?.throwIfAborted()
    input ??= from === undefined ? blob : new Blob([blob.slice(0, headerSize), blob.slice(from, end)])
    const bytes = await input.arrayBuffer()
    signal?.throwIfAborted()
    const count = boundary && opusWindow(new Uint8Array(bytes), headerSize, boundary)
    context ??= new OfflineAudioContext(1, 1, rate)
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
  let window = 0
  async function take(final) {
    const result = await waitForRead(pending.shift(), signal)
    signal?.throwIfAborted()
    if ('error' in result) throw result.error
    return { pcm: result.pcm, final }
  }
  const source = omitted ? plan.windows : windows(blob, signal)
  for await (const part of source) {
    if (plan && !omitted) plan.windows.push(part)
    signal?.throwIfAborted()
    if (pending.length >= depth) yield await take(false)
    if (omitted?.[window++]) pending.push({ pcm: null })
    else pending.push(read(part).then(pcm => ({ pcm }), error => ({ error })))
  }
  while (pending.length) yield await take(pending.length === 1)
}

// A completed estimate is tied to the exact, immutable microphone Blob.
// Keep only byte offsets, sample counts and turn boundaries. Reuse
// the original decoder warm-up for every window with audio still needed.
const scans = new WeakMap()

function interval(start, end) {
  return {
    startMs: Math.round(start * 1000 / rate),
    endMs: Math.round(end * 1000 / rate),
  }
}

async function* replay(blob, signal, scanned, skip, plan) {
  const { lengths, ranges } = plan
  signal?.throwIfAborted()
  const needed = ranges.map((_, i) => !skip?.(i + 1))
  let pos = 0, next = 0
  const omitted = lengths.map(length => {
    while (next < ranges.length && (!needed[next] || ranges[next][1] <= pos)) next++
    pos += length
    return next === ranges.length || ranges[next][0] >= pos
  })
  let window = 0, offset = 0, index = 0
  const parts = []
  try {
    for await (const { pcm } of decoded(blob, signal, plan, omitted)) {
      const length = lengths[window++]
      if (!length || (pcm && pcm.length !== length)) throw Error('Decoder timing changed')
      const boundary = offset + length
      while (index < ranges.length && ranges[index][0] < boundary) {
        signal?.throwIfAborted()
        const [start, end] = ranges[index]
        if (needed[index]) parts.push(pcm.subarray(Math.max(0, start - offset), end - offset))
        if (end > boundary) break
        const clip = interval(start, end)
        if (needed[index]) Object.assign(clip, wav(parts, 0, end - start))
        parts.length = 0
        index++
        yield clip
        signal?.throwIfAborted()
      }
      offset = boundary
      scanned?.(Math.round(Math.min(offset, ranges[index]?.[0] ?? offset) * 1000 / rate))
    }
    if (index !== ranges.length || window !== lengths.length) throw Error('Incomplete microphone')
  } catch {
    signal?.throwIfAborted()
    scans.delete(blob)
    throw new DOMException('Could not decode the microphone recording.', 'EncodingError')
  }
}

// Times are relative to this mic file. The caller adds its meeting offset.
// A silent track yields no clips. A decoding failure must remain distinguishable.
export function speechClips(blob, signal, scanned, skip) {
  const plan = scans.get(blob)
  return plan ? replay(blob, signal, scanned, skip, plan) : extract(blob, signal, scanned, true, skip)
}

// Use the same gate, padding and cuts to preview exactly what would be sent.
// Do not construct any WAV data until the user requests a transcription.
export function speechRanges(blob, signal, scanned) {
  return extract(blob, signal, scanned, false)
}

async function* extract(blob, signal, scanned, includeAudio, skip) {
  signal?.throwIfAborted()
  let offset = 0, held = 0, partial = 0, index = 0, continuing = false
  const plan = !includeAudio && blob instanceof Blob && blob.type.startsWith('audio/webm')
    ? { windows: [], lengths: [], ranges: [] } : null
  let levels = new Float32Array()
  const parts = []
  try {
    for await (const { pcm, final } of decoded(blob, signal, plan)) {
      if (includeAudio) parts.push(pcm)
      plan?.lengths.push(pcm.length)
      const length = held + pcm.length
      const { energy, remainder } = addFrames(pcm, held, levels, partial)
      const { ranges, keep, open } = turns(energy, length, final, continuing, index === 0)
      // A split may leave more silence before the next word than the usual
      // onset padding. Preserve that boundary when decoding another window.
      continuing = open
      for (const [from, to] of ranges) {
        signal?.throwIfAborted()
        const clip = interval(offset + from, offset + to)
        plan?.ranges.push([offset + from, offset + to])
        // A resumed upload still verifies every boundary. Skip the PCM
        // conversion and allocation for clips with an accepted response.
        index++
        if (includeAudio && !skip?.(index)) {
          Object.assign(clip, wav(parts, from, to, energy.slice(from / frame, Math.ceil(to / frame))))
        }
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
    if (plan?.lengths.length > 1) scans.set(blob, plan)
  } catch {
    signal?.throwIfAborted()
    throw new DOMException('Could not decode the microphone recording.', 'EncodingError')
  }
}
