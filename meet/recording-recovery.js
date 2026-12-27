import { recordingFiles, timedRead, withDuration } from './recording-files.js'

const name = 'ps-web-tools-meet-audio'
const lifetime = 24 * 60 * 60 * 1000
const stores = ['takes', 'chunks']
const pageBytes = 4 * 1024 ** 2
const maxItems = 512

export function supportsRecovery() {
  try { return Boolean(globalThis.indexedDB && navigator.locks?.request && crypto.randomUUID) }
  catch { return false }
}

// The browser releases the lock even if the recording tab crashes. Never rely
// on a heartbeat to distinguish a background or suspended tab from a crash.
function locked(id, action, run) {
  const key = name + ':' + id
  const mode = action === 'write' ? 'exclusive' : 'shared'
  return navigator.locks.request(key, { mode, ifAvailable: true }, lock => {
    if (!lock) {
      if (action === 'list' || action === 'clear') return
      throw Error('Recording in use')
    }
    if (action === 'write') return run()
    // Restoring a large take spans many transactions. Clearing waits briefly
    // for that read to finish, but always skips an active recording.
    const options = action === 'list' ? { ifAvailable: true } : { signal: AbortSignal.timeout(2500) }
    return navigator.locks.request(key + ':access', options, access => access ? run() : undefined)
  })
}

function openDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(name, 1)
    let failed = false
    function fail() {
      failed = true
      clearTimeout(timer)
      reject(Error('Could not open recording storage'))
    }
    const timer = setTimeout(fail, 5000)
    request.onerror = request.onblocked = fail
    request.onupgradeneeded = () => {
      request.result.createObjectStore('takes', { keyPath: 'id' })
      request.result.createObjectStore('chunks')
    }
    request.onsuccess = () => {
      clearTimeout(timer)
      if (failed) return request.result.close()
      request.result.onversionchange = () => request.result.close()
      resolve(request.result)
    }
  })
}

async function withDatabase(run) {
  let db = await openDatabase()
  async function reopen() {
    db.close()
    db = await openDatabase()
    return db
  }
  try { return await run(db, reopen) }
  finally { db.close() }
}

function transact(db, mode, run) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction(stores, mode)
    let request
    const timer = setTimeout(() => {
      try { tx.abort() } catch {}
      reject(Error('Recording storage timeout'))
    }, 5000)
    tx.oncomplete = () => { clearTimeout(timer); resolve(request?.result) }
    tx.onabort = () => { clearTimeout(timer); reject(tx.error || Error('Recording storage failed')) }
    try { request = run(tx.objectStore('takes'), tx.objectStore('chunks')) }
    catch (error) { tx.abort(); reject(error) }
  })
}

const range = (id, first = 0, last = Number.MAX_SAFE_INTEGER) => IDBKeyRange.bound([id, first], [id, last])

async function remove(db, id) {
  // One large delete can block every writer for seconds in disk-backed
  // storage. Read only keys, without relying on the saved chunk count.
  // The per-recording lock still covers the entire deletion.
  let first = true
  for (;;) {
    const keys = await transact(db, 'readonly', (_, chunks) => chunks.getAllKeys(range(id), maxItems + 1))
    const last = keys.length <= maxItems
    await transact(db, 'readwrite', (takes, chunks) => {
      if (last) takes.delete(id)
      // If the browser closes, even older versions recognize this entry
      // as expired and continue cleanup. Never restore a partial deletion.
      else if (first) takes.put({ id, updated: 0, tracks: [] })
      chunks.delete(last ? range(id) : IDBKeyRange.bound([id, 0], keys[maxItems - 1]))
    })
    if (last) return
    first = false
  }
}

async function readTake(db, id) {
  const take = await transact(db, 'readonly', takes => takes.get(id))
  if (!take) return
  if (take.updated + lifetime <= Date.now() || !take.tracks[0]) {
    await remove(db, id)
    return
  }
  return take
}

async function visit(db, clear = false) {
  const ids = await transact(db, 'readonly', takes => takes.getAllKeys())
  const results = []
  await Promise.all(ids.map(id => locked(id, clear ? 'clear' : 'list', async () => {
    if (clear) return remove(db, id)
    const take = await readTake(db, id)
    if (!take) return
    const { started, durationMs, tracks, bytes, interrupted } = take
    results.push({ id, date: new Date(started), expiresAt: take.updated + lifetime,
      durationMs, count: tracks.filter(Boolean).length - 1, bytes, interrupted })
  })))
  return results.sort((a, b) => b.date - a.date)
}

async function visitExisting(clear) {
  if (!supportsRecovery()) return []
  // Don't create a database on browsers that can check for an existing one.
  if (indexedDB.databases && !(await timedRead(indexedDB.databases())).some(db => db.name === name)) return []
  return withDatabase(db => visit(db, clear))
}

export function listRecoveries() { return visitExisting(false) }
export async function clearRecoveries() { await visitExisting(true) }
export async function deleteRecovery(id) { await locked(id, 'delete', () => withDatabase(db => remove(db, id))) }

// Keep the writer independent of MediaRecorder. A failed write leaves the
// previous atomic checkpoint available and never interrupts live capture.
export function startRecovery(onError, gaps = []) {
  let failed = false, pending = [], wake, final, savedId = null
  function fail() {
    failed = true
    pending = []
    try { onError?.() } catch {}
    // Discarding the live take must also discard any partial snapshot.
    return savedId
  }
  if (!supportsRecovery()) return fail()
  let task
  try {
    const id = crypto.randomUUID()
    const take = { id, started: Date.now(), tracks: [], bytes: 0, chunks: 0, durationMs: 0, interrupted: true, gaps }
    task = locked(id, 'write', () => withDatabase(async (db, reopen) => {
      await visit(db)
      for (;;) {
        if (!pending.length && !final) await new Promise(resolve => { wake = resolve })
        // A suspended tab can deliver many chunks together. Commit small,
        // independent batches and mark the take complete only on the last.
        let count = 0, bytes = 0
        while (count < pending.length && count < maxItems) {
          bytes += pending[count].blob.size
          if (count && bytes > pageBytes) break
          count++
        }
        const batch = pending.splice(0, count)
        const ending = !pending.length && final
        // Small binary values avoid one filesystem-backed Blob per track
        // every three seconds. Convert before opening the transaction.
        const buffers = await timedRead(Promise.all(batch.map(item => item.blob.arrayBuffer())))
        for (const { index, label, offsetMs, type, endMs, blob } of batch) {
          if (!take.tracks[index]) {
            const safe = String(label ?? '').normalize('NFC').replace(/[^\p{L}\p{M}\p{N} _-]+/gu, '').trim()
            const name = index ? Array.from(safe).slice(0, 40).join('') || 'mic' : ''
            take.tracks[index] = { label: name, offsetMs, type }
          }
          take.tracks[index].endMs = endMs
          take.durationMs = Math.max(take.durationMs, endMs)
          take.bytes += blob.size
        }
        if (ending) {
          if (!take.tracks[0]) { await remove(db, id); return null }
          take.durationMs = ending.durationMs
          take.interrupted = ending.interrupted
        }
        take.updated = Date.now()
        const first = take.chunks
        take.chunks += batch.length
        const save = () => transact(db, 'readwrite', (takes, chunks) => {
          batch.forEach(({ index }, i) => chunks.add({ index, data: buffers[i] }, [id, first + i]))
          takes.put(take)
        })
        try { await save() }
        catch (error) {
          // A browser can close an idle connection during page suspension.
          // Reopen once under the writer lock. Never recreate a cleared take.
          if (error.name !== 'InvalidStateError') throw error
          db = await reopen()
          if (first) {
            const saved = await transact(db, 'readonly', takes => takes.get(id))
            if (saved?.chunks !== first) {
              if (!saved) savedId = null
              throw Error('Recording storage changed')
            }
          }
          await save()
        }
        if (take.tracks[0]) savedId = id
        if (ending) return savedId
      }
    })).catch(fail)
  } catch { return fail() }
  return {
    append(index, label, offsetMs, type, endMs, blob) {
      if (final || failed) return
      pending.push({ index, label, offsetMs, type, endMs, blob })
      wake?.()
    },
    finish(durationMs, interrupted) {
      final = { durationMs, interrupted }
      wake?.()
      return task
    }
  }
}

export async function recoverRecording(id, { signal, progress } = {}) {
  signal?.throwIfAborted()
  return locked(id, 'read', () => withDatabase(async db => {
    const take = await readTake(db, id)
    if (!take) throw Error('Recovery unavailable')
    // Bound JS memory when restoring long meetings. Preserve arrival order
    // within each track even if several microphones started at different times.
    const parts = take.tracks.map(() => [])
    if (!Number.isSafeInteger(take.chunks) || take.chunks < 1 ||
        !Number.isSafeInteger(take.bytes) || take.bytes < 1) throw Error('Invalid recording')
    // Overlap one read with Blob assembly. Aim for two MiB per page on
    // average. The separate item limit keeps tiny silent tracks responsive.
    const size = Math.max(1, Math.min(192, Math.floor(pageBytes / 2 * take.chunks / take.bytes)))
    function read(first) {
      const last = Math.min(take.chunks, first + size) - 1
      return transact(db, 'readonly', (_, chunks) => chunks.getAll(range(id, first, last)))
    }
    let bytes = 0, next
    for (let first = 0; first < take.chunks; first += size) {
      signal?.throwIfAborted()
      const last = Math.min(take.chunks, first + size) - 1
      const batch = await (next || read(first))
      signal?.throwIfAborted()
      if (batch.length !== last - first + 1) throw Error('Missing audio chunks')
      if (last + 1 < take.chunks) {
        next = read(last + 1)
        // Keep the original rejection for the next iteration. Cancellation
        // or validation can end the loop before it consumes this page.
        next.catch(() => {})
      }
      // One Blob per track per page avoids thousands of tiny Blob handles.
      const buffers = []
      for (const { index, data } of batch) {
        if (!Number.isInteger(index) || !parts[index] || !(data instanceof ArrayBuffer)) throw Error('Invalid audio chunk')
        bytes += data.byteLength
        if (bytes > take.bytes) throw Error('Invalid recording size')
        const buffer = buffers[index] ??= []
        buffer.push(data)
      }
      buffers.forEach((page, index) => parts[index].push(new Blob(page)))
      progress?.((last + 1) / (take.chunks + 1))
    }
    signal?.throwIfAborted()
    if (bytes !== take.bytes || parts.some(row => !row.length)) throw Error('Missing audio chunks')
    const { durationMs, interrupted } = take
    const rows = await Promise.all(take.tracks.map(async (track, i) => {
      const { label, offsetMs, type, endMs } = track
      const raw = new Blob(parts[i], { type })
      // An interrupted microphone may trail the last mix checkpoint. A
      // final dataavailable event can also arrive after the stop time.
      const end = interrupted ? Math.min(endMs, durationMs) : durationMs
      const blob = await withDuration(raw, end - offsetMs).catch(() => raw)
      return { label, offsetMs, blob }
    }))
    // Closing a gap can race a pending write of an earlier checkpoint.
    const files = recordingFiles(rows.filter(Boolean), durationMs, take.gaps?.filter(gap => gap.atMs <= durationMs))
    if (!files) throw Error('Missing recording')
    signal?.throwIfAborted()
    progress?.(1)
    signal?.throwIfAborted()
    return { files, date: new Date(take.started), recoveryId: id, interrupted }
  }))
}
