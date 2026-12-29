import { archiveWorker, checksum } from './recording-files.js'

// Only the flat, uncompressed layout emitted by storedZip is accepted. No
// filesystem extraction, path handling, decompression, URLs or external media.
const metadataLimit = 2 * 1024 ** 2
export const attachmentLimit = 8 * 1024 ** 2
const attachments = ['transcription.json', 'transcript.srt', 'summary.txt']
const legacyAttachments = ['transcription.json', 'transcript.txt', 'transcript.srt', 'transcript.vtt', 'summary.txt', 'summary.md']
const audioTypes = { webm: 'audio/webm', m4a: 'audio/mp4', ogg: 'audio/ogg' }

function check(condition) {
  if (!condition) throw new TypeError('Invalid Room to Meet recording')
}

async function viewOf(file, start, length) {
  check(start >= 0 && length >= 0 && start + length <= file.size)
  return new DataView(await file.slice(start, start + length).arrayBuffer())
}

function headerMatches(view, extension) {
  if (extension === 'webm') return view.getUint32(0) === 0x1a45dfa3
  if (extension === 'ogg') return view.getUint32(0) === 0x4f676753
  return extension === 'm4a' && view.getUint32(4) === 0x66747970
}

async function readDirectory(file, signal) {
  check(file.size > 22 && file.size < 0xffffffff)
  const end = await viewOf(file, file.size - 22, 22)
  const count = end.getUint16(10, true)
  const length = end.getUint32(12, true)
  const start = end.getUint32(16, true)
  check(end.getUint32(0, true) === 0x06054b50 && end.getUint32(4, true) === 0 &&
    end.getUint16(8, true) === count && count >= 3 && end.getUint16(20, true) === 0 &&
    length >= 46 * count && length <= metadataLimit && start + length === file.size - 22)

  const directory = await viewOf(file, start, length)
  const decode = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const entries = []
  let pos = 0, offset = 0, extension, manifestIndex, expected
  for (let i = 0; i < count; i++) {
    signal?.throwIfAborted()
    check(pos + 46 <= length && directory.getUint32(pos, true) === 0x02014b50)
    const size = directory.getUint32(pos + 20, true)
    const nameLength = directory.getUint16(pos + 28, true)
    const crc = directory.getUint32(pos + 16, true)
    check(directory.getUint32(pos + 8, true) === 0x0800 && size > 0 &&
      directory.getUint32(pos + 24, true) === size && nameLength > 0 && nameLength <= 255 &&
      pos + 46 + nameLength <= length && directory.getUint32(pos + 30, true) === 0 &&
      directory.getUint16(pos + 34, true) === 0 && directory.getUint32(pos + 42, true) === offset)
    const name = decode.decode(new Uint8Array(directory.buffer, pos + 46, nameLength))
    const dataStart = offset + 30 + nameLength
    check(dataStart + size <= start)
    const local = await viewOf(file, offset, 30 + nameLength)
    check(local.getUint32(0, true) === 0x04034b50 && local.getUint16(28, true) === 0)
    for (let j = 4; j < 28; j++) check(local.getUint8(j) === directory.getUint8(pos + j + 2))
    for (let j = 0; j < nameLength; j++) check(local.getUint8(30 + j) === directory.getUint8(pos + 46 + j))

    let label = '', type = 'application/json'
    if (manifestIndex !== undefined) {
      // Optional meeting exports have a fixed, bounded set of extra files.
      // Never open a path or interpret their Markdown or captions as HTML.
      check(name === expected[i - manifestIndex - 1] && size <= attachmentLimit)
    } else if (name === 'timing.json') {
      const extras = count - i - 1
      check(i >= 2 && size <= metadataLimit && [0, 1, 2, 3, 4, 6].includes(extras))
      expected = extras > 3 ? legacyAttachments : attachments
      manifestIndex = i
    } else {
      check(size >= 8)
      if (i === 0) {
        extension = /^mix\.(webm|m4a|ogg)$/.exec(name)?.[1]
        check(extension)
      } else {
        const match = /^(\d+)-([\p{L}\p{M}\p{N} _-]{1,40})\.(webm|m4a|ogg)$/u.exec(name)
        check(match && match[1] === String(i).padStart(2, '0') && match[3] === extension)
        label = match[2].trim()
        check(label)
      }
      type = audioTypes[extension]
      check(headerMatches(await viewOf(file, dataStart, 8), extension))
    }
    entries.push({ name, label, crc, blob: file.slice(dataStart, dataStart + size, type) })
    offset = dataStart + size
    pos += 46 + nameLength
  }
  check(pos === length && offset === start && manifestIndex !== undefined)
  return { entries: entries.slice(0, manifestIndex), manifest: entries[manifestIndex], extra: entries.slice(manifestIndex + 1) }
}

export async function openRecording(file, { signal, progress } = {}) {
  signal?.throwIfAborted()
  const pending = archiveWorker(file, file.size, { signal, progress })
  if (pending) {
    const result = await pending
    if (result) return result
  }
  const { entries, manifest, extra } = await readDirectory(file, signal)
  check(await checksum(manifest.blob, signal) === manifest.crc)
  for (const entry of extra) check(await checksum(entry.blob, signal) === entry.crc)
  const { durationMs, files, gaps = [] } = JSON.parse(await manifest.blob.text())
  check(Number.isSafeInteger(durationMs) && durationMs > 0 && Array.isArray(files) && files.length === entries.length)
  // A gap is a position in the encoded audio plus skipped wall time. Old
  // archives could have empty gaps or no field at all.
  check(Array.isArray(gaps))
  const interruptions = gaps.map(({ atMs, durationMs: missing, startMs, endMs }) => {
    // 0.11 recorded a silent interval while waiting for a participant.
    if (Number.isSafeInteger(startMs) && startMs >= 0 && Number.isSafeInteger(endMs) &&
        endMs >= startMs && endMs <= durationMs) return { startMs, endMs }
    check(Number.isSafeInteger(atMs) && atMs >= 0 && atMs <= durationMs &&
      Number.isSafeInteger(missing) && missing >= 0)
    return { atMs, durationMs: missing }
  })
  const total = entries.reduce((sum, entry) => sum + entry.blob.size, 0)
  let verified = 0
  for (const [index, entry] of entries.entries()) {
    const info = files[index]
    check(info?.name === entry.name && Number.isSafeInteger(info.offsetMs) &&
      info.offsetMs >= 0 && info.offsetMs <= durationMs && info.offsetMs >= files[0].offsetMs)
    entry.offsetMs = info.offsetMs
    const crc = await checksum(entry.blob, signal, bytes => {
      verified += bytes
      progress?.(verified / total)
    })
    check(crc === entry.crc)
  }
  const [mix, ...microphones] = entries
  const result = { mix, microphones, count: microphones.length, durationMs, gaps: interruptions, bytes: total + manifest.blob.size }
  if (extra.length) result.transcription = extra[0].blob
  return result
}

// A renamed archive may no longer include a recording time. In that case
// show its local modification date rather than making up a start time.
export function recordingDate(file) {
  const match = /^room-to-meet-(\d{4}-\d\d-\d\dT\d\d)-(\d\d)-(\d\d)-(?:tracks|meeting)/.exec(file.name)
  const date = match && new Date(match[1] + ':' + match[2] + ':' + match[3] + 'Z')
  return date && Number.isFinite(date.getTime()) ? date : new Date(file.lastModified || Date.now())
}
