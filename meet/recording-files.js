import { createWorker } from './resources.js'

// CRC-32, slicing by four. Streaming keeps long recordings out of the JS heap
// and avoids building and reading a new Blob at every megabyte.
const table = new Uint32Array(4 * 256)
for (let i = 0; i < 256; i++) {
  let n = i
  for (let bit = 0; bit < 8; bit++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0)
  table[i] = n
}
for (let i = 256; i < table.length; i++) {
  const n = table[i - 256]
  table[i] = (n >>> 8) ^ table[n & 255]
}

export async function checksum(blob, signal, advanced) {
  signal?.throwIfAborted()
  const reader = blob.stream().getReader()
  let n = -1
  try {
    for (;;) {
      const { value, done } = await reader.read()
      signal?.throwIfAborted()
      if (done) break
      const view = new DataView(value.buffer, value.byteOffset, value.byteLength)
      let i = 0
      for (; i + 4 <= value.length; i += 4) {
        const word = n ^ view.getUint32(i, true)
        n = table[768 + (word & 255)] ^ table[512 + ((word >>> 8) & 255)] ^
          table[256 + ((word >>> 16) & 255)] ^ table[word >>> 24]
      }
      for (; i < value.length; i++) n = table[(n ^ value[i]) & 255] ^ (n >>> 8)
      advanced?.(value.length)
    }
    return ~n >>> 0
  } catch (error) {
    await reader.cancel().catch(() => {})
    throw error
  } finally {
    reader.releaseLock()
  }
}

function fields(length) {
  const data = new DataView(new ArrayBuffer(length))
  return {
    bytes: data.buffer,
    u16: (at, n) => data.setUint16(at, n, true),
    u32: (at, n) => data.setUint32(at, n, true),
  }
}

// Start a short-lived worker only for large jobs. Pass immutable Blobs, not
// copies of their bytes. Cancellation terminates any in-progress checksum.
export function archiveWorker(input, bytes, { signal, progress }) {
  if (bytes < 4 * 1024 ** 2 || typeof document === 'undefined' || typeof Worker === 'undefined') return null
  signal?.throwIfAborted()
  let worker
  try { worker = createWorker('recording-worker.js') }
  catch { return null }
  let cancel, timer
  return new Promise((resolve, reject) => {
    // Large archives can take minutes on mobile. Detect a silent worker,
    // not a slow job. Each progress notification buys another full minute.
    function watch() {
      clearTimeout(timer)
      timer = setTimeout(() => reject(Error('Recording worker stopped responding')), 60000)
    }
    watch()
    cancel = () => reject(signal.reason)
    signal?.addEventListener('abort', cancel, { once: true })
    // Older offline installs might lack the worker. Only fall back on a
    // worker load failure, never retry a rejected or canceled archive.
    worker.onerror = event => {
      event.preventDefault()
      resolve(null)
    }
    worker.onmessageerror = () => reject(new Error('Could not read recording'))
    worker.onmessage = ({ data }) => {
      if (data.failed) reject(new Error('Could not process recording'))
      else if (data.result) resolve(data.result)
      else { watch(); progress?.(data.progress) }
    }
    worker.postMessage(input)
  }).finally(() => {
    signal?.removeEventListener('abort', cancel)
    clearTimeout(timer)
    worker.terminate()
  })
}

export async function storedZip(entries, { signal, progress } = {}) {
  let checked = 0
  const total = entries.reduce((sum, entry) => sum + entry.blob.size, 0)
  const pending = archiveWorker(entries, total, { signal, progress })
  if (pending) {
    const result = await pending
    if (result) return result
  }
  const advanced = size => {
    checked += size
    if (total) progress?.(checked / total)
  }
  const parts = [], directory = []
  let offset = 0, directorySize = 0
  if (entries.length >= 65535) throw RangeError('Too many tracks')
  for (const { name, blob } of entries) {
    const filename = new TextEncoder().encode(name)
    directorySize += 46 + filename.length
    if (!filename.length || filename.length > 255 || /[\\/]/.test(name) ||
        offset + 30 + filename.length + blob.size + directorySize + 22 >= 0xffffffff) {
      throw RangeError('Invalid ZIP entry')
    }
    const crc = await checksum(blob, signal, advanced)
    const local = fields(30)
    local.u32(0, 0x04034b50)
    local.u16(4, 20)
    local.u16(6, 0x0800) // UTF-8, method 0 (store)
    local.u16(12, 33) // ZIP epoch, no local timezone metadata
    local.u32(14, crc)
    local.u32(18, blob.size)
    local.u32(22, blob.size)
    local.u16(26, filename.length)
    parts.push(local.bytes, filename, blob)
    const central = fields(46)
    central.u32(0, 0x02014b50)
    central.u16(4, 20)
    new Uint8Array(central.bytes).set(new Uint8Array(local.bytes, 4), 6)
    central.u32(42, offset)
    directory.push(central.bytes, filename)
    offset += 30 + filename.length + blob.size
  }
  const end = fields(22)
  end.u32(0, 0x06054b50)
  end.u16(8, entries.length)
  end.u16(10, entries.length)
  end.u32(12, directorySize)
  end.u32(16, offset)
  return new Blob([...parts, ...directory, end.bytes], { type: 'application/zip' })
}

export function recordingFiles(tracks, durationMs, gaps = []) {
  const entries = []
  const files = []
  for (const { label, blob, offsetMs } of tracks) {
    if (!blob.size) continue
    const ext = blob.type.includes('mp4') ? 'm4a' : blob.type.includes('ogg') ? 'ogg' : 'webm'
    const safe = Array.from(String(label ?? '').normalize('NFC').replace(/[^\p{L}\p{M}\p{N} _-]+/gu, '').trim()).slice(0, 40).join('')
    const name = files.length ? String(files.length).padStart(2, '0') + '-' + (safe || 'mic') + '.' + ext : 'mix.' + ext
    entries.push({ name, blob })
    files.push({ name, offsetMs })
  }
  if (!tracks[0]?.blob.size) return null
  const manifest = JSON.stringify({ durationMs, files, gaps }, null, 2)
  entries.push({ name: 'timing.json', blob: new Blob([manifest], { type: 'application/json' }) })
  return {
    mix: { ...entries[0], offsetMs: files[0].offsetMs }, durationMs, gaps, count: files.length - 1,
    microphones: tracks.slice(1).filter(row => row.blob.size).map(({ label, offsetMs, blob }) => ({ label, offsetMs, blob })),
    bytes: entries.reduce((n, entry) => n + entry.blob.size, 0),
    archive: (options, attachments = []) => storedZip([...entries, ...attachments], options),
  }
}

// Blob reads and database enumeration can stall without sending any event.
// Time a single operation, never the duration of the recording or restore.
export async function timedRead(operation) {
  let timer
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Error('Recording storage timeout')), 30000)
  })
  try { return await Promise.race([operation, timeout]) }
  finally { clearTimeout(timer) }
}

// Chromium writes streaming WebM without a duration. Add it only to the
// known unindexed layout with millisecond ticks and no existing duration.
// Leave other containers, indexed files and unfamiliar headers untouched.
export async function withDuration(blob, ms) {
  if (!blob.type.startsWith('audio/webm') || !(ms > 0)) return blob
  const header = new Uint8Array(await timedRead(blob.slice(0, 256).arrayBuffer()))
  const segment = 5 + (header[4] & 127)
  const info = segment + 12
  if (header.length < info + 34 || header[4] < 128) return blob
  const view = new DataView(header.buffer)
  if (view.getUint32(0) !== 0x1a45dfa3 || view.getUint32(segment) !== 0x18538067 ||
      view.getUint32(segment + 4) !== 0x01ffffff || view.getUint32(segment + 8) !== 0xffffffff ||
      view.getUint32(info) !== 0x1549a966 || header[info + 4] !== 0x99 ||
      view.getUint32(info + 5) !== 0x2ad7b183 || view.getUint32(info + 8) !== 0x830f4240 ||
      view.getUint16(info + 12) !== 0x4d80 || header[info + 14] !== 0x86 ||
      view.getUint16(info + 21) !== 0x5741 || header[info + 23] !== 0x86 ||
      view.getUint32(info + 30) !== 0x1654ae6b) return blob
  const duration = new DataView(new ArrayBuffer(11))
  duration.setUint16(0, 0x4489)
  duration.setUint8(2, 0x88)
  duration.setFloat64(3, ms)
  header[info + 4] += 11
  return new Blob([header.subarray(0, info + 30), duration.buffer, blob.slice(info + 30)], { type: blob.type })
}
