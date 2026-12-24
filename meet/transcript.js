import { speechClips, speechRanges } from './speech-audio.js'
import { transcribeClip } from './ai-services.js'

function clean(text) {
  return typeof text === 'string' ? text.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ').replaceAll('-->', '→').trim() : ''
}

function speakers(tracks) {
  const used = new Set()
  return tracks.map(({ label }, index) => {
    const name = clean(label) || '#' + (index + 1)
    let unique = name
    for (let n = 2; used.has(unique); n++) unique = name + ' (' + n + ')'
    used.add(unique)
    return unique
  })
}

// Short turns retain their actual microphone times. If a service only returns
// text, distribute a long turn across readable cues by character count.
// This estimates subtitle timing within the turn, never the speaker identity.
function cuesForText(speaker, start, end, text) {
  if (!text || end <= start) return []
  const chars = Array.from(text)
  const count = Math.min(Math.ceil(chars.length / 78), Math.max(1, Math.floor((end - start) / 1100)))
  const cues = []
  let from = 0, at = start
  for (let i = 0; i < count; i++) {
    let to = Math.round(from + (chars.length - from) / (count - i))
    if (i + 1 < count) {
      const pivot = to
      while (to > from + 12 && to > pivot - 18 && !/[\s。！？]/u.test(chars[to - 1])) to--
      if (!/[\s。！？]/u.test(chars[to - 1])) to = pivot
    }
    const until = start + Math.round((end - start) * to / chars.length)
    const line = chars.slice(from, to).join('').trim()
    if (line && until > at) cues.push({ speaker, start: at, end: until, text: line })
    from = to
    at = until
  }
  return cues
}

export function timedCues(speaker, start, end, result) {
  const text = clean(result.text)
  const segments = []
  for (const part of Array.isArray(result.segments) ? result.segments : []) {
    const line = clean(part?.text)
    if (!line) continue
    segments.push({
      text: line,
      start: Number.isFinite(part.start) && part.start >= 0 ? start + Math.round(part.start * 1000) : NaN,
      end: Number.isFinite(part.end) ? Math.min(end, start + Math.round(part.end * 1000)) : NaN,
    })
  }
  // Partial segment lists and timestamps that collapse when rounded to ms can
  // otherwise silently drop words. Fall back to timing the complete clip text.
  const joined = segments.map(seg => seg.text).join(' ')
  const matches = !text || text.replace(/\s/g, '') === joined.replace(/\s/g, '')
  if (matches && segments.every((seg, i) => seg.end > seg.start && (!i || seg.start >= segments[i - 1].start))) {
    return segments.flatMap(seg => cuesForText(speaker, seg.start, seg.end, seg.text))
  }
  return cuesForText(speaker, start, end, text || joined)
}

export function newTranscript() {
  return { cues: [], track: 0, clips: 0, checkpoint: 0, complete: false, summary: '', busy: false, unsaved: false }
}

// Scan and upload walk exactly the same intervals. A scan gets a private
// cursor. Only an accepted response advances the real retry checkpoint.
async function walk(files, cursor, signal, progress, clips, visit) {
  const names = speakers(files.microphones)
  while (cursor.track < names.length) {
    signal.throwIfAborted()
    const track = files.microphones[cursor.track]
    let index = 0
    const duration = Math.max(1, files.durationMs - track.offsetMs)
    let processed = -1
    function scanned(ms) {
      const value = Math.min(1, Math.max(0, ms / duration))
      if (value <= processed) return
      processed = value
      progress(cursor.track + 1, names.length, value)
    }
    scanned(cursor.checkpoint - track.offsetMs)
    for await (const clip of clips(track.blob, signal, scanned)) {
      signal.throwIfAborted()
      const start = track.offsetMs + clip.startMs
      const end = Math.min(files.durationMs, track.offsetMs + clip.endMs)
      if (start >= files.durationMs) break // Ignore trailing encoder padding.
      if (!(end > start)) throw new DOMException('Invalid microphone timing.', 'EncodingError')
      index++
      if (index <= cursor.clips) {
        if (index === cursor.clips && end !== cursor.checkpoint) {
          throw new DOMException('Microphone timing changed.', 'EncodingError')
        }
        continue
      }
      await visit(clip, names[cursor.track], start, end)
      cursor.clips++
      cursor.checkpoint = end
      // A successful response may arrive just as the user stops. Keep it
      // before honoring cancellation so a manual resume won't post it twice.
      signal.throwIfAborted()
      scanned(end - track.offsetMs)
    }
    signal.throwIfAborted()
    if (index < cursor.clips) throw new DOMException('Incomplete microphone track.', 'EncodingError')
    cursor.track++
    cursor.clips = 0
    cursor.checkpoint = 0
  }
}

// The OpenAI usage reports for our WAV clips round each request up to
// whole seconds. This is guidance, not a quote or a spending limit.
function account(estimate, clip, delta) {
  const ms = clip.endMs - clip.startMs
  estimate.count += delta
  estimate.ms += delta * ms
  estimate.seconds += delta * Math.ceil(ms / 1000)
}

export function estimatedPrice(provider, estimate) {
  // https://developers.openai.com/api/docs/models/gpt-transcribe
  return provider === 'openai' ? estimate.seconds * 0.0045 / 60 : null
}

export async function estimateSpeech(files, notes, signal, progress, ranges = speechRanges) {
  const { track, clips, checkpoint } = notes
  const estimate = { count: 0, ms: 0, seconds: 0 }
  await walk(files, { track, clips, checkpoint }, signal, progress, ranges, clip => account(estimate, clip, 1))
  signal.throwIfAborted()
  return estimate
}

export async function transcribe(files, notes, provider, signal, progress, clips = speechClips, recognize = transcribeClip) {
  try {
    await walk(files, notes, signal, progress, clips, async (clip, speaker, start, end) => {
      const result = await recognize(provider, clip.blob, signal)
      const cues = timedCues(speaker, start, end, result)
      notes.cues.push(...cues)
      if (cues.length) notes.unsaved = true
      if (notes.estimate) account(notes.estimate, clip, -1)
    })
    notes.complete = true
  } finally {
    notes.cues.sort((a, b) => a.start - b.start || a.end - b.end)
  }
}

export function stamp(ms, format = 'txt') {
  const s = Math.floor(ms / 1000)
  const time = [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
    .map(n => String(n).padStart(2, '0')).join(':')
  if (format === 'txt') return time
  return time + (format === 'srt' ? ',' : '.') + String(ms % 1000).padStart(3, '0')
}

export function captions(cues, format) {
  const lines = cues.map(({ speaker, text, start, end }, i) => {
    const line = clean(speaker) + ': ' + clean(text)
    if (format === 'txt') return '[' + stamp(start) + '] ' + line
    const timing = stamp(start, format) + ' --> ' + stamp(end, format)
    const safe = line.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    return (format === 'srt' ? i + 1 + '\n' : '') + timing + '\n' + safe
  })
  const result = lines.join(format === 'txt' ? '\n' : '\n\n') + '\n'
  if (format === 'srt') return result.replaceAll('\n', '\r\n')
  return format === 'vtt' ? 'WEBVTT\n\n' + result : result
}
