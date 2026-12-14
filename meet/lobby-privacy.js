import { fromToken, isAdmission, isToken, newToken, sign, toToken, verify } from './invite.js'

const encoder = new TextEncoder()
const isIdentity = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value)
const isPublicKey = value => isToken(value, 65) && fromToken(value)[0] === 4

export async function callCredential(roomId, id, secret = newToken(32)) {
  if (!isToken(roomId, 16) || !isToken(id, 16) || !isToken(secret, 32)) {
    throw new TypeError('Invalid call credential')
  }
  const transcript = JSON.stringify(['meeting-call-credential/2', roomId, id, secret])
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(transcript))
  return { id, secret, commitment: toToken(new Uint8Array(digest)) }
}

export function lobbySummary(policy) {
  const { id, revision, event, startedAt, host, admission, locked, commitment } = policy
  return { id, revision, event, startedAt, host, admission, locked, commitment }
}

export function readLobbySummary(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const summary = lobbySummary(raw)
  const { id, revision, event, startedAt, host, admission, locked, commitment } = summary
  return isToken(id, 16) && Number.isSafeInteger(revision) && revision >= 0 && isToken(event, 16) &&
    Number.isSafeInteger(startedAt) && startedAt >= 0 && startedAt <= 8_640_000_000_000_000 &&
    isIdentity(host) && isAdmission(admission) && typeof locked === 'boolean' && isToken(commitment, 32)
    ? summary : null
}

function lobbyBadgePayload(roomId, summary, userId, publicKey) {
  const { id, revision, event, startedAt, host, admission, locked, commitment } = summary
  return JSON.stringify([
    'meeting-lobby-badge/2', roomId, id, revision, event, startedAt, host, admission, locked, commitment,
    userId, publicKey,
  ])
}

export async function signLobbyBadges(ownerPrivate, roomId, policy) {
  const summary = readLobbySummary(policy)
  if (!isToken(roomId, 16) || !summary || !Array.isArray(policy.members)) {
    throw new TypeError('Invalid lobby policy')
  }
  return Promise.all(policy.members.map(async ([userId, publicKey]) => {
    if (!isIdentity(userId) || !isPublicKey(publicKey)) throw new TypeError('Invalid lobby member')
    return [userId, await sign(ownerPrivate, lobbyBadgePayload(roomId, summary, userId, publicKey))]
  }))
}

export async function verifyLobbyBadge(ownerPublic, roomId, summary, userId, publicKey, signature) {
  const fields = readLobbySummary(summary)
  if (!isToken(roomId, 16) || !fields || !isIdentity(userId) || !isPublicKey(publicKey) || !isToken(signature, 64)) return false
  try {
    return await verify(ownerPublic, lobbyBadgePayload(roomId, fields, userId, publicKey), signature)
  } catch {
    return false
  }
}

export function organizerChallenge(roomId, challenge, source, target) {
  if (!isToken(roomId, 16) || !isToken(challenge, 16) ||
      !isIdentity(source?.userId) || !isIdentity(source?.peerId) ||
      !isIdentity(target?.userId) || !isIdentity(target?.peerId)) {
    throw new TypeError('Invalid organizer challenge')
  }
  return JSON.stringify([
    'meeting-lobby-organizer/2', roomId, challenge, source.userId, source.peerId, target.userId, target.peerId,
  ])
}
