import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createInvite, importOrganizerKeys, newSigningKeys, newToken, readInvite } from '../invite.js'
import { callCredential } from '../lobby-privacy.js'
import { connectMeeting, prepareLobby, privateCallRendezvous } from '../transport.js'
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

test('preview prepares only the local lobby derivation and can discard it', async t => {
  const invite = readInvite((await createInvite({}, page)).guestUrl)
  const rendezvous = `${invite.roomId}:${invite.mode}:${invite.organizerKey}`
  const prepare = () => prepareRoomKeys(invite.secret, 'ps-web-tools.meeting.lobby.v2', rendezvous)
  let contacts = 0
  class UnexpectedConnection { constructor() { contacts++ } }
  useGlobal(t, 'WebSocket', UnexpectedConnection)
  useGlobal(t, 'RTCPeerConnection', UnexpectedConnection)
  useGlobal(t, 'sessionStorage', { getItem() { contacts++ }, setItem() { contacts++ } })
  const derive = t.mock.method(crypto.subtle, 'deriveBits', async () => new ArrayBuffer(32))
  const discard = prepareLobby(invite)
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
