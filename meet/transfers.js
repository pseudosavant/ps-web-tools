const chunkSize = 256 * 1024
const maxChunkWindow = 4
const memoryFileLimit = 50 * 1024 ** 2
const memoryBudget = 2 * memoryFileLimit
const maxRows = 64
const maxPendingOffers = 4
const progressInterval = 80
const rateInterval = 500
const stallDelay = 8_000
const retryLifetime = 5 * 60_000
const chunkTimeout = 90_000
const offerRetries = [0, 600, 1_200, 2_000]
const offerTimeout = 2_500
const legacyOfferWait = 60_000
const idPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
const activeStatuses = new Set(['queued', 'offered', 'transferring', 'paused', 'finalizing'])
const remoteErrors = {
  'too-large': 'This browser can only receive files up to 50 MiB.',
  busy: 'The recipient has too many file offers.',
  failed: 'The other participant could not finish this transfer.',
}
const skippedChunk = Symbol('skipped chunk')
const encoder = new TextEncoder()

function safeFileName(value) {
  let name = value.normalize('NFC')
    .replace(/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}\p{Bidi_Control}\u200b\u2060\ufeff<>:"/\\|?*]/gu, '_')
    .replace(/^[.\s]+|[.\s]+$/gu, '')
  if (!name) return 'download'
  if (/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i.test(name)) name = '_' + name
  if (name.length <= 180 && encoder.encode(name).length <= 240) return name

  // Keep the real suffix visible when shortening long or multibyte names.
  const tail = '_' + [...name].slice(-24).join('')
  let remaining = 240 - encoder.encode(tail).length
  let prefix = ''
  for (const character of name) {
    remaining -= encoder.encode(character).length
    if (remaining < 0 || prefix.length + character.length + tail.length > 180) break
    prefix += character
  }
  return prefix + tail
}

function wait(signal, milliseconds) {
  return new Promise(resolve => {
    const done = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, milliseconds)
    signal.addEventListener('abort', done, {once: true})
    if (signal.aborted) done()
  })
}

function readChunk(source, offset, end) {
  // Recipients of the same offer can reuse the latest read without caching the file.
  if (source.offset !== offset) {
    source.chunk = source.file.slice(offset, end).arrayBuffer().then(buffer => new Uint8Array(buffer))
    source.offset = offset
  }
  return source.chunk
}

function chunkWindow(value) {
  return Number.isSafeInteger(value) && value > 1 ? Math.min(value, maxChunkWindow) : 1
}

export function createTransfers({
  room,
  isAllowed,
  getSessionId,
  audioHealth = () => false,
  onChange = () => {},
}) {
  const offers = room.makeAction('meeting-file-offer-v1', {kind: 'request'})
  const control = room.makeAction('meeting-file-control-v1')
  // Each chunk is acknowledged after storage. Updated peers can negotiate a small window.
  const data = room.makeAction('meeting-file-chunk-v1', {kind: 'request'})
  const entries = new Map()
  const retiredOffers = new Map()
  const outgoing = new Map()
  const connections = new WeakMap()
  let disposed = false
  let reservedMemory = 0
  let progressTimer
  let lastChange = 0

  const getState = () => Array.from(entries.values(), entry => ({...entry.row}))
  const changed = () => {
    clearTimeout(progressTimer)
    progressTimer = undefined
    lastChange = Date.now()
    onChange(getState())
  }
  const key = (direction, peerId, wireId, sessionId) => JSON.stringify([direction, peerId, wireId, sessionId])
  const active = entry => activeStatuses.has(entry.row.status)
  const saving = entry => entry.row.direction === 'receive' && entry.row.status === 'finalizing'
  function connectionFor(peerId, sessionId) {
    if (disposed || typeof sessionId !== 'string' || !sessionId || sessionId !== getSessionId() ||
        typeof peerId !== 'string' || isAllowed(peerId) !== true) return null
    const peers = room.getPeers()
    const peer = Object.hasOwn(peers, peerId) && peers[peerId]
    if (peer?.direct !== true || !peer.connection || typeof peer.connection !== 'object' ||
        typeof peer.userId !== 'string' || !peer.userId) return null
    // A replacement transport requires a new offer. Completed rows must not keep a connection alive.
    let identity = connections.get(peer.connection)
    if (!identity || identity.userId !== peer.userId) {
      identity = {userId: peer.userId}
      connections.set(peer.connection, identity)
    }
    return identity
  }

  const connected = entry => connectionFor(entry.row.peerId, entry.sessionId) === entry.connection
  const stillCurrent = entry => active(entry) && connected(entry)

  function makeEntry(direction, peerId, wireId, sessionId, name, size, connection) {
    return {
      row: {
        id: key(direction, peerId, wireId, sessionId), direction, peerId, name, size,
        bytes: 0, bytesPerSecond: 0, stalled: false, canRetry: false, canceledByPeer: false,
        status: 'offered', error: '', downloadUrl: '', saved: false, preparing: false,
      },
      wireId,
      sessionId,
      connection,
      window: 1,
      controller: new AbortController(),
    }
  }

  function forgetRetry(entry) {
    clearTimeout(entry.retryTimer)
    entry.retryFile = null
    entry.row.canRetry = false
  }

  function clearProgressWatch(entry) {
    clearTimeout(entry.watchdog)
    clearTimeout(entry.stallTimer)
  }

  function release(entry) {
    clearProgressWatch(entry)
    forgetRetry(entry)
    entry.controller.abort()
    entry.announcement?.abort()
    for (const pending of entry.pending?.values() ?? []) {
      pending.reject(new Error('This file is no longer being received.'))
    }
    entry.pending?.clear()
    if (entry.writer) void entry.writer.abort().catch(() => {})
    entry.writer = null
    entry.source = null
    entry.parts = null
    if (entry.row.downloadUrl) URL.revokeObjectURL(entry.row.downloadUrl)
    entry.row.downloadUrl = ''
    reservedMemory -= entry.memory || 0
    entry.memory = 0
  }

  function forget(entry) {
    if (entry.row.direction === 'receive') {
      retiredOffers.set(entry.row.id, offerReply(entry))
      if (retiredOffers.size > 128) retiredOffers.delete(retiredOffers.keys().next().value)
    }
    release(entry)
    entries.delete(entry.row.id)
  }

  function remember(entry) {
    if (entries.size >= maxRows) {
      const old = Array.from(entries.values()).find(item => !active(item) && !item.row.downloadUrl)
      if (!old) return false
      forget(old)
    }
    entries.set(entry.row.id, entry)
    return true
  }

  function markFinished(entry, status, error = '') {
    if (!active(entry)) return false
    if (entry.row.direction === 'send' && entry.row.status === 'offered') scheduleOffers()
    clearProgressWatch(entry)
    Object.assign(entry.row, {status, error, preparing: false, stalled: false, bytesPerSecond: 0})
    if (status === 'completed') {
      entry.source = null
      entry.parts = null
    } else {
      release(entry)
    }
    return true
  }

  function finish(entry, status, error) {
    if (markFinished(entry, status, error)) changed()
  }

  function resetRate(entry) {
    entry.row.bytesPerSecond = 0
    entry.row.stalled = false
    entry.sampleTime = Date.now()
    entry.sampleBytes = entry.row.bytes
  }

  function progress(entry, bytes) {
    const now = Date.now()
    const elapsed = now - entry.sampleTime
    if (elapsed < 0 || entry.row.stalled) {
      resetRate(entry)
      entry.sampleBytes = bytes
    } else if (elapsed >= rateInterval) {
      const speed = 1000 * (bytes - entry.sampleBytes) / elapsed
      const previous = entry.row.bytesPerSecond
      entry.row.bytesPerSecond = Math.round(previous ? .6 * previous + .4 * speed : speed)
      entry.sampleBytes = bytes
      entry.sampleTime = now
    }
    entry.row.bytes = bytes
    expectProgress(entry)
    // Each callback renders the whole transfer list, so batch progress across files.
    const remaining = progressInterval - Math.max(0, now - lastChange)
    if (bytes === entry.row.size || remaining <= 0) changed()
    else if (progressTimer === undefined) progressTimer = setTimeout(changed, remaining)
  }

  async function sendControl(entry, type, fields = {}, signal) {
    if (!connected(entry)) throw new Error('Participant disconnected.')
    await control.send({
      type, id: entry.wireId, sessionId: entry.sessionId, from: entry.row.direction, ...fields,
    }, {target: entry.row.peerId, signal})
  }

  function fail(entry, error, notifyPeer = true) {
    if (!active(entry)) return
    // Retain only the local File, never a chunk, partial download or writer.
    // Once finalizing, the recipient may already have saved their copy.
    const file = entry.row.status !== 'finalizing' && connected(entry) && entry.source?.file
    markFinished(entry, 'failed', error)
    if (file) {
      entry.retryFile = file
      entry.row.canRetry = true
      entry.retryUntil = Date.now() + retryLifetime
      entry.retryTimer = setTimeout(() => {
        forgetRetry(entry)
        changed()
      }, retryLifetime)
    }
    changed()
    if (notifyPeer) void sendControl(entry, 'failed').catch(() => {})
  }

  function retry(id) {
    const old = entries.get(id)
    if (!old?.retryFile || old.row.status !== 'failed') return false
    if (Date.now() >= old.retryUntil || !connected(old)) {
      forgetRetry(old)
      old.row.error = 'Choose the recipient and offer the file again.'
      changed()
      return false
    }
    // No automatic retry or resume. Bind a fresh offer to the exact
    // authenticated peer, transport and session. Acceptance is required again.
    const {peerId, name, size} = old.row
    const next = makeEntry('send', peerId, crypto.randomUUID(), old.sessionId, name, size, old.connection)
    next.row.status = 'queued'
    next.source = {file: old.retryFile, offset: -1, chunk: null}
    forget(old)
    remember(next)
    promoteOffers()
    changed()
    return true
  }

  function expectProgress(entry) {
    clearProgressWatch(entry)
    if (entry.row.status !== 'transferring') return
    // The sender has its own request timeout. Recover receive buffers and disk writers
    // independently if the sender vanishes mid-file without closing the connection.
    if (entry.row.direction === 'receive') {
      entry.watchdog = setTimeout(() => fail(entry, 'The transfer timed out. Ask the sender to offer the file again.'), chunkTimeout)
    }
    entry.stallTimer = setTimeout(() => {
      entry.row.stalled = true
      entry.row.bytesPerSecond = 0
      changed()
    }, stallDelay)
  }

  function setPaused(entry, paused) {
    const status = paused ? 'paused' : 'transferring'
    if (entry.row.status === status) return
    entry.row.status = status
    resetRate(entry)
    expectProgress(entry)
    changed()
  }

  async function requestChunk(entry, offset, end, message) {
    const complete = offset === entry.row.size
    const receipt = await data.request(message, {
      target: entry.row.peerId,
      metadata: {id: entry.wireId, sessionId: entry.sessionId, offset},
      timeoutMs: chunkTimeout,
      signal: entry.controller.signal,
    })
    if (receipt?.offset !== end || receipt.complete !== complete) {
      throw new Error('The recipient did not confirm the file.')
    }
  }

  function queueChunks(entry, offset) {
    const peerId = entry.row.peerId
    const complete = offset === entry.row.size
    const maySend = () => stillCurrent(entry) && (complete || !audioHealth(peerId))
    const pending = outgoing.get(peerId) ?? Promise.resolve()
    async function sendWindow(reject) {
      // Refill as each contiguous chunk is acknowledged. Drain and yield
      // when another file queues for this peer. No competing transfer can
      // bypass the receiver's outstanding byte limit.
      const pendingChunks = []
      let next = offset
      let acknowledged = offset
      while (stillCurrent(entry)) {
        const limit = Date.now() < entry.easeInUntil ? 1 : entry.window
        while (pendingChunks.length < limit && next < entry.row.size &&
            (next - offset < limit * chunkSize || outgoing.get(peerId) === tail) && maySend()) {
          const end = Math.min(next + chunkSize, entry.row.size)
          const message = await readChunk(entry.source, next, end)
          if (!maySend()) break
          const inFlight = requestChunk(entry, next, end, message)
          // An RPC can fail while another read or acknowledgement is pending.
          void inFlight.catch(reject)
          pendingChunks.push({inFlight, end})
          next = end
        }
        if (!pendingChunks.length) break
        const {inFlight, end} = pendingChunks.shift()
        await inFlight
        if (!stillCurrent(entry)) break
        acknowledged = end
        progress(entry, acknowledged)
      }
      return acknowledged === offset ? skippedChunk : acknowledged
    }
    const request = pending.then(async () => {
      if (!maySend()) return skippedChunk
      if (complete) {
        clearProgressWatch(entry)
        entry.row.status = 'finalizing'
        changed()
        await requestChunk(entry, offset, offset, new Uint8Array())
        return offset
      }
      // A canceled file read may never return. Release this peer's queue
      // as soon as the turn is canceled or any request in the window fails.
      const {signal} = entry.controller
      const {promise, reject} = Promise.withResolvers()
      const cancel = () => reject(signal.reason)
      signal.addEventListener('abort', cancel, {once: true})
      try {
        return await Promise.race([sendWindow(reject), promise])
      } finally {
        signal.removeEventListener('abort', cancel)
      }
    })
    const tail = request.catch(() => {})
    outgoing.set(peerId, tail)
    return request.finally(() => {
      if (outgoing.get(peerId) === tail) outgoing.delete(peerId)
    })
  }

  async function sendFile(entry) {
    try {
      const signal = entry.controller.signal
      while (stillCurrent(entry)) {
        const offset = entry.row.bytes
        const complete = offset === entry.row.size
        if (!complete && audioHealth(entry.row.peerId)) {
          if (entry.row.status !== 'paused') {
            setPaused(entry, true)
            void sendControl(entry, 'pause', {}, signal).catch(() => {})
          }
          await wait(signal, 400)
          continue
        }
        if (entry.row.status === 'paused') {
          // Avoid immediately filling the channel on a transient recovery.
          await wait(signal, 400)
          if (!stillCurrent(entry) || audioHealth(entry.row.peerId)) continue
          entry.easeInUntil = Date.now() + 1500
          setPaused(entry, false)
          void sendControl(entry, 'resume', {}, signal).catch(() => {})
        }
        const next = await queueChunks(entry, offset)
        if (!stillCurrent(entry)) break
        if (next === skippedChunk) continue
        if (complete) {
          finish(entry, 'completed')
          return
        }
      }
      fail(entry, 'The recipient left before the transfer finished.')
    } catch (error) {
      if (entry.row.status === 'finalizing') {
        fail(entry, 'Delivery could not be confirmed. Check with the recipient.')
      } else if (['NotFoundError', 'NotReadableError'].includes(error?.name)) {
        entry.source = null
        fail(entry, 'Could not read this file. Choose it again.')
      } else {
        fail(entry, error?.kind === 'timeout'
          ? 'The recipient stopped responding.'
          : 'The transfer stopped before the recipient confirmed it.')
      }
    }
  }

  function reasonText(reason) {
    return typeof reason === 'string' && Object.hasOwn(remoteErrors, reason) ? remoteErrors[reason] : ''
  }

  function offerReply(entry) {
    const status = entry.row.status
    if (status === 'declined') return {status, reason: entry.declineReason ?? ''}
    if (status === 'canceled' || status === 'failed') return {status}
    return {status: 'received'}
  }

  function incomingOffer(message, {peerId}, legacy = false) {
    const connection = connectionFor(peerId, message?.sessionId)
    if (!connection || typeof message.id !== 'string' || !idPattern.test(message.id) ||
        typeof message.name !== 'string' || message.name.length > 256 ||
        !Number.isSafeInteger(message.size) || message.size < 0) {
      if (legacy) return
      throw new Error('Invalid file offer.')
    }
    const entry = makeEntry('receive', peerId, message.id, message.sessionId, safeFileName(message.name), message.size, connection)
    if (!legacy) entry.window = chunkWindow(message.chunkWindow)
    const reply = receiveOffer(entry)
    if (legacy && reply.status !== 'received') {
      const type = reply.status === 'declined' ? 'decline' : reply.status === 'canceled' ? 'cancel' : 'failed'
      void sendControl(entry, type, reply.reason ? {reason: reply.reason} : {}).catch(() => {})
    }
    return reply
  }

  function receiveOffer(entry) {
    const existing = entries.get(entry.row.id)
    if (existing) {
      if (existing.connection !== entry.connection || existing.row.size !== entry.row.size ||
          existing.row.name !== entry.row.name) return {status: 'failed'}
      return offerReply(existing)
    }
    const retired = retiredOffers.get(entry.row.id)
    if (retired) return retired
    const pending = Array.from(entries.values()).filter(item => item.row.peerId === entry.row.peerId &&
      item.row.direction === 'receive' && item.row.status === 'offered')
    if (pending.length >= maxPendingOffers || !remember(entry)) {
      return {status: 'declined', reason: 'busy'}
    }
    if (entry.row.size > memoryFileLimit && typeof globalThis.showSaveFilePicker !== 'function') {
      entry.declineReason = 'too-large'
      finish(entry, 'declined', remoteErrors['too-large'])
      return offerReply(entry)
    }
    changed()
    return offerReply(entry)
  }

  async function announceOffer(entry) {
    const announcement = new AbortController()
    entry.announcement = announcement
    const {signal} = announcement
    const message = {
      id: entry.wireId, sessionId: entry.sessionId, name: entry.row.name, size: entry.row.size,
      chunkWindow: maxChunkWindow,
    }
    const waiting = () => entry.row.status === 'offered' && stillCurrent(entry)
    let fallback
    try {
      for (const retry of offerRetries) {
        if (retry) await wait(signal, retry)
        if (!waiting()) break
        let reply
        try {
          reply = await offers.request(message, {target: entry.row.peerId, signal, timeoutMs: offerTimeout})
        } catch (error) {
          // Older tabs ignore this action. Use the same ID if the RPC times out.
          if (!fallback && error?.kind === 'timeout' && waiting()) {
            const legacySignal = AbortSignal.any([signal, AbortSignal.timeout(offerTimeout)])
            fallback = sendControl(entry, 'offer', {name: message.name, size: message.size}, legacySignal)
              .then(() => true, () => false)
          }
          continue
        }
        if (!waiting()) break
        if (reply?.status === 'received') return
        if (reply?.status === 'failed') {
          fail(entry, remoteErrors.failed, false)
          return
        }
        if (reply?.status === 'declined' || reply?.status === 'canceled') {
          entry.row.canceledByPeer = reply.status === 'canceled'
          finish(entry, reply.status, reasonText(reply.reason))
          return
        }
      }
      if (waiting() && fallback && await fallback && waiting()) await wait(signal, legacyOfferWait)
      if (entry.row.status === 'offered') fail(entry, 'Could not confirm the file offer.')
    } finally {
      entry.announcement = null
    }
  }

  function handleControl(message, {peerId}) {
    if (!message || typeof message.id !== 'string' || !idPattern.test(message.id) ||
        typeof message.sessionId !== 'string' || message.sessionId !== getSessionId()) return
    if (message.type === 'offer' && message.from === 'send') {
      incomingOffer(message, {peerId}, true)
      return
    }
    if (message.from !== 'send' && message.from !== 'receive') return
    const direction = message.from === 'send' ? 'receive' : 'send'
    const entry = entries.get(key(direction, peerId, message.id, message.sessionId))
    if (!entry || entry.row.status === 'queued' || !connected(entry) || saving(entry)) return
    if (message.type === 'cancel' && entry.row.status === 'failed') {
      forgetRetry(entry)
      Object.assign(entry.row, {status: 'canceled', canceledByPeer: true, error: ''})
      changed()
      return
    }
    if (!active(entry)) return
    switch (message.type) {
      case 'accept':
        if (direction !== 'send' || entry.row.status !== 'offered') return
        entry.window = chunkWindow(message.chunkWindow)
        entry.row.status = 'transferring'
        resetRate(entry)
        expectProgress(entry)
        entry.announcement?.abort()
        scheduleOffers()
        changed()
        void sendFile(entry)
        return
      case 'decline':
        if (direction === 'send' && entry.row.status === 'offered') {
          finish(entry, 'declined', reasonText(message.reason))
        }
        return
      case 'cancel':
        entry.row.canceledByPeer = true
        finish(entry, 'canceled')
        return
      case 'failed':
        fail(entry, remoteErrors.failed, false)
        return
      case 'pause':
      case 'resume':
        if (direction === 'receive' && entry.row.status !== 'offered') {
          setPaused(entry, message.type === 'pause')
        }
    }
  }

  function receivingEntry(peerId, metadata) {
    if (!metadata || typeof metadata.id !== 'string' || !idPattern.test(metadata.id) ||
        typeof metadata.sessionId !== 'string' || metadata.sessionId !== getSessionId()) return
    const entry = entries.get(key('receive', peerId, metadata.id, metadata.sessionId))
    if (!entry || !stillCurrent(entry) || entry.row.status === 'offered' ||
        entry.row.status === 'finalizing' || !Number.isSafeInteger(metadata.offset)) return
    const {offset} = metadata
    const {bytes, size} = entry.row
    if (offset === size) {
      if (bytes !== size || entry.writing) return
    } else if (offset < bytes || offset >= size || offset % chunkSize !== 0 ||
        offset - bytes >= entry.window * chunkSize || entry.pending.has(offset)) return
    return entry
  }

  function allowChunk({peerId, metadata, byteLength, kind}) {
    if (kind === 'response') return byteLength <= 1024 && Boolean(connectionFor(peerId, getSessionId()))
    const entry = receivingEntry(peerId, metadata)
    return Boolean(entry && kind === 'request' &&
      byteLength === Math.min(chunkSize, entry.row.size - metadata.offset))
  }

  function receiveChunk(message, {peerId, metadata, signal}) {
    const entry = receivingEntry(peerId, metadata)
    if (!entry || signal.aborted) throw new Error('This file is no longer being received.')
    const {offset} = metadata
    const expected = Math.min(chunkSize, entry.row.size - offset)
    if (!(message instanceof Uint8Array) || message.byteLength !== expected) {
      throw new Error('Invalid file data.')
    }
    if (expected === 0) return finishReceiving(entry)

    const {promise, resolve, reject} = Promise.withResolvers()
    const part = {message: message.buffer.byteLength === expected ? message : message.slice(), signal, resolve, reject}
    entry.pending.set(offset, part)
    const onAbort = () => {
      if (entry.pending.get(offset) === part) fail(entry, 'Could not save the file on this device.')
    }
    signal.addEventListener('abort', onAbort, {once: true})
    void writeReceivedChunks(entry)
    return promise.finally(() => signal.removeEventListener('abort', onAbort))
  }

  async function writeReceivedChunks(entry) {
    if (entry.writing) return
    entry.writing = true
    try {
      // Requests can arrive out of order. Only acknowledge bytes after storing them in order.
      while (stillCurrent(entry)) {
        const offset = entry.row.bytes
        const part = entry.pending.get(offset)
        if (!part) return
        part.signal.throwIfAborted()
        if (entry.writer) await entry.writer.write(part.message)
        else entry.parts.push(part.message)
        if (!stillCurrent(entry) || part.signal.aborted) throw new Error('This transfer was interrupted.')
        const next = offset + part.message.byteLength
        entry.pending.delete(offset)
        part.resolve({offset: next, complete: false})
        progress(entry, next)
      }
      if (entry.pending.size) throw new Error('This transfer was interrupted.')
    } catch {
      fail(entry, 'Could not save the file on this device.')
    } finally {
      entry.writing = false
    }
  }

  async function finishReceiving(entry) {
    entry.writing = true
    try {
      clearProgressWatch(entry)
      entry.row.status = 'finalizing'
      changed()
      if (!stillCurrent(entry)) throw new Error('This transfer was interrupted.')
      if (entry.writer) {
        await entry.writer.close()
        entry.writer = null
        entry.row.saved = true
      } else {
        entry.row.downloadUrl = URL.createObjectURL(new Blob(entry.parts, {type: 'application/octet-stream'}))
      }
      finish(entry, 'completed')
      if (!connected(entry)) throw new Error('This transfer was interrupted.')
      return {offset: entry.row.bytes, complete: true}
    } catch (error) {
      fail(entry, 'Could not save the file on this device.')
      throw error
    } finally {
      entry.writing = false
    }
  }

  // Use the existing offer protocol. A slow recipient should hold up only their own queue.
  function promoteOffers() {
    const pending = new Map()
    for (const {row} of entries.values()) {
      if (row.direction === 'send' && row.status === 'offered') {
        pending.set(row.peerId, (pending.get(row.peerId) ?? 0) + 1)
      }
    }
    let updated = false
    for (const entry of entries.values()) {
      if (entry.row.status !== 'queued') continue
      const {peerId} = entry.row
      const count = pending.get(peerId) ?? 0
      if (count >= maxPendingOffers) continue
      updated = true
      if (!connected(entry)) {
        markFinished(entry, 'failed', 'The other participant left the meeting.')
        continue
      }
      entry.row.status = 'offered'
      pending.set(peerId, count + 1)
      void announceOffer(entry)
    }
    return updated
  }

  // Finish the current cancellation or peer teardown before releasing queued offers.
  let promotionScheduled = false
  function scheduleOffers() {
    if (promotionScheduled) return
    promotionScheduled = true
    queueMicrotask(() => {
      promotionScheduled = false
      if (!disposed && promoteOffers()) changed()
    })
  }

  function offerFiles(files, peerIds) {
    if (!files.length || files.some(file => !(file instanceof Blob))) {
      throw new TypeError('Choose a file to offer.')
    }
    const sessionId = getSessionId()
    const targets = new Map()
    for (const peerId of new Set(typeof peerIds === 'string' ? [peerIds] : peerIds)) {
      const connection = connectionFor(peerId, sessionId)
      if (!connection) return []
      targets.set(peerId, connection)
    }
    if (!targets.size) return []
    // Reserve room for the whole selection before revealing even one filename.
    const reserved = Array.from(entries.values()).filter(item => active(item) || item.row.downloadUrl).length
    if (files.length * targets.size > maxRows - reserved) {
      throw new RangeError('Too many offers. Choose fewer files or recipients.')
    }
    const offered = []
    for (const file of files) {
      const source = {file, offset: -1, chunk: null}
      const name = safeFileName(file.name ?? 'download')
      for (const [peerId, connection] of targets) {
        const entry = makeEntry('send', peerId, crypto.randomUUID(), sessionId, name, file.size, connection)
        entry.row.status = 'queued'
        entry.source = source
        remember(entry)
        offered.push(entry.row.id)
      }
    }
    promoteOffers()
    changed()
    return offered
  }

  function offer(file, peerIds) {
    return offerFiles([file], peerIds)
  }

  async function accept(id) {
    const entry = entries.get(id)
    if (!entry || entry.row.direction !== 'receive' || entry.row.status !== 'offered' ||
        entry.row.preparing || !stillCurrent(entry)) return false
    const useDisk = entry.row.size > memoryFileLimit || entry.row.size + reservedMemory > memoryBudget
    if (useDisk && typeof globalThis.showSaveFilePicker !== 'function') {
      entry.row.error = 'Wait for an active file or clear a completed download, then try again.'
      changed()
      return false
    }
    entry.row.preparing = true
    entry.row.error = ''
    changed()
    try {
      if (useDisk) {
        const destination = await globalThis.showSaveFilePicker({suggestedName: entry.row.name})
        if (!stillCurrent(entry)) return false
        const writer = await destination.createWritable({mode: 'exclusive'})
        if (!stillCurrent(entry)) {
          await writer.abort()
          return false
        }
        entry.writer = writer
      } else {
        entry.parts = []
        entry.memory = entry.row.size
        reservedMemory += entry.memory
      }
      entry.pending = new Map()
      entry.row.status = 'transferring'
      resetRate(entry)
      expectProgress(entry)
      changed()
      const signal = entry.controller.signal
      await sendControl(entry, 'accept', entry.window > 1 ? {chunkWindow: entry.window} : {}, signal)
      if (!signal.aborted && connected(entry)) return true
      fail(entry, 'Could not accept the file offer.')
      return false
    } catch (error) {
      if (stillCurrent(entry) && entry.row.status === 'offered') {
        if (error?.name === 'AbortError') return false
        entry.row.error = error?.name === 'NoModificationAllowedError'
          ? 'This destination is already in use. Choose another location.'
          : 'Could not open a save location.'
      } else if (active(entry)) {
        fail(entry, 'Could not accept the file offer.')
      }
      return false
    } finally {
      entry.row.preparing = false
      if (!disposed) changed()
    }
  }

  function decline(id) {
    const entry = entries.get(id)
    if (!entry || entry.row.direction !== 'receive' || entry.row.status !== 'offered') return
    finish(entry, 'declined')
    void sendControl(entry, 'decline').catch(() => {})
  }

  function cancel(id) {
    const entry = entries.get(id)
    if (!entry || !active(entry) || entry.row.status === 'finalizing') return
    const queued = entry.row.status === 'queued'
    finish(entry, 'canceled')
    if (!queued) void sendControl(entry, 'cancel').catch(() => {})
  }

  function remove(id) {
    const entry = entries.get(id)
    if (!entry || active(entry)) return
    forget(entry)
    changed()
  }

  function peerLeft(peerId) {
    outgoing.delete(peerId)
    let updated = false
    for (const entry of entries.values()) {
      if (entry.row.peerId !== peerId || saving(entry)) continue
      if (entry.retryFile) {
        forgetRetry(entry)
        entry.row.error = 'The other participant left the meeting.'
        updated = true
      }
      if (markFinished(entry, 'failed', 'The other participant left the meeting.')) updated = true
    }
    if (updated) changed()
  }

  const allowControl = ({peerId, byteLength}) => (
    byteLength <= 2048 && Boolean(connectionFor(peerId, getSessionId()))
  )
  const offOfferGate = offers.onReceive(allowControl)
  const offOffer = offers.onRequest(incomingOffer)
  const offControlGate = control.onReceive(allowControl)
  const offControl = control.onMessage(handleControl)
  const offChunkGate = data.onReceive(allowChunk)
  const offChunk = data.onRequest(receiveChunk)

  function dispose() {
    if (disposed) return
    disposed = true
    offOfferGate()
    offOffer()
    offControlGate()
    offControl()
    offChunkGate()
    offChunk()
    for (const entry of entries.values()) {
      entry.row.status = 'canceled'
      release(entry)
    }
    entries.clear()
    retiredOffers.clear()
    outgoing.clear()
    changed()
  }

  return {offer, offerFiles, accept, decline, cancel, retry, remove, peerLeft, dispose, getState}
}
