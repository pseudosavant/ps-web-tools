import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createInvite, importOrganizerKeys, newSigningKeys, newToken, readInvite } from '../invite.js'
import { callCredential } from '../lobby-privacy.js'
import { callConnection, connectMeeting, lobbyRelays, prepareLobby, prepareVideoEncoder, privateCallRendezvous } from '../transport.js'
import { prepareRoomKeys } from '../vendor/trystero-0.27.0.js'

const page = 'https://example.test/meet/'

function useGlobal(t, name, value) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { configurable: true, value })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, name, previous)
    else delete globalThis[name]
  })
}

test('lobby discovery uses seven distinct secure endpoints and can find first-beta peers', () => {
  const shared = ['relay.mostro.network', 'yabu.me', 'fanfares.nostr1.com', 'nostr.overmind.lol', 'relay.snort.social']
  assert.equal(lobbyRelays.length, 7)
  assert.equal(new Set(lobbyRelays.map(url => new URL(url).hostname)).size, 7)
  assert.ok(lobbyRelays.every(url => new URL(url).protocol === 'wss:'))
  assert.ok(shared.every(host => lobbyRelays.includes('wss://' + host)))
  assert.ok(lobbyRelays.includes('wss://relay.ditto.pub'))
  assert.ok(lobbyRelays.includes('wss://relay.primal.net'))
})

test('preview prepares lobby keys and a single local encoder check without starting discovery', async t => {
  const invite = readInvite((await createInvite({}, page)).guestUrl)
  const rendezvous = `${invite.roomId}:${invite.mode}:${invite.organizerKey}`
  const prepare = () => prepareRoomKeys(invite.secret, 'ps-web-tools.meeting.lobby.v2', rendezvous)
  let contacts = 0
  class UnexpectedConnection { constructor() { contacts++ } }
  const check = t.mock.fn(async () => { throw new Error('Codec unavailable') })
  useGlobal(t, 'navigator', { userAgent: 'Mobile', mediaDevices: { getUserMedia() { contacts++ } } })
  useGlobal(t, 'VideoEncoder', { isConfigSupported: check })
  prepareVideoEncoder()
  assert.equal(check.mock.callCount(), 0)
  navigator.userAgent = 'Windows NT 10.0'
  useGlobal(t, 'WebSocket', UnexpectedConnection)
  useGlobal(t, 'RTCPeerConnection', UnexpectedConnection)
  useGlobal(t, 'sessionStorage', { getItem() { contacts++ }, setItem() { contacts++ } })
  const derive = t.mock.method(crypto.subtle, 'deriveBits', async () => new ArrayBuffer(32))
  const discard = prepareLobby(invite)
  prepareVideoEncoder()
  assert.equal(check.mock.callCount(), 1)
  assert.deepEqual(check.mock.calls[0].arguments, [{
    codec: 'vp8', width: 640, height: 360, bitrate: 500_000, framerate: 15,
  }])
  assert.equal(await prepare(), undefined)
  assert.equal(derive.mock.callCount(), 1)
  const [algorithm] = derive.mock.calls[0].arguments
  assert.equal(algorithm.name, 'PBKDF2')
  assert.equal(algorithm.iterations, 600_000)
  discard()
  await prepare()
  assert.equal(derive.mock.callCount(), 2)
  discard()
  assert.equal(contacts, 0)
})

test('Windows Edge requests upright video on local offers and remote offers only where supported', () => {
  const transceivers = []
  class Connection extends EventTarget {
    getTransceivers() { return transceivers }
  }
  for (const ua of ['Windows Chrome/158', 'Macintosh Edg/159', 'iPhone EdgiOS/159']) {
    assert.equal(callConnection(Connection, ua), Connection)
  }
  const Edge = callConnection(Connection, 'Windows NT 10.0 Chrome/159 Edg/159')
  const connection = new Edge()
  const changes = []
  function add(kind) {
    let list = [
      { uri: 'urn:3gpp:video-orientation', direction: 'sendrecv' },
      { uri: 'urn:ietf:params:rtp-hdrext:sdes:mid', direction: 'sendrecv' },
    ]
    const tx = {
      receiver: { track: { kind } },
      getHeaderExtensionsToNegotiate: () => structuredClone(list),
      setHeaderExtensionsToNegotiate(items) { changes.push(kind); list = items },
    }
    transceivers.push(tx)
    return tx
  }
  add('audio')
  add('video').getHeaderExtensionsToNegotiate = undefined
  add('video').setHeaderExtensionsToNegotiate = () => { throw new Error('unsupported') }
  const local = add('video')
  connection.dispatchEvent(new Event('negotiationneeded'))
  assert.deepEqual(changes, ['video'])
  const remote = add('video')
  connection.signalingState = 'have-remote-offer'
  connection.dispatchEvent(new Event('signalingstatechange'))
  assert.deepEqual(changes, ['video', 'video'])
  for (const tx of [local, remote]) {
    assert.deepEqual(tx.getHeaderExtensionsToNegotiate().map(e => e.direction), ['stopped', 'sendrecv'])
  }
})

test('valid organizer and guest links import only the keys appropriate to their role', async () => {
  const controlled = await createInvite({}, page)
  const organizer = await importOrganizerKeys(readInvite(controlled.organizerUrl))
  assert.equal(organizer.ownerPublic.type, 'public')
  assert.equal(organizer.ownerPrivate.type, 'private')
  assert.equal(organizer.ownerPrivate.extractable, false)
  const guest = await importOrganizerKeys(readInvite(controlled.guestUrl))
  assert.equal(guest.ownerPublic.type, 'public')
  assert.equal(guest.ownerPrivate, null)
  const open = await createInvite({ mode: 'open' }, page)
  assert.deepEqual(await importOrganizerKeys(readInvite(open.guestUrl)), { ownerPublic: null, ownerPrivate: null })
})

test('a mismatched organizer key and an already canceled join stop before identity storage', async t => {
  const { organizerUrl } = await createInvite({}, page)
  const organizer = readInvite(organizerUrl)
  const other = await newSigningKeys()
  let reads = 0
  useGlobal(t, 'sessionStorage', { getItem() { reads++; return null } })
  await assert.rejects(connectMeeting({ ...organizer, organizerPrivateKey: other.privateToken }))
  await assert.rejects(connectMeeting(organizer, { signal: AbortSignal.abort() }), { name: 'AbortError' })
  assert.equal(reads, 0)
})

test('canceling while an identity reservation is pending releases it without saving a fresh identity', { timeout: 5_000 }, async t => {
  const { guestUrl } = await createInvite({ mode: 'open' }, page)
  const requested = Promise.withResolvers()
  const grant = Promise.withResolvers()
  const released = Promise.withResolvers()
  let writes = 0
  useGlobal(t, 'sessionStorage', { getItem: () => null, setItem() { writes++ } })
  useGlobal(t, 'navigator', {
    locks: {
      async request(name, options, callback) {
        assert.equal(options.ifAvailable, true)
        requested.resolve()
        await grant.promise
        await callback({ name })
        released.resolve()
      },
    },
  })
  const controller = new AbortController()
  const connection = connectMeeting(readInvite(guestUrl), { signal: controller.signal })
  await requested.promise
  controller.abort()
  grant.resolve()
  await assert.rejects(connection, { name: 'AbortError' })
  await released.promise
  assert.equal(writes, 0)
})

test('the private discovery identifier depends on the secret and differs from the lobby commitment', async () => {
  const room = newToken(16)
  const credential = await callCredential(room, newToken(16))
  const rendezvous = await privateCallRendezvous(room, credential)
  assert.notEqual(rendezvous, credential.commitment)
  assert.notEqual(rendezvous, credential.id)
  assert.equal(await privateCallRendezvous(room, { id: credential.id, secret: credential.secret }), rendezvous)
  assert.notEqual(await privateCallRendezvous(room, { ...credential, secret: newToken(32) }), rendezvous)
  assert.notEqual(await privateCallRendezvous(newToken(16), credential), rendezvous)
  await assert.rejects(privateCallRendezvous(room, { id: credential.id }))
})
