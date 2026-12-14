import assert from 'node:assert/strict'
import { test } from 'node:test'
import { importVerificationKey, isToken, newSigningKeys, newToken, sign, verify } from '../invite.js'
import { callCredential, lobbySummary, organizerChallenge, readLobbySummary, signLobbyBadges, verifyLobbyBadge } from '../lobby-privacy.js'

test('call credentials commit to the invite, call and fresh secret', async () => {
  const roomId = newToken()
  const id = newToken()
  const credential = await callCredential(roomId, id)
  assert.equal(credential.id, id)
  assert.ok(isToken(credential.secret, 32))
  assert.ok(isToken(credential.commitment, 32))
  assert.deepEqual(await callCredential(roomId, id, credential.secret), credential)
  assert.notEqual((await callCredential(roomId, id)).commitment, credential.commitment)
  assert.notEqual((await callCredential(newToken(), id, credential.secret)).commitment, credential.commitment)
  assert.notEqual((await callCredential(roomId, newToken(), credential.secret)).commitment, credential.commitment)
  await assert.rejects(callCredential(roomId, id, newToken()), TypeError)
})

test('lobby badges bind a member to a redacted signed summary', async () => {
  const owner = await newSigningKeys()
  const member = await newSigningKeys()
  const roomId = newToken()
  const { id, secret, commitment } = await callCredential(roomId, newToken())
  const policy = {
    id, revision: 5, event: newToken(), startedAt: 1234, host: 'owner', admission: 'participants', locked: false,
    commitment, secret, closed: false, members: [['owner', owner.publicToken], ['member', member.publicToken]],
  }
  const summary = lobbySummary(policy)
  assert.deepEqual(Object.keys(summary).sort(), ['admission', 'commitment', 'event', 'host', 'id', 'locked', 'revision', 'startedAt'])
  assert.deepEqual(readLobbySummary(policy), summary)
  assert.equal(readLobbySummary({ ...summary, locked: 'false' }), null)

  const badges = new Map(await signLobbyBadges(owner.privateKey, roomId, policy))
  assert.equal(badges.size, 2)
  const ownerPublic = await importVerificationKey(owner.publicToken)
  const valid = (fields, userId = 'member', publicKey = member.publicToken, room = roomId) =>
    verifyLobbyBadge(ownerPublic, room, fields, userId, publicKey, badges.get('member'))
  assert.equal(await valid(summary), true)
  assert.equal(await valid({ ...summary, revision: summary.revision + 1 }), false)
  assert.equal(await valid({ ...summary, commitment: newToken(32) }), false)
  assert.equal(await valid(summary, 'owner'), false)
  assert.equal(await valid(summary, 'member', owner.publicToken), false)
  assert.equal(await valid(summary, 'member', member.publicToken, newToken()), false)
})

test('an organizer proof is valid for the requesting connection and fresh challenge', async () => {
  const owner = await newSigningKeys()
  const ownerPublic = await importVerificationKey(owner.publicToken)
  const roomId = newToken()
  const challenge = newToken()
  const source = { userId: 'owner', peerId: 'owner-tab' }
  const target = { userId: 'waiting', peerId: 'waiting-tab' }
  const payload = organizerChallenge(roomId, challenge, source, target)
  const signature = await sign(owner.privateKey, payload)
  assert.equal(await verify(ownerPublic, payload, signature), true)
  assert.equal(await verify(ownerPublic, organizerChallenge(roomId, challenge, source, { ...target, peerId: 'new-tab' }), signature), false)
  assert.equal(await verify(ownerPublic, organizerChallenge(roomId, newToken(), source, target), signature), false)
  assert.throws(() => organizerChallenge(roomId, challenge, source, {}), TypeError)
})
