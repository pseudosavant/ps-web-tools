import { speechClips, speechRanges } from './speech-audio.js'
import { transcribeClip } from './ai-services.js'
import { speechAnchors } from './speech-timing.js'

export function clean(text) {
  return typeof text === 'string' ? text.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ').replaceAll('-->', '→').trim() : ''
}

export function speakers(tracks) {
  const used = new Set()
  return tracks.map(({ label }, index) => {
    const name = clean(label) || '#' + (index + 1)
    let unique = name
    for (let n = 2; used.has(unique); n++) unique = name + ' (' + n + ')'
    used.add(unique)
    return unique
  })
}

// Short internal anchors keep overlaps, retries and summary links accurate.
// Without provider timing, positions inside a clip are estimates. They are
// not evidence that the speaker stopped, or that a sentence ended.
function cuesForText(speaker, start, end, text) {
  if (!text || end <= start) return []
  const chars = Array.from(text)
  const count = Math.min(Math.ceil(chars.length / 78), Math.max(1, Math.floor((end - start) / 1100)))
  const cues = []
  let from = 0, at = start
  for (let i = 0; i < count && from < chars.length; i++) {
    let to = Math.round(from + (chars.length - from) / (count - i))
    if (i + 1 < count) {
      const pivot = to
      while (to > from + 12 && to > pivot - 18 && !/[\s。！？]/u.test(chars[to - 1])) to--
      if (!/[\s。！？]/u.test(chars[to - 1])) {
        to = pivot
        while (to < chars.length && !/[\s。！？\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(chars[to - 1])) to++
      }
    }
    const until = start + Math.round((end - start) * to / chars.length)
    const line = chars.slice(from, to).join('').trim()
    if (line && until > at) cues.push({ speaker, start: at, end: until, text: line })
    from = to
    at = until
  }
  return cues
}

export function timedCues(speaker, start, end, result, energy) {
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
  const line = text || joined
  if (energy && line && end - start >= 3000) {
    const chars = Array.from(line)
    const anchors = speechAnchors(chars, energy, end - start)
    if (anchors) {
      const rows = []
      let last = anchors[0]
      for (const point of anchors.slice(1)) {
        const part = chars.slice(last.index, point.index).join('').trim()
        // Never alter words or spacing to accommodate a timing suggestion.
        if (point.index < chars.length && spaceBetween(part, chars[point.index]) !==
            (/\s/u.test(chars[point.index - 1]) ? ' ' : '')) continue
        rows.push(...cuesForText(speaker, start + last.ms, start + point.ms, part))
        last = point
      }
      return rows
    }
  }
  return cuesForText(speaker, start, end, line)
}

export function spaceBetween(left, right) {
  if (/^[,.;:!?)\]}…。、，：；！？）」』،؟।]/u.test(right) || /[(\[「『（]$/u.test(left)) return ''
  return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}。、，：；！？]$/u.test(left) &&
    /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}「『（]/u.test(right) ? '' : ' '
}

// Group before filtering. Otherwise hiding a second speaker would erase
// interruptions. Leave the original timed cues in the recording for seeks,
// citations and partial transcription checkpoints.
export function speakerTurns(cues, gaps = []) {
  const turns = []
  const pauses = gaps.map(gap => gap.atMs ?? gap.startMs).sort((a, b) => a - b)
  let gap = 0, last
  for (const cue of cues) {
    const turn = turns.at(-1)
    while (pauses[gap] <= last?.start) gap++
    if (!turn || cue.paragraph || turn.speaker !== cue.speaker || cue.start - turn.end > 450 ||
        pauses[gap] <= cue.start || turn.text.length + 1 + cue.text.length > 65536) {
      turns.push(cue)
    } else {
      const group = turn.parts ? turn : (turns[turns.length - 1] = { ...turn, parts: [turn] })
      group.text += spaceBetween(last.text, cue.text) + cue.text
      group.end = Math.max(group.end, cue.end)
      group.parts.push(cue)
    }
    last = cue
  }
  return turns
}

// Subtitle breaks are only allowed between sentences. Map each break back
// into the matching source fragment, preserving precise provider timestamps
// where possible. A long unpunctuated sentence stays intact.
let sentences
function subtitles(turn) {
  if ((turn.text.length <= 140 && turn.end - turn.start <= 10000) || !Intl.Segmenter) return [turn]
  sentences ??= new Intl.Segmenter('en', { granularity: 'sentence' })
  const parts = turn.parts || [turn], rows = []
  let part = 0, offset = 0, from = 0, start = turn.start
  for (const { index, segment } of sentences.segment(turn.text)) {
    const to = index + segment.length
    if (to === turn.text.length) break
    const trimmed = segment.trimEnd()
    if (/\b(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|St|(?:[a-z]\.)+[a-z])\.$/iu.test(trimmed)) continue
    while (part + 1 < parts.length && index + trimmed.length > offset + parts[part].text.length) {
      offset += parts[part].text.length + spaceBetween(parts[part].text, parts[part + 1].text).length
      part++
    }
    const cue = parts[part]
    const fraction = Math.min(1, (to - offset) / cue.text.length)
    const end = cue.start + Math.round(fraction * (cue.end - cue.start))
    if (end - start < 1000 || end >= turn.end || (to - from < 80 && end - start < 6000)) continue
    rows.push({ speaker: turn.speaker, start, end, text: turn.text.slice(from, to).trim() })
    start = end
    from = to
  }
  rows.push({ speaker: turn.speaker, start, end: turn.end, text: turn.text.slice(from).trim() })
  return rows
}

export function newTranscript() {
  return { cues: [], track: 0, clips: 0, checkpoint: 0, complete: false, summary: '', busy: false, unsaved: false }
}

// Preserve track identity across edits, even with duplicate display names or
// microphones excluded from transcription. Never rename the original audio.
export function transcriptSpeakers(take) {
  return take.notes?.names ?? speakers(take.files.microphones || [])
}

export function editCue(take, cue, name, line) {
  const { notes } = take
  const names = transcriptSpeakers(take)
  const index = names.indexOf(cue.speaker)
  const speaker = clean(name)
  const text = clean(line)
  const parts = cue.parts || [cue]
  const first = notes.cues.indexOf(parts[0])
  if (notes.busy || !notes.complete || index < 0 || first < 0 ||
      parts.some((part, i) => part !== notes.cues[first + i] || part.speaker !== cue.speaker)) return false
  if (!speaker || speaker.length > 256 || !text || text.length > 65536) return false
  if (speaker === cue.speaker && text === cue.text) return true
  if (speaker !== cue.speaker) {
    if (names.includes(speaker)) return false
    const original = cue.speaker
    notes.names = [...names]
    notes.names[index] = speaker
    for (const row of notes.cues) if (row.speaker === original) row.speaker = speaker
    cue.speaker = speaker
  }
  if (cue.text !== text) {
    // A user edit replaces real words. Do not try to stitch its edges back
    // onto a previously split word or cue when the summary is regenerated.
    delete parts[0].joiner
    const after = notes.cues[first + parts.length]
    if (after) delete after.joiner
    parts[0].text = text
    parts[0].end = cue.end
    if (parts.length > 1) notes.cues.splice(first + 1, parts.length - 1)
    cue.text = text
  }
  // A renamed microphone can affect every attribution in the summary.
  notes.summary = ''
  notes.summarySaved = false
  notes.saved = 0
  notes.unsaved = true
  return true
}

// Scan and upload walk exactly the same intervals. A scan gets a private
// cursor. Only an accepted response advances the real retry checkpoint.
async function walk(files, cursor, signal, progress, clips, visit, finishTrack) {
  const remaining = new Set(cursor.receipts?.keys())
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
    const skip = number => number <= cursor.clips || cursor.receipts?.has(cursor.track + '/' + number)
    for await (const clip of clips(track.blob, signal, scanned, skip)) {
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
      const key = cursor.track + '/' + index
      const receipt = cursor.receipts?.get(key)
      if (receipt && (receipt.start !== start || receipt.end !== end)) {
        throw new DOMException('Microphone timing changed.', 'EncodingError')
      }
      remaining.delete(key)
      await visit(clip, names[cursor.track], start, end, key, index, Boolean(receipt))
      cursor.clips++
      cursor.checkpoint = end
      // A successful response may arrive just as the user stops. Keep it
      // before honoring cancellation so a manual resume won't post it twice.
      signal.throwIfAborted()
      scanned(end - track.offsetMs)
    }
    signal.throwIfAborted()
    if (index < cursor.clips || [...remaining].some(key => key.startsWith(cursor.track + '/'))) {
      throw new DOMException('Incomplete microphone track.', 'EncodingError')
    }
    if (finishTrack) await finishTrack(cursor.track)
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

export async function estimateSpeech(files, notes, signal, progress, ranges = speechRanges, onTrack) {
  const { track, clips, checkpoint, receipts } = notes
  const estimate = { count: 0, ms: 0, seconds: 0 }
  let current = { ...estimate }
  await walk(files, { track, clips, checkpoint, receipts }, signal, progress, ranges,
    (clip, speaker, start, end, key, index, accepted) => {
      if (accepted) return
      account(estimate, clip, 1)
      if (onTrack) account(current, clip, 1)
    }, onTrack && (index => {
      onTrack(index, current)
      current = { count: 0, ms: 0, seconds: 0 }
    }))
  signal.throwIfAborted()
  return estimate
}

export const parallelClips = 3

// Keep successful responses even when an earlier clip is still in flight.
// Only the contiguous prefix advances the retry cursor. The sparse receipts
// cover later successes if an earlier upload fails or the user stops.
export async function transcribe(files, notes, provider, signal, progress,
  clips = speechClips, recognize = transcribeClip, concurrency = provider === 'openai' && notes.parallel !== false ? parallelClips : 1) {
  const width = Number.isInteger(concurrency) ? Math.min(4, Math.max(1, concurrency)) : 1
  // Reserve before posting, including pending jobs. A decoder that changes
  // its output must never silently overrun a local estimate in this pass.
  const allowance = notes.estimate && { ...notes.estimate }
  const waiting = [], active = new Set()
  const receipts = notes.receipts ??= new Map()
  let failure
  function check() {
    signal.throwIfAborted()
    if (failure) throw failure
  }
  function advance() {
    while (waiting[0]?.ready) waiting.shift().commit()
  }
  function defer(commit) {
    waiting.push({ ready: true, commit })
    advance()
  }
  async function waitForRoom(limit = Infinity) {
    while (active.size && (active.size >= limit || waiting.length > width * 6)) {
      await Promise.race(active)
      check()
    }
  }
  async function finishTrack(track) {
    check()
    defer(() => {
      notes.track = track + 1
      notes.clips = 0
      notes.checkpoint = 0
    })
    await waitForRoom()
  }
  function report(track, total, fraction) {
    check()
    // Report completed uploads, never how far ahead the decoder ran.
    const last = waiting.at(-1)
    if (last?.progress === track) last.commit = () => progress(track, total, fraction)
    else if (last) waiting.push({ ready: true, progress: track, commit: () => progress(track, total, fraction) })
    else progress(track, total, fraction)
  }

  async function send(clip, speaker, start, end, key, index, accepted) {
    // Decode one WAV locally while the previous requests are in flight.
    // Waiting here bounds the extra material to one clip (at most 1.92 MB)
    // and prevents the next upload if a response fails during preparation.
    if (!accepted && active.size >= width) await waitForRoom(width)
    check()
    const slot = {
      ready: accepted,
      commit() {
        notes.clips = index
        notes.checkpoint = end
        receipts.delete(key)
      },
    }
    waiting.push(slot)
    if (accepted) {
      advance()
      return waitForRoom()
    }
    if (allowance) {
      account(allowance, clip, -1)
      if (allowance.count < 0 || allowance.seconds < 0 || allowance.ms < 0) {
        throw new DOMException('Microphone timing changed.', 'EncodingError')
      }
    }
    const task = (async () => {
      const result = await recognize(provider, clip.blob, signal)
      const cues = timedCues(speaker, start, end, result, clip.energy)
      notes.cues.push(...cues)
      if (cues.length) notes.unsaved = true
      if (notes.estimate) account(notes.estimate, clip, -1)
      receipts.set(key, { start, end })
      slot.ready = true
      advance()
    })().catch(error => {
      failure ??= error || Error('Transcription failed')
      if (!signal.aborted && width > 1) notes.parallel = false
    }).finally(() => active.delete(task))
    active.add(task)
    // Bound both outstanding requests and work behind a stalled first clip.
    // Validate the first request before sending more to a new provider.
    await waitForRoom(confirmed ? Infinity : 1)
    confirmed = true
  }

  let confirmed = false
  try {
    await walk(files, { ...notes }, signal, report, clips, send, finishTrack)
  } catch (error) {
    // The decoder may wrap a progress callback error as an encoding error.
    failure ??= error
  } finally {
    // On a provider error, do not launch more work. Collect valid replies
    // already on their way. User cancellation aborts every request via signal.
    await Promise.all(active)
    const order = new Map(speakers(files.microphones).map((name, index) => [name, index]))
    notes.cues.sort((a, b) => a.start - b.start || a.end - b.end || order.get(a.speaker) - order.get(b.speaker))
  }
  check()
  notes.complete = true
}

// Any run of 22 matching characters includes a 15-character substring
// starting at a multiple of eight. Verify the seven remaining characters
// on either side. A shorter prefix match alone isn't enough for a warning.
function sharedPhrase(a, b) {
  if (a.length < 22 || b.length < 22) return false
  if (a.length > b.length) return sharedPhrase(b, a)
  for (let i = 0; i <= a.length - 15; i += 8) {
    const part = a.slice(i, i + 15)
    for (let j = b.indexOf(part); j >= 0; j = b.indexOf(part, j + 1)) {
      let back = 0
      while (back < 7 && i > back && j > back && a[i - back - 1] === b[j - back - 1]) back++
      const n = 22 - back
      if (i + n <= a.length && a.slice(i + 15, i + n) === b.slice(j + 15, j + n)) return true
    }
  }
  return false
}

// Look for long phrases heard almost simultaneously on different mics.
// This is a reason to check the attribution, never to delete either turn.
export function possibleCrosstalk(cues) {
  const recent = new Map(), tails = new Map()
  for (const cue of cues) {
    const text = cue.text.slice(0, 512).normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')
    if (!text) continue
    // Subtitle boundaries can differ across microphones. Include the end
    // of the preceding cue only when the two are nearly contiguous.
    const previous = tails.get(cue.speaker)
    const phrase = previous && previous.end + 500 >= cue.start ? previous.tail + text : text
    tails.set(cue.speaker, { tail: text.slice(-21), end: cue.end })
    if (phrase.length < 22) continue
    for (const [speaker, other] of recent) {
      if (other.end + 2000 < cue.start) recent.delete(speaker)
      else if (speaker !== cue.speaker && sharedPhrase(phrase, other.text)) return true
    }
    recent.set(cue.speaker, { text: phrase, end: cue.end })
  }
  return false
}

export function stamp(ms, format = 'txt') {
  const s = Math.floor(ms / 1000)
  const time = [Math.floor(s / 3600), Math.floor(s / 60) % 60, s % 60]
    .map(n => String(n).padStart(2, '0')).join(':')
  if (format === 'txt') return time
  return time + (format === 'srt' ? ',' : '.') + String(ms % 1000).padStart(3, '0')
}

export function captions(cues, format, gaps = []) {
  const plain = format === 'txt' || format === 'summary'
  const turns = format === 'summary' ? cues : speakerTurns(cues, gaps)
  // A second voice can start before a long turn's final subtitle.
  const rows = plain ? turns : turns.flatMap(subtitles).sort((a, b) => a.start - b.start)
  const lines = rows.map(({ speaker, text, start, end }, i) => {
    const line = clean(speaker) + ': ' + clean(text)
    if (plain) return '[' + stamp(start) + '] ' + line
    const timing = stamp(start, format) + ' --> ' + stamp(end, format)
    const safe = line.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
    return (format === 'srt' ? i + 1 + '\n' : '') + timing + '\n' + safe
  })
  const result = lines.join(plain ? '\n' : '\n\n') + '\n'
  if (format === 'srt') return result.replaceAll('\n', '\r\n')
  return format === 'vtt' ? 'WEBVTT\n\n' + result : result
}
