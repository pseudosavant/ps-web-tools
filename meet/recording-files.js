// Stored ZIP entries keep the compressed audio as Blobs. Only a small window
// of each entry needs to be in JS memory to calculate its ZIP checksum.
const table = Uint32Array.from({ length: 256 }, (_, index) => {
  let n = index
  for (let i = 0; i < 8; i++) n = (n >>> 1) ^ ((n & 1) ? 0xedb88320 : 0)
  return n
})

async function checksum(blob) {
  let n = 0xffffffff
  const size = 1024 * 1024
  for (let offset = 0; offset < blob.size; offset += size) {
    const bytes = new Uint8Array(await blob.slice(offset, offset + size).arrayBuffer())
    for (let i = 0; i < bytes.length; i++) n = table[(n ^ bytes[i]) & 255] ^ (n >>> 8)
  }
  return ~n >>> 0
}

function fields(length) {
  const data = new DataView(new ArrayBuffer(length))
  return {
    bytes: data.buffer,
    u16: (at, n) => data.setUint16(at, n, true),
    u32: (at, n) => data.setUint32(at, n, true),
  }
}

export async function storedZip(entries) {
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
    const crc = await checksum(blob)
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

export function recordingFiles(tracks, durationMs, gaps) {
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
    mix: entries[0], durationMs, count: files.length - 1,
    microphones: tracks.slice(1).filter(row => row.blob.size).map(({ label, offsetMs, blob }) => ({ label, offsetMs, blob })),
    bytes: entries.reduce((n, entry) => n + entry.blob.size, 0),
    archive: () => storedZip(entries),
  }
}

// Chromium writes streaming WebM without a duration. Add it only to the
// known unindexed layout with millisecond ticks and no existing duration.
// Leave other containers, indexed files and unfamiliar headers untouched.
export async function withDuration(blob, ms) {
  if (!blob.type.startsWith('audio/webm') || !(ms > 0)) return blob
  const header = new Uint8Array(await blob.slice(0, 256).arrayBuffer())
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
