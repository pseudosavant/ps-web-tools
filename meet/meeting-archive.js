import { recordingFiles } from './recording-files.js'
import { attachmentLimit } from './recording-import.js'
import { summaryText } from './recap.js'
import { captions, clean, newTranscript, transcriptSpeakers } from './transcript.js'

function check(ok) {
  if (!ok) throw Error('Invalid transcription archive')
}

// Only copy the recording timeline and approved text. Never serialize a take,
// a provider response, application settings, room data or credentials.
function checkpoint(take) {
  const { notes } = take
  const names = transcriptSpeakers(take)
  const indices = new Map(names.map((name, i) => [name, i]))
  const receipts = []
  const paragraphs = []
  notes.cues.forEach((cue, i) => {
    if (cue.paragraph) paragraphs.push(cue.joiner === undefined ? [i] : [i, cue.joiner])
  })
  for (const [key, { start, end }] of notes.receipts || []) {
    const [track, clip] = key.split('/').map(Number)
    receipts.push([track, clip, start, end])
  }
  return {
    version: 1, names, excluded: [...(notes.excluded || [])],
    track: notes.track, clips: notes.clips, checkpoint: notes.checkpoint, receipts,
    complete: notes.complete,
    ...(paragraphs.length && { paragraphs }),
    cues: notes.cues.map(({ speaker, start, end, text }) => [indices.get(speaker), start, end, text]),
    summary: notes.summary,
  }
}

// Use the same checks when writing and opening. A ZIP should never claim to
// be resumable if it lacks a microphone, a timing boundary or a speaker.
function restore(files, data) {
  const { durationMs, microphones } = files
  const { names, excluded, track, clips, checkpoint, receipts, complete, cues, summary } = data
  check(data.version === 1 && typeof complete === 'boolean')
  check(Array.isArray(names) && names.length === microphones.length && new Set(names).size === names.length)
  check(names.every(name => name && name.length <= 256 && name === clean(name)))
  check(Array.isArray(excluded) && excluded.length < names.length &&
    excluded.every(i => Number.isInteger(i) && i >= 0 && i < names.length))
  const notes = newTranscript()
  notes.names = names
  notes.excluded = new Set(excluded)
  const selected = microphones.filter((_, i) => !notes.excluded.has(i))
  const selectedIndex = []
  let ordinal = 0
  microphones.forEach((_, i) => { if (!notes.excluded.has(i)) selectedIndex[i] = ordinal++ })
  check(Number.isInteger(track) && track >= 0 && track <= selected.length && (!complete || track === selected.length))
  check(Number.isInteger(clips) && clips >= 0 && clips <= 1000000)
  check(!clips ? checkpoint === 0 : track < selected.length && Number.isSafeInteger(checkpoint) &&
    checkpoint > selected[track].offsetMs && checkpoint <= durationMs)
  check(Array.isArray(receipts) && receipts.length <= 64)
  check(complete || track || clips || receipts.length)
  notes.receipts = new Map()
  const intervals = new Map()
  for (const row of receipts) {
    check(Array.isArray(row) && row.length === 4)
    const [mic, clip, start, end] = row
    check(Number.isInteger(mic) && mic >= track && mic < selected.length &&
      Number.isInteger(clip) && clip > (mic === track ? clips : 0) && clip <= 1000000)
    check(Number.isSafeInteger(start) && Number.isSafeInteger(end) &&
      start >= selected[mic].offsetMs && end > start && end <= durationMs)
    const key = mic + '/' + clip
    check(!notes.receipts.has(key))
    notes.receipts.set(key, { start, end })
    if (!intervals.has(mic)) intervals.set(mic, [])
    intervals.get(mic).push({ start, end })
  }
  check(Array.isArray(cues) && cues.length <= 100000)
  for (const row of cues) {
    check(Array.isArray(row) && row.length === 4)
    const [index, start, end, text] = row
    check(Number.isInteger(index) && index >= 0 && index < microphones.length && !notes.excluded.has(index))
    check(Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= microphones[index].offsetMs &&
      end > start && end <= durationMs && start >= (notes.cues.at(-1)?.start ?? 0))
    const mic = selectedIndex[index]
    check(mic < track || mic === track && end <= checkpoint ||
      intervals.get(mic)?.some(range => start >= range.start && end <= range.end))
    check(typeof text === 'string' && text.length > 0 && text.length <= 65536 && text === clean(text))
    notes.cues.push({ speaker: names[index], start, end, text })
  }
  check(typeof summary === 'string' && summary.length <= 262144 && (!summary || complete && cues.length))
  if (data.paragraphs !== undefined) {
    check(complete && Array.isArray(data.paragraphs) && data.paragraphs.length < cues.length)
    let previous = -1, length = 0
    for (const marker of data.paragraphs) {
      check(Array.isArray(marker) && (marker.length === 1 || marker.length === 2))
      const [i, joiner] = marker
      check(Number.isInteger(i) && i > previous && i > 0 && i < cues.length)
      const cue = notes.cues[i], left = notes.cues[i - 1]
      check(cue.speaker === left.speaker)
      if (marker.length === 2) {
        check((joiner === '' || joiner === ' ') && cue.start === left.end)
        length = (i === previous + 1 ? length : left.text.length) + joiner.length + cue.text.length
        check(length <= 65536)
        cue.joiner = joiner
      } else length = cue.text.length
      cue.paragraph = true
      previous = i
    }
  }
  // Never take upload preferences from a file. Recheck the timing of
  // partially processed microphones locally before offering a paid resume.
  return Object.assign(notes, {
    track, clips, checkpoint, complete, summary, saved: cues.length, summarySaved: Boolean(summary),
    verify: !complete, parallel: false,
  })
}

export async function openTranscript(files) {
  if (!files.transcription) return
  check(files.transcription.size <= attachmentLimit)
  const text = new TextDecoder('utf-8', { fatal: true }).decode(await files.transcription.arrayBuffer())
  return restore(files, JSON.parse(text))
}

export async function meetingArchive(take, options = {}) {
  options.signal?.throwIfAborted()
  const { files, notes } = take
  check(!notes.busy || notes.packing)
  const state = checkpoint(take)
  restore(files, state)
  const attachments = []
  function add(name, text) {
    const blob = new Blob([text])
    check(blob.size > 0 && blob.size <= attachmentLimit)
    attachments.push({ name, blob })
  }
  add('transcription.json', JSON.stringify(state))
  if (notes.cues.length) {
    if (notes.cues.length > 1000) {
      if (globalThis.scheduler?.yield) await globalThis.scheduler.yield()
      else await new Promise(resolve => setTimeout(resolve, 0))
      options.signal?.throwIfAborted()
    }
    add('transcript.srt', captions(notes.cues, 'srt', files.gaps))
  }
  if (notes.summary) add('summary.txt', summaryText(notes.summary))
  // Rebuild from immutable audio blobs. Names corrected in the transcript
  // replace the old ones in this ZIP only, including track filenames.
  const tracks = [{ offsetMs: 0, ...files.mix }, ...files.microphones.map((mic, i) => ({
    ...mic, label: state.names[i],
  }))]
  return recordingFiles(tracks, files.durationMs, files.gaps).archive(options, attachments)
}
