import assert from 'node:assert/strict'
import {setImmediate as flush, setTimeout as delay} from 'node:timers/promises'
import test from 'node:test'
import {createTransfers} from '../transfers.js'

const controlAction = 'meeting-file-control-v1'
const chunkAction = 'meeting-file-chunk-v1'
const offerAction = 'meeting-file-offer-v1'
const chunkSize = 256 * 1024

function makeNetwork(beforeDeliver = () => {}) {
  const peers = new Map()
  const messages = []

  function addPeer(id, {audioHealth, allowed = () => true, getSessionId = () => 'first-call', onChange} = {}) {
    const actions = new Map()
    const room = {
      getPeers() {
        const otherPeers = Array.from(peers.keys()).filter(peer => peer !== id)
        return Object.fromEntries(otherPeers.map(peer => [peer, peers.get(peer).transport]))
      },
      makeAction(name) {
        if (actions.has(name)) return actions.get(name)
        const listeners = {}
        const subscribe = (event, callback) => {
          listeners[event] = callback
          return () => delete listeners[event]
        }
        const deliver = async (kind, payload, {target, metadata, signal = new AbortController().signal}) => {
          const remote = peers.get(target)?.actions.get(name)?.listeners
          const size = payload instanceof Uint8Array
            ? payload.byteLength
            : new TextEncoder().encode(JSON.stringify(payload)).byteLength
          const frame = {name, kind, sender: id, target, payload, metadata, size}
          messages.push(frame)
          const context = {peerId: id, metadata, signal}
          signal.throwIfAborted()
          await beforeDeliver(frame)
          signal.throwIfAborted()
          if (!remote || !await remote.gate({...context, byteLength: size, kind})) {
            if (kind === 'request') {
              const error = new Error('Request rejected')
              error.kind = remote ? 'rejected' : 'timeout'
              throw error
            }
            return
          }
          signal.throwIfAborted()
          if (kind === 'request') return remote.request(payload, context)
          remote.message(payload, context)
        }
        const action = {
          listeners,
          onReceive: callback => subscribe('gate', callback),
          onMessage: callback => subscribe('message', callback),
          onRequest: callback => subscribe('request', callback),
          send: (payload, options) => deliver('message', payload, options),
          request: (payload, options) => deliver('request', payload, options),
        }
        actions.set(name, action)
        return action
      },
    }
    const transfers = createTransfers({room, getSessionId, audioHealth, isAllowed: allowed, onChange})
    const transport = {direct: true, userId: id, connection: {}}
    const peer = {actions, room, transfers, transport, first: () => transfers.getState()[0]}
    peers.set(id, peer)
    return peer
  }

  return {addPeer, messages}
}

async function until(get) {
  for (let step = 0; step < 200; step++) {
    const result = get()
    if (result) return result
    await delay(10)
  }
  assert.fail('Timed out waiting for the file transfer')
}

const selection = count => Array.from({length: count}, (_, i) => new File([String(i)], i + '.txt'))

test('a batch waits for each recipient independently and sends only the accepted file', async t => {
  const network = makeNetwork()
  const sender = network.addPeer('sender')
  const first = network.addPeer('first')
  const second = network.addPeer('second')
  for (const peer of [sender, first, second]) t.after(() => peer.transfers.dispose())

  const offers = sender.transfers.offerFiles(selection(6), ['first', 'second', 'first'])
  assert.equal(offers.length, 12)
  const queued = () => sender.transfers.getState().filter(row => row.status === 'queued')
  assert.equal(queued().length, 4)
  await flush()
  assert.equal(first.transfers.getState().length, 4)
  assert.equal(second.transfers.getState().length, 4)
  first.transfers.decline(first.first().id)
  await flush()
  assert.equal(first.transfers.getState().at(-1).name, '4.txt')
  assert.equal(second.transfers.getState().length, 4)
  assert.ok(network.messages.every(frame => frame.name !== chunkAction))

  const accepted = first.transfers.getState()[2]
  assert.equal(await first.transfers.accept(accepted.id), true)
  await until(() => first.transfers.getState()[2].status === 'completed')
  const rows = first.transfers.getState()
  assert.equal(rows[5].name, '5.txt')
  assert.equal(await (await fetch(rows[2].downloadUrl)).text(), '2')
  assert.equal(rows.filter(row => row.status === 'offered').length, 4)
  assert.deepEqual(queued().map(row => row.peerId), ['second', 'second'])
  assert.ok(network.messages.filter(frame => frame.name === chunkAction).every(frame => frame.target === 'first'))
})

test('a batch is all or nothing when a recipient, file or available capacity is invalid', async t => {
  const network = makeNetwork()
  const sender = network.addPeer('sender')
  const first = network.addPeer('first')
  const second = network.addPeer('second')
  for (const peer of [sender, first, second]) t.after(() => peer.transfers.dispose())
  const {offerFiles, getState} = sender.transfers
  assert.deepEqual(offerFiles(selection(2), ['first', 'missing']), [])
  assert.throws(() => offerFiles([...selection(1), null], 'first'), /Choose a file/)
  assert.throws(() => offerFiles(selection(33), ['first', 'second']), /Too many offers/)
  assert.deepEqual(getState(), [])
  assert.deepEqual(network.messages, [])
  assert.equal(offerFiles(selection(1), 'first').length, 1)
  assert.throws(() => offerFiles(selection(32), ['first', 'second']), /Too many offers/)
  assert.equal(getState().length, 1)
})

test('canceling a queued file is local and canceling an open offer promotes the next file', async t => {
  const network = makeNetwork()
  const sender = network.addPeer('sender')
  const receiver = network.addPeer('receiver')
  for (const peer of [sender, receiver]) t.after(() => peer.transfers.dispose())
  const ids = sender.transfers.offerFiles(selection(6), 'receiver')
  await flush()
  sender.transfers.cancel(ids[4])
  assert.equal(network.messages.length, 4)
  sender.transfers.cancel(ids[0])
  await flush()
  assert.deepEqual(receiver.transfers.getState().map(row => row.name), ['0.txt', '1.txt', '2.txt', '3.txt', '5.txt'])
  assert.equal(receiver.first().status, 'canceled')
  assert.equal(sender.transfers.getState().at(-1).status, 'offered')
})

test('a disconnect, transport replacement or disposal cannot release queued filenames', async t => {
  for (const mode of ['leave', 'replace', 'dispose']) {
    const network = makeNetwork()
    const sender = network.addPeer('sender')
    const receiver = network.addPeer('receiver')
    for (const peer of [sender, receiver]) t.after(() => peer.transfers.dispose())
    const ids = sender.transfers.offerFiles(selection(6), 'receiver')
    await flush()
    sender.transfers.cancel(ids[0])
    if (mode === 'leave') sender.transfers.peerLeft('receiver')
    if (mode === 'replace') receiver.transport.connection = {}
    if (mode === 'dispose') sender.transfers.dispose()
    await flush()
    assert.equal(network.messages.filter(frame => frame.name === offerAction).length, 4)
    assert.ok(sender.transfers.getState().slice(4).every(row => row.status === 'failed'))
    if (mode === 'dispose') assert.deepEqual(sender.transfers.getState(), [])
  }
})

test('one peer leaving a full queue refreshes the file list once and frees all slots', async t => {
  const network = makeNetwork()
  let renders = 0
  const sender = network.addPeer('sender', {onChange: () => renders++})
  const receiver = network.addPeer('receiver')
  const other = network.addPeer('other')
  for (const peer of [sender, receiver, other]) t.after(() => peer.transfers.dispose())
  sender.transfers.offerFiles(selection(64), 'receiver')
  await flush()
  assert.equal(receiver.transfers.getState().length, 4)
  renders = 0
  sender.transfers.peerLeft('receiver')
  await flush()
  assert.equal(renders, 1)
  assert.ok(sender.transfers.getState().every(row => row.status === 'failed'))
  assert.equal(sender.transfers.offerFiles(selection(64), 'other').length, 64)
  await flush()
  assert.equal(other.transfers.getState().length, 4)
})

test('an accepted file arrives incrementally and downloads with the original bytes', async t => {
  const network = makeNetwork()
  const sender = network.addPeer('sender')
  const receiver = network.addPeer('receiver')
  t.after(() => sender.transfers.dispose())
  t.after(() => receiver.transfers.dispose())
  const bytes = new Uint8Array(600_000)
  for (let offset = 0; offset < bytes.length; offset++) bytes[offset] = offset % 251
  const file = new File([bytes], 'notes.bin')
  sender.transfers.offer(file, 'receiver')
  const offered = await until(receiver.first)
  assert.equal(offered.status, 'offered')
  assert.equal(offered.name, 'notes.bin')
  assert.equal(network.messages.some(event => event.name === chunkAction), false)

  assert.equal(await receiver.transfers.accept(offered.id), true)
  const completed = await until(() => sender.first()?.status === 'completed' && receiver.first())
  assert.equal(completed.status, 'completed')
  assert.equal(completed.bytes, file.size)
  assert.equal(completed.saved, false)
  const downloaded = await fetch(completed.downloadUrl)
  assert.equal(downloaded.headers.get('content-type'), 'application/octet-stream')
  assert.deepEqual(new Uint8Array(await downloaded.arrayBuffer()), bytes)
  receiver.transfers.remove(completed.id)
  assert.equal(receiver.transfers.getState().length, 0)
  await assert.rejects(() => fetch(completed.downloadUrl))
})

test('a negotiated window bounds outstanding chunks and receives them out of order', async t => {
  const first = Promise.withResolvers()
  const network = makeNetwork(frame => {
    if (frame.name === chunkAction && frame.metadata.offset === 0) return first.promise
  })
  const sender = network.addPeer('sender')
  const receiver = network.addPeer('receiver')
  for (const peer of [sender, receiver]) t.after(() => peer.transfers.dispose())
  t.after(first.resolve)

  const bytes = new Uint8Array(5 * chunkSize + 39)
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 251
  sender.transfers.offer(new File([bytes], 'window.bin'), 'receiver')
  const offered = await until(receiver.first)
  await receiver.transfers.accept(offered.id)
  const chunks = () => network.messages.filter(frame => frame.name === chunkAction)
  await until(() => chunks().length >= 4)
  await flush()
  assert.deepEqual(chunks().map(frame => frame.metadata.offset), [0, chunkSize, 2 * chunkSize, 3 * chunkSize])
  assert.equal(receiver.first().bytes, 0)
  assert.equal(sender.first().bytes, 0)
  const data = sender.room.makeAction(chunkAction)
  await assert.rejects(data.request(bytes.subarray(4 * chunkSize, 5 * chunkSize), {
    target: 'receiver', metadata: {...chunks()[0].metadata, offset: 4 * chunkSize},
  }))
  first.resolve()
  const complete = await until(() => sender.first().status === 'completed' && receiver.first())
  const downloaded = await fetch(complete.downloadUrl)
  assert.deepEqual(new Uint8Array(await downloaded.arrayBuffer()), bytes)
})

test('a confirmed prefix refills the window before the last chunk returns', async t => {
  const last = Promise.withResolvers()
  const network = makeNetwork(frame => {
    if (frame.name === chunkAction && frame.metadata.offset === 3 * chunkSize) return last.promise
  })
  const sender = network.addPeer('sender')
  const receiver = network.addPeer('receiver')
  for (const peer of [sender, receiver]) t.after(() => peer.transfers.dispose())
  t.after(last.resolve)
  sender.transfers.offer(new File([new Uint8Array(8 * chunkSize)], 'sliding.bin'), 'receiver')
  await receiver.transfers.accept((await until(receiver.first)).id)
  const chunks = () => network.messages.filter(frame => frame.name === chunkAction)
  await until(() => chunks().length === 7)
  await flush()
  assert.equal(chunks().length, 7, 'no more than four outstanding')
  assert.equal(sender.first().bytes, 3 * chunkSize)
  assert.equal(receiver.first().bytes, 3 * chunkSize)
  last.resolve()
  await until(() => sender.first().status === 'completed')
})

test('a receiver without window negotiation gets one chunk at a time', async t => {
  const first = Promise.withResolvers()
  const network = makeNetwork(frame => {
    if (frame.name === offerAction) delete frame.payload.chunkWindow
    if (frame.name === chunkAction && frame.metadata.offset === 0) return first.promise
  })
  const sender = network.addPeer('sender')
  const receiver = network.addPeer('receiver')
  for (const peer of [sender, receiver]) t.after(() => peer.transfers.dispose())
  t.after(first.resolve)

  sender.transfers.offer(new File([new Uint8Array(3 * chunkSize)], 'compatibility.bin'), 'receiver')
  const offered = await until(receiver.first)
  await receiver.transfers.accept(offered.id)
  await until(() => network.messages.some(frame => frame.name === chunkAction))
  await flush()
  const accept = network.messages.find(frame => frame.name === controlAction && frame.payload.type === 'accept')
  assert.equal(Object.hasOwn(accept.payload, 'chunkWindow'), false)
  assert.equal(network.messages.filter(frame => frame.name === chunkAction).length, 1)
  first.resolve()
  await until(() => sender.first().status === 'completed')
})

test('recipients of the same offer can share the latest file read', async t => {
  const network = makeNetwork()
  const sender = network.addPeer('sender')
  const first = network.addPeer('first')
  const second = network.addPeer('second')
  for (const peer of [sender, first, second]) t.after(() => peer.transfers.dispose())

  let reads = 0
  class CountedFile extends File {
    slice(...args) {
      reads++
      return super.slice(...args)
    }
  }
  const bytes = new Uint8Array([18, 43, 79])
  sender.transfers.offer(new CountedFile([bytes], 'shared.txt'), ['first', 'second'])
  const firstOffer = await until(first.first)
  const secondOffer = await until(second.first)
  assert.equal(await first.transfers.accept(firstOffer.id), true)
  await until(() => first.first().status === 'completed')
  assert.equal(await second.transfers.accept(secondOffer.id), true)
  await until(() => second.first().status === 'completed')

  assert.equal(reads, 1)
  for (const recipient of [first, second]) {
    const response = await fetch(recipient.first().downloadUrl)
    assert.deepEqual(new Uint8Array(await response.arrayBuffer()), bytes)
  }
})

test('simultaneous file progress is reported together after the throttle interval', async t => {
  const firstChunks = Promise.withResolvers()
  const laterChunks = Promise.withResolvers()
  const firstChunksReady = Promise.withResolvers()
  const laterChunksReady = Promise.withResolvers()
  let firstCount = 0
  let laterCount = 0
  const network = makeNetwork(frame => {
    if (frame.name !== chunkAction) return
    if (frame.metadata.offset === 0) {
      if (++firstCount === 2) firstChunksReady.resolve()
      return firstChunks.promise
    }
    if (++laterCount === 2) laterChunksReady.resolve()
    return laterChunks.promise
  })
  const updates = []
  const first = network.addPeer('first')
  const second = network.addPeer('second')
  const receiver = network.addPeer('receiver', {onChange: rows => updates.push(rows)})
  for (const peer of [first, second, receiver]) t.after(() => peer.transfers.dispose())
  t.after(firstChunks.resolve)
  t.after(laterChunks.resolve)

  const partialBytes = 256 * 1024
  const file = new File([new Uint8Array(partialBytes + 1)], 'progress.bin')
  first.transfers.offer(file, 'receiver')
  second.transfers.offer(file, 'receiver')
  const offers = await until(() => receiver.transfers.getState().length === 2 && receiver.transfers.getState())
  t.mock.timers.enable({apis: ['setTimeout', 'Date']})
  await Promise.all(offers.map(offer => receiver.transfers.accept(offer.id)))
  await firstChunksReady.promise
  const before = updates.length
  firstChunks.resolve()
  await laterChunksReady.promise
  assert.equal(updates.length, before)
  t.mock.timers.tick(80)
  assert.equal(updates.length, before + 1)
  assert.deepEqual(updates.at(-1).map(row => row.bytes), [partialBytes, partialBytes])
})

test('rates use acknowledged bytes and pending transfers stop showing stale estimates', async t => {
  const first = Promise.withResolvers()
  const second = Promise.withResolvers()
  const next = Promise.withResolvers()
  const network = makeNetwork(frame => {
    if (frame.name === offerAction) delete frame.payload.chunkWindow
    if (frame.name !== chunkAction) return
    if (frame.metadata.offset === 0) return first.promise
    if (frame.metadata.offset === chunkSize) {
      next.resolve()
      return second.promise
    }
  })
  const sender = network.addPeer('sender')
  const receiver = network.addPeer('receiver')
  for (const peer of [sender, receiver]) t.after(() => peer.transfers.dispose())
  t.after(first.resolve)
  t.after(second.resolve)
  sender.transfers.offer(new File([new Uint8Array(2 * chunkSize)], 'speed.bin'), 'receiver')
  const offer = await until(receiver.first)
  t.mock.timers.enable({apis: ['setTimeout', 'Date']})
  await receiver.transfers.accept(offer.id)
  t.mock.timers.tick(1000)
  first.resolve()
  await next.promise
  for (const peer of [sender, receiver]) {
    assert.equal(peer.first().bytesPerSecond, chunkSize)
    assert.equal(peer.first().bytes, chunkSize)
  }
  t.mock.timers.tick(8000)
  for (const peer of [sender, receiver]) {
    assert.equal(peer.first().stalled, true)
    assert.equal(peer.first().bytesPerSecond, 0)
  }
  second.resolve()
  await flush()
  await flush()
  assert.equal(sender.first().status, 'completed')
  assert.equal(receiver.first().stalled, false)
})

test('wrong-session, unadmitted, and premature payloads are refused', async t => {
  const network = makeNetwork()
  let session = 'first-call'
  const sender = network.addPeer('sender')
  const receiver = network.addPeer('receiver', {getSessionId: () => session, allowed: peer => peer === 'sender'})
  const outsider = network.addPeer('outsider')
  for (const peer of [sender, receiver, outsider]) t.after(() => peer.transfers.dispose())
  const file = new File(['private contents'], 'private.txt')
  outsider.transfers.offer(file, 'receiver')
  await delay(0)
  assert.equal(receiver.first(), undefined)

  session = 'second-call'
  sender.transfers.offer(file, 'receiver')
  await delay(0)
  assert.equal(receiver.first(), undefined)
  session = 'first-call'

  sender.transfers.offer(file, 'receiver')
  await until(receiver.first)
  const offer = network.messages.at(-1).payload
  await assert.rejects(() => sender.room.makeAction(chunkAction).request(
    new Uint8Array(file.size), {target: 'receiver', metadata: {id: offer.id, sessionId: session, offset: 0}}
  ))
  assert.equal(receiver.first().bytes, 0)
  assert.equal(receiver.first().status, 'offered')
})

test('received filenames keep their final suffix and cannot direct the save to a path', async t => {
  const network = makeNetwork()
  const sender = network.addPeer('sender')
  const receiver = network.addPeer('receiver')
  for (const peer of [sender, receiver]) t.after(() => peer.transfers.dispose())
  const announce = async name => {
    const request = {id: crypto.randomUUID(), sessionId: 'first-call', name, size: 0}
    await sender.room.makeAction(offerAction).request(request, {target: 'receiver'})
    return receiver.transfers.getState().at(-1).name
  }
  const long = await announce('📁'.repeat(110) + '.tar.gz')
  assert.ok(long.endsWith('.tar.gz'))
  assert.ok(new TextEncoder().encode(long).length <= 240)
  assert.doesNotMatch(long, /\p{Cs}/u)
  assert.equal(await announce('..\\report\u202e.pdf\u2028.txt'), '_report_.pdf_.txt')
  assert.equal(await announce('CON .pdf'), '_CON .pdf')
  assert.equal(await announce('.. '), 'download')
})

test('a retry cannot change the file details the recipient saw', async t => {
  const network = makeNetwork()
  const sender = network.addPeer('sender')
  const receiver = network.addPeer('receiver')
  for (const peer of [sender, receiver]) t.after(() => peer.transfers.dispose())
  const offer = {id: crypto.randomUUID(), name: 'one.txt', size: 5, sessionId: 'first-call'}
  const send = changes => sender.room.makeAction(offerAction).request({...offer, ...changes}, {target: 'receiver'})
  assert.equal((await send()).status, 'received')
  assert.equal((await send({name: 'different.txt'})).status, 'failed')
  assert.equal((await send({size: 0})).status, 'failed')
  assert.equal((await send()).status, 'received')
  assert.equal(receiver.transfers.getState().length, 1)
  assert.equal(receiver.first().name, offer.name)
  assert.equal(receiver.first().size, offer.size)
})

test('file offers require an authenticated live direct peer', async t => {
  const network = makeNetwork()
  const sender = network.addPeer('sender')
  const receiver = network.addPeer('receiver')
  for (const peer of [sender, receiver]) t.after(() => peer.transfers.dispose())
  const file = new File(['text'], 'notes.txt')
  assert.deepEqual(sender.transfers.offer(file, 'not-connected'), [])
  receiver.transport.direct = false
  assert.deepEqual(sender.transfers.offer(file, 'receiver'), [])
  receiver.transport.direct = true
  receiver.transport.userId = null
  assert.deepEqual(sender.transfers.offer(file, 'receiver'), [])
  assert.deepEqual(network.messages, [])
})

test('a changed transport cannot inherit a queued file while the first read is pending', async t => {
  const network = makeNetwork()
  const sender = network.addPeer('sender')
  const receiver = network.addPeer('receiver')
  for (const peer of [sender, receiver]) t.after(() => peer.transfers.dispose())
  const read = Promise.withResolvers()
  const started = Promise.withResolvers()
  class DelayedFile extends File {
    slice() {
      started.resolve()
      return {arrayBuffer: () => read.promise}
    }
  }
  sender.transfers.offer(new DelayedFile(['text'], 'notes.txt'), 'receiver')
  await receiver.transfers.accept((await until(receiver.first)).id)
  await started.promise
  receiver.transport.connection = {}
  read.resolve(new ArrayBuffer(4))
  await flush()
  assert.equal(sender.first().status, 'failed')
  assert.equal(network.messages.some(frame => frame.name === chunkAction), false)
})

test('a stalled sender releases its receive buffers unless paused for audio', async t => {
  const network = makeNetwork()
  const sender = network.addPeer('sender')
  const receiver = network.addPeer('receiver')
  for (const peer of [sender, receiver]) t.after(() => peer.transfers.dispose())
  t.mock.timers.enable({apis: ['setTimeout']})
  const id = crypto.randomUUID()
  const call = {id, sessionId: 'first-call'}
  const target = {target: 'receiver'}
  const control = type => sender.room.makeAction(controlAction).send({...call, type, from: 'send'}, target)
  await sender.room.makeAction(offerAction).request({...call, name: 'pending.txt', size: 5}, target)
  await receiver.transfers.accept(receiver.first().id)
  await control('pause')
  t.mock.timers.tick(120_000)
  assert.equal(receiver.first().status, 'paused')
  await control('resume')
  t.mock.timers.tick(90_000)
  assert.equal(receiver.first().status, 'failed')
  assert.equal(receiver.first().downloadUrl, '')
  await assert.rejects(sender.room.makeAction(chunkAction).request(
    new Uint8Array(5), {...target, metadata: {...call, offset: 0}}))
})

test('the sender pauses for audio, then resumes and completes the transfer', async t => {
  const network = makeNetwork()
  let congested = true
  const sender = network.addPeer('sender', {audioHealth: () => congested})
  const receiver = network.addPeer('receiver')
  t.after(() => sender.transfers.dispose())
  t.after(() => receiver.transfers.dispose())
  sender.transfers.offer(new File(['need clean audio'], 'test.txt'), 'receiver')
  const offered = await until(receiver.first)
  await receiver.transfers.accept(offered.id)
  await until(() => sender.first().status === 'paused' && receiver.first().status === 'paused')
  assert.equal(network.messages.some(event => event.name === chunkAction), false)
  congested = false
  await until(() => sender.first().status === 'completed')
  assert.equal(receiver.first().status, 'completed')
  assert.equal(network.messages.some(event => event.name === controlAction && event.payload.type === 'resume'), true)
})

test('audio congestion stops further dispatch within a negotiated batch', async t => {
  let congested = false
  let sent = 0
  const recovery = Promise.withResolvers()
  t.after(recovery.resolve)
  const network = makeNetwork(frame => {
    if (frame.name !== chunkAction) return
    if (++sent === 1) congested = true
    if (sent === 2) return recovery.promise
  })
  const sender = network.addPeer('sender', {audioHealth: () => congested})
  const receiver = network.addPeer('receiver')
  for (const peer of [sender, receiver]) t.after(() => peer.transfers.dispose())
  sender.transfers.offer(new File([new Uint8Array(5 * chunkSize)], 'audio-priority.bin'), 'receiver')
  const offered = await until(receiver.first)
  await receiver.transfers.accept(offered.id)
  await until(() => sender.first().status === 'paused' && receiver.first().status === 'paused')
  assert.equal(sent, 1)
  assert.equal(receiver.first().bytes, chunkSize)
  congested = false
  await until(() => sent >= 2)
  await flush()
  assert.equal(sent, 2, 'the first chunk after a pause goes alone')
  recovery.resolve()
  await until(() => sender.first().status === 'completed')
  assert.equal(receiver.first().status, 'completed')
})

test('canceling clears a window waiting for a missing first chunk', async t => {
  const first = Promise.withResolvers()
  const network = makeNetwork(frame => {
    if (frame.name === chunkAction && frame.metadata.offset === 0) return first.promise
  })
  const sender = network.addPeer('sender')
  const receiver = network.addPeer('receiver')
  for (const peer of [sender, receiver]) t.after(() => peer.transfers.dispose())
  t.after(first.resolve)
  sender.transfers.offer(new File([new Uint8Array(5 * chunkSize)], 'cancel-window.bin'), 'receiver')
  const offered = await until(receiver.first)
  await receiver.transfers.accept(offered.id)
  await until(() => network.messages.filter(frame => frame.name === chunkAction).length === 4)
  await flush()
  receiver.transfers.cancel(offered.id)
  await until(() => sender.first().status === 'canceled')
  first.resolve()
  await flush()
  assert.equal(receiver.first().bytes, 0)
  assert.equal(receiver.first().status, 'canceled')
  assert.equal(network.messages.filter(frame => frame.name === chunkAction).length, 4)
})

test('decline and cancellation leave neither endpoint transferring', async t => {
  const network = makeNetwork()
  const sender = network.addPeer('sender', {audioHealth: () => true})
  const receiver = network.addPeer('receiver')
  t.after(() => sender.transfers.dispose())
  t.after(() => receiver.transfers.dispose())
  const file = new File(['pause here'], 'test.txt')
  sender.transfers.offer(file, 'receiver')
  const first = await until(receiver.first)
  receiver.transfers.decline(first.id)
  await until(() => sender.first().status === 'declined')
  receiver.transfers.remove(first.id)
  sender.transfers.remove(sender.first().id)

  sender.transfers.offer(file, 'receiver')
  const next = await until(receiver.first)
  await receiver.transfers.accept(next.id)
  await until(() => sender.first().status === 'paused')
  receiver.transfers.cancel(next.id)
  await until(() => sender.first().status === 'canceled')
  assert.equal(receiver.first().status, 'canceled')
  assert.equal(network.messages.some(event => event.name === chunkAction), false)
})

test('cancelling suppresses an accept message that is still queued', async t => {
  const pendingAccept = Promise.withResolvers()
  const pendingCancel = Promise.withResolvers()
  const network = makeNetwork(frame => {
    if (frame.name === controlAction && frame.payload.type === 'accept') return pendingAccept.promise
    if (frame.name === controlAction && frame.payload.type === 'cancel') return pendingCancel.promise
  })
  const sender = network.addPeer('sender')
  const receiver = network.addPeer('receiver')
  for (const peer of [sender, receiver]) t.after(() => peer.transfers.dispose())
  t.after(pendingAccept.resolve)
  t.after(pendingCancel.resolve)

  sender.transfers.offer(new File(['cancel before accepting'], 'notes.txt'), 'receiver')
  const offer = await until(receiver.first)
  const accepting = receiver.transfers.accept(offer.id)
  await until(() => network.messages.some(frame => frame.payload?.type === 'accept'))
  receiver.transfers.cancel(offer.id)
  pendingAccept.resolve()

  assert.equal(await accepting, false)
  assert.equal(sender.first().status, 'offered')
  assert.equal(network.messages.some(frame => frame.name === chunkAction), false)
  pendingCancel.resolve()
  await until(() => sender.first().status === 'canceled')
})

test('files larger than the in-memory limit are written in bounded chunks', async t => {
  const first = Promise.withResolvers()
  const network = makeNetwork(frame => {
    if (frame.name === chunkAction && frame.metadata.offset === 0) return first.promise
  })
  const sender = network.addPeer('sender')
  const receiver = network.addPeer('receiver')
  t.after(() => sender.transfers.dispose())
  t.after(() => receiver.transfers.dispose())
  let total = 0
  let closed = false
  const finishWrite = Promise.withResolvers()
  t.after(first.resolve)
  t.after(finishWrite.resolve)
  const writer = {
    async write(chunk) {
      assert.ok(chunk.length <= chunkSize)
      assert.equal(chunk[0], (total / chunkSize) % 4 + 1)
      total += chunk.length
    },
    async close() {
      await finishWrite.promise
      closed = true
    },
    async abort() { assert.fail('This transfer should finish') },
  }
  const previousPicker = globalThis.showSaveFilePicker
  globalThis.showSaveFilePicker = async options => {
    assert.equal(options.suggestedName, 'large.bin')
    return {createWritable: async options => {
      assert.equal(options.mode, 'exclusive')
      return writer
    }}
  }
  t.after(() => {
    if (previousPicker) globalThis.showSaveFilePicker = previousPicker
    else delete globalThis.showSaveFilePicker
  })
  const sample = new Uint8Array(1024 ** 2)
  for (let index = 0; index < 4; index++) sample[index * chunkSize] = index + 1
  const piece = new Blob([sample])
  const file = new File(Array(51).fill(piece), 'large.bin')
  sender.transfers.offer(file, 'receiver')
  const offered = await until(receiver.first)
  await receiver.transfers.accept(offered.id)
  await until(() => network.messages.filter(frame => frame.name === chunkAction).length === 4)
  assert.equal(total, 0)
  first.resolve()
  await until(() => receiver.first().status === 'finalizing')
  assert.equal(sender.first().status, 'finalizing')
  receiver.transfers.cancel(offered.id)
  sender.transfers.cancel(sender.first().id)
  assert.equal(receiver.first().status, 'finalizing')
  assert.equal(sender.first().status, 'finalizing')
  finishWrite.resolve()
  await until(() => sender.first().status === 'completed')
  assert.equal(total, file.size)
  assert.equal(closed, true)
  assert.equal(receiver.first().saved, true)
  assert.equal(receiver.first().downloadUrl, '')
})

test('a missed offer is retried once the recipient is ready', async t => {
  const network = makeNetwork()
  let ready = false
  const sender = network.addPeer('sender')
  const receiver = network.addPeer('receiver', {allowed: () => ready})
  t.after(() => sender.transfers.dispose())
  t.after(() => receiver.transfers.dispose())
  sender.transfers.offer(new File(['contents'], 'late.txt'), 'receiver')
  await delay(0)
  assert.equal(receiver.first(), undefined)
  ready = true
  const offered = await until(receiver.first)
  assert.equal(receiver.transfers.getState().length, 1)
  assert.equal(offered.name, 'late.txt')
})

test('a scheduled chunk for one peer does not block a different peer', async t => {
  const firstChunk = Promise.withResolvers()
  const network = makeNetwork(frame => {
    if (frame.name === chunkAction && frame.target === 'receiver' && frame.size) return firstChunk.promise
  })
  const sender = network.addPeer('sender')
  const receiver = network.addPeer('receiver')
  const other = network.addPeer('other')
  for (const peer of [sender, receiver, other]) t.after(() => peer.transfers.dispose())
  t.after(firstChunk.resolve)
  const send = (name, peerId) => sender.transfers.offer(new File(['contents'], name), peerId)
  send('one.txt', 'receiver')
  send('two.txt', 'receiver')
  send('independent.txt', 'other')
  await until(() => receiver.transfers.getState().length === 2 && other.first())
  await Promise.all([
    ...receiver.transfers.getState().map(row => receiver.transfers.accept(row.id)),
    other.transfers.accept(other.first().id),
  ])
  await until(() => other.first()?.status === 'completed')
  assert.equal(network.messages.filter(frame => frame.name === chunkAction && frame.target === 'receiver').length, 1)
  firstChunk.resolve()
  await until(() => sender.transfers.getState().every(row => row.status === 'completed'))
})

test('canceling a stuck read immediately frees the same peer for a second file', async t => {
  const network = makeNetwork()
  const sender = network.addPeer('sender')
  const receiver = network.addPeer('receiver')
  for (const peer of [sender, receiver]) t.after(() => peer.transfers.dispose())
  const reading = Promise.withResolvers()
  const hold = Promise.withResolvers()
  t.after(hold.resolve)
  class Slow extends File {
    slice() {
      reading.resolve()
      return {arrayBuffer: () => hold.promise}
    }
  }
  const ids = sender.transfers.offerFiles([new Slow(['a'], 'slow.txt'), new File(['b'], 'next.txt')], 'receiver')
  await until(() => receiver.transfers.getState().length === 2)
  await Promise.all(receiver.transfers.getState().map(row => receiver.transfers.accept(row.id)))
  await reading.promise
  sender.transfers.cancel(ids[0])
  await until(() => sender.transfers.getState()[1].status === 'completed')
  hold.resolve(new ArrayBuffer(1))
  await flush()
  assert.equal(sender.first().status, 'canceled')
  assert.equal(receiver.first().status, 'canceled')
  assert.equal(network.messages.filter(m => m.name === chunkAction && m.size).length, 1)
})

test('a delayed cancellation takes precedence over the resulting request failure', async t => {
  const pendingChunk = Promise.withResolvers()
  const delayedCancel = Promise.withResolvers()
  const network = makeNetwork(frame => {
    if (frame.name === chunkAction) return pendingChunk.promise
    if (frame.name === controlAction && frame.payload.type === 'cancel') return delayedCancel.promise
  })
  const sender = network.addPeer('sender')
  const receiver = network.addPeer('receiver')
  t.after(() => sender.transfers.dispose())
  t.after(() => receiver.transfers.dispose())
  t.after(pendingChunk.resolve)
  t.after(delayedCancel.resolve)
  sender.transfers.offer(new File(['contents'], 'canceled.txt'), 'receiver')
  const offered = await until(receiver.first)
  await receiver.transfers.accept(offered.id)
  await until(() => network.messages.some(frame => frame.name === chunkAction))
  receiver.transfers.cancel(offered.id)
  pendingChunk.resolve()
  await until(() => sender.first().status === 'failed')
  assert.equal(sender.first().canRetry, true)
  delayedCancel.resolve()
  await until(() => sender.first().status === 'canceled')
  assert.equal(sender.first().canRetry, false)
  assert.equal(sender.first().canceledByPeer, true)
  assert.equal(receiver.first().canceledByPeer, false)
  assert.equal(receiver.first().status, 'canceled')
})

async function interrupted(t, options, final = false) {
  let stop = true
  const network = makeNetwork(frame => {
    if (stop && frame.name === chunkAction && (!final || !frame.size)) {
      stop = false
      throw Object.assign(new Error('Interrupted'), {kind: 'timeout'})
    }
  })
  const sender = network.addPeer('sender', options)
  const receiver = network.addPeer('receiver')
  for (const peer of [sender, receiver]) t.after(() => peer.transfers.dispose())
  sender.transfers.offer(new File(['data'], 'notes.txt'), 'receiver')
  await receiver.transfers.accept((await until(receiver.first)).id)
  await until(() => sender.first().status === 'failed' && receiver.first().status === 'failed')
  return {sender, receiver, messages: network.messages}
}

test('a retry sends only a fresh offer to the original peer and needs a second acceptance', async t => {
  const {sender, receiver, messages} = await interrupted(t)
  const old = sender.first()
  assert.equal(old.canRetry, true)
  assert.equal(sender.transfers.retry(old.id), true)
  assert.equal(sender.transfers.retry(old.id), false)
  const fresh = await until(() => receiver.transfers.getState()[1])
  assert.notEqual(fresh.id, receiver.first().id)
  assert.equal(fresh.status, 'offered')
  assert.equal(messages.filter(frame => frame.name === chunkAction).length, 1)
  await receiver.transfers.accept(fresh.id)
  await until(() => sender.first().status === 'completed')
  assert.equal(await (await fetch(receiver.transfers.getState()[1].downloadUrl)).text(), 'data')
})

test('a retry can never transfer an offer to another room, user or connection', async t => {
  t.mock.timers.enable({apis: ['Date']})
  for (const mode of ['leave', 'identity', 'transport', 'session', 'permission', 'clear', 'expire', 'dispose']) {
    let allowed = true
    let session = 'first-call'
    const {sender, receiver, messages} = await interrupted(t, {allowed: () => allowed, getSessionId: () => session})
    const old = sender.first()
    assert.equal(old.canRetry, true)
    const before = messages.length
    if (mode === 'leave') sender.transfers.peerLeft('receiver')
    if (mode === 'identity') receiver.transport.userId = 'someone-else'
    if (mode === 'transport') receiver.transport.connection = {}
    if (mode === 'session') session = 'another-call'
    if (mode === 'permission') allowed = false
    if (mode === 'clear') sender.transfers.remove(old.id)
    if (mode === 'expire') t.mock.timers.tick(5 * 60 * 1000)
    if (mode === 'dispose') sender.transfers.dispose()
    assert.equal(sender.transfers.retry(old.id), false, mode)
    assert.ok(!sender.first()?.canRetry, mode)
    await flush()
    assert.equal(messages.length, before, mode)
  }
})

test('an ambiguous final receipt never prompts a duplicate delivery', async t => {
  const {sender} = await interrupted(t, {}, true)
  assert.match(sender.first().error, /Check with the recipient/)
  assert.equal(sender.first().canRetry, false)
  assert.equal(sender.transfers.retry(sender.first().id), false)
})

test('declining and clearing an offer keeps a duplicate from appearing again', async t => {
  const network = makeNetwork()
  const sender = network.addPeer('sender')
  const receiver = network.addPeer('receiver')
  t.after(() => sender.transfers.dispose())
  t.after(() => receiver.transfers.dispose())
  sender.transfers.offer(new File(['some notes'], 'notes.txt'), 'receiver')
  const offered = await until(receiver.first)
  const frame = network.messages.find(event => event.name === offerAction)
  receiver.transfers.decline(offered.id)
  receiver.transfers.remove(offered.id)
  await until(() => sender.first().status === 'declined')
  const duplicate = await sender.room.makeAction(offerAction).request(frame.payload, {target: 'receiver'})
  assert.equal(duplicate.status, 'declined')
  assert.equal(receiver.first(), undefined)
})

test('after reconnecting, a fresh transfer proceeds while an old request is canceled', async t => {
  const oldRequest = Promise.withResolvers()
  let holdFirst = true
  const network = makeNetwork(frame => {
    if (holdFirst && frame.name === chunkAction) {
      holdFirst = false
      return oldRequest.promise
    }
  })
  const sender = network.addPeer('sender')
  const receiver = network.addPeer('receiver')
  t.after(() => sender.transfers.dispose())
  t.after(() => receiver.transfers.dispose())
  t.after(oldRequest.resolve)
  sender.transfers.offer(new File(['interrupted'], 'interrupted.txt'), 'receiver')
  const offered = await until(receiver.first)
  await receiver.transfers.accept(offered.id)
  await until(() => network.messages.some(frame => frame.name === chunkAction))
  sender.transfers.peerLeft('receiver')
  receiver.transfers.peerLeft('sender')
  assert.equal(sender.first().status, 'failed')
  assert.equal(receiver.first().status, 'failed')

  sender.transfers.offer(new File(['reconnected'], 'fresh.txt'), 'receiver')
  const fresh = await until(() => receiver.transfers.getState().find(row => row.name === 'fresh.txt'))
  await receiver.transfers.accept(fresh.id)
  await until(() => receiver.transfers.getState().find(row => row.id === fresh.id && row.status === 'completed'))
  oldRequest.resolve()
  assert.equal(sender.first().status, 'failed')
  assert.equal(receiver.first().status, 'failed')
})

test('a classic control offer can be accepted by an updated receiver', async t => {
  const network = makeNetwork()
  const sender = network.addPeer('sender')
  const receiver = network.addPeer('receiver')
  t.after(() => sender.transfers.dispose())
  t.after(() => receiver.transfers.dispose())
  const control = sender.room.makeAction(controlAction)
  const target = {target: 'receiver'}
  const id = crypto.randomUUID()
  const bytes = new Uint8Array([7, 42, 99])
  const message = {type: 'offer', from: 'send', id, name: 'classic.bin', size: bytes.length}
  await control.send({...message, sessionId: 'wrong-call'}, target)
  assert.equal(receiver.first(), undefined)
  await control.send({...message, sessionId: 'first-call'}, target)
  const offered = receiver.first()
  await receiver.transfers.accept(offered.id)
  const data = sender.room.makeAction(chunkAction)
  const options = offset => ({...target, metadata: {id, sessionId: 'first-call', offset}})
  assert.deepEqual(await data.request(bytes, options(0)), {offset: bytes.length, complete: false})
  assert.deepEqual(await data.request(new Uint8Array(), options(bytes.length)), {
    offset: bytes.length, complete: true,
  })
  assert.equal(receiver.first().status, 'completed')
})

test('an updated sender falls back once for a tab that ignores the offer RPC', async t => {
  const network = makeNetwork()
  const sender = network.addPeer('sender')
  const receiver = network.addPeer('receiver')
  receiver.actions.delete(offerAction)
  t.after(() => sender.transfers.dispose())
  t.after(() => receiver.transfers.dispose())
  sender.transfers.offer(new File(['compatible'], 'mixed-version.txt'), 'receiver')
  const offered = await until(receiver.first)
  const legacy = network.messages.filter(frame => frame.name === controlAction && frame.payload.type === 'offer')
  assert.equal(legacy.length, 1)
  const modern = network.messages.find(frame => frame.name === offerAction)
  assert.equal(legacy[0].payload.id, modern.payload.id)
  await receiver.transfers.accept(offered.id)
  await until(() => sender.first().status === 'completed')
  assert.equal(receiver.first().status, 'completed')
})

test('an unconfirmed compatibility offer expires after the bounded wait', async t => {
  const network = makeNetwork()
  const sender = network.addPeer('sender')
  const receiver = network.addPeer('receiver')
  receiver.actions.delete(offerAction)
  t.after(() => sender.transfers.dispose())
  t.after(() => receiver.transfers.dispose())
  t.mock.timers.enable({apis: ['setTimeout']})
  sender.transfers.offer(new File(['waiting'], 'unanswered.txt'), 'receiver')
  await flush()
  assert.equal(receiver.first().status, 'offered')

  for (const elapsed of [600, 1_200, 2_000, 60_000]) {
    t.mock.timers.tick(elapsed)
    await flush()
  }
  assert.equal(sender.first().status, 'failed')
  assert.equal(receiver.first().status, 'failed')
  assert.equal(network.messages.filter(frame => frame.name === controlAction && frame.payload.type === 'offer').length, 1)
})
