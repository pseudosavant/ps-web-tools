import { speechClips } from './speech-audio.js'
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
  const segments = Array.isArray(result.segments) ? result.segments.filter(seg => clean(seg?.text)) : []
  if (segments.length && segments.every(seg => Number.isFinite(seg.start) && Number.isFinite(seg.end) &&
      seg.end > seg.start && seg.start >= 0 && seg.start * 1000 < end - start)) {
    return segments.flatMap(seg => cuesForText(speaker, start + Math.round(seg.start * 1000),
      Math.min(end, start + Math.round(seg.end * 1000)), clean(seg.text)))
  }
  return cuesForText(speaker, start, end, clean(result.text) || segments.map(seg => clean(seg.text)).join(' '))
}

export function newTranscript() {
  return { cues: [], track: 0, clips: 0, complete: false, summary: '', busy: false, unsaved: false }
}

// Checkpoint only after a successful response. A retry decodes the interrupted
// track again but skips every clip already paid for. Keep the audio local
// until the user explicitly starts or resumes with the displayed provider.
export async function transcribe(files, notes, provider, signal, progress, clips = speechClips, recognize = transcribeClip) {
  const names = speakers(files.microphones)
  try {
    while (notes.track < names.length) {
      signal.throwIfAborted()
      const track = files.microphones[notes.track]
      const speaker = names[notes.track]
      let index = 0
      progress(notes.track + 1, names.length)
      for await (const clip of clips(track.blob, signal)) {
        if (index++ < notes.clips) continue
        signal.throwIfAborted()
        const result = await recognize(provider, clip.blob, signal)
        signal.throwIfAborted()
        const start = track.offsetMs + clip.startMs
        const end = Math.min(files.durationMs, track.offsetMs + clip.endMs)
        const cues = timedCues(speaker, start, end, result)
        notes.cues.push(...cues)
        if (cues.length) notes.unsaved = true
        notes.clips++
        progress(notes.track + 1, names.length, clip.endMs / Math.max(1, files.durationMs - track.offsetMs))
      }
      notes.track++
      notes.clips = 0
    }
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
