import { isToken } from './invite.js'

// This controller exposes only the approved call transport. The lobby stays separate.
export function createActiveCall({ joinCall, notify = () => {}, isAllowedUser = () => false, displayUsers, selfUserId }) {
  let desired = null
  let current = null
  let error = null
  let closed = false
  const opening = new Set()
  const leaving = new Set()

  function leaveRoom(room) {
    try {
      const pending = Promise.resolve(room.leave()).catch(() => {}).finally(() => leaving.delete(pending))
      leaving.add(pending)
    } catch {
      // The call was already detached locally.
    }
  }

  function retire(entry) {
    if (!entry) return
    entry.setup.abort()
    for (const unsubscribe of entry.unsubscribers) if (typeof unsubscribe === 'function') unsubscribe()
    if (entry.room) leaveRoom(entry.room)
  }

  function failStart(entry) {
    if (current !== entry) return
    current = null
    error = 'The active call could not start.'
    retire(entry)
    notify()
  }

  async function verifySelf(entry) {
    try {
      const self = await entry.room.getSelf()
      if (current !== entry) return
      if (!selfUserId || self?.userId !== selfUserId || typeof self.peerId !== 'string' || !self.peerId) {
        throw new Error('Call identity mismatch')
      }
      const peerChanged = () => { if (current === entry && entry.selfPeerId) notify() }
      entry.unsubscribers.push(entry.room.onPeerJoin(peerChanged))
      entry.unsubscribers.push(entry.room.onPeerLeave(peerChanged))
      entry.selfPeerId = self.peerId
    } catch {
      failStart(entry)
      return
    }
    notify()
  }

  function setCredential(credential) {
    if (closed || (!desired && !credential) ||
        (desired && credential && desired.id === credential.id && desired.secret === credential.secret)) return
    const next = credential ? { id: credential.id, secret: credential.secret } : null
    desired = next
    const previous = current
    current = null
    error = null
    retire(previous)
    notify()
    if (!next || closed || desired !== next) return

    const entry = { room: null, selfPeerId: null, unsubscribers: [], setup: new AbortController() }
    current = entry
    try {
      if (typeof joinCall !== 'function' || !isToken(next.id, 16) || !isToken(next.secret, 32)) {
        throw new Error('Active call unavailable')
      }
      const pending = Promise.resolve(joinCall(next, { signal: entry.setup.signal })).then(room => {
        if (current !== entry) {
          leaveRoom(room)
          return
        }
        entry.room = room
        void verifySelf(entry)
      }, () => failStart(entry)).finally(() => opening.delete(pending))
      opening.add(pending)
    } catch {
      failStart(entry)
    }
  }

  function livePeers() {
    return current?.selfPeerId ? current.room.getPeers() : {}
  }

  function allowedPeer(peer, users) {
    return Boolean(peer?.connection && peer.direct !== false && typeof peer.userId === 'string' &&
      peer.userId && peer.userId !== selfUserId && (users ? users.has(peer.userId) : isAllowedUser(peer.userId) === true))
  }

  // One synchronous display pass. Never keep a copy across ticks or use
  // this for granting access, publishing media or sending data.
  function displayPeers() {
    const result = new Map()
    if (!current?.selfPeerId) return result
    const peers = livePeers()
    const users = displayUsers?.()
    for (const [id, peer] of Object.entries(peers)) {
      if (allowedPeer(peer, users)) result.set(id, peer.userId)
    }
    return result
  }

  function userIdFor(peerId) {
    const peers = livePeers()
    if (!Object.hasOwn(peers, peerId)) return null
    const peer = peers[peerId]
    return allowedPeer(peer) ? peer.userId : null
  }

  async function close() {
    if (!closed) {
      closed = true
      desired = null
      const previous = current
      current = null
      error = null
      retire(previous)
      notify()
    }
    await Promise.all(opening)
    await Promise.all(leaving)
  }

  return {
    setCredential,
    displayPeers,
    get room() { return current?.selfPeerId ? current.room : null },
    get selfPeerId() { return current?.selfPeerId ?? null },
    get error() { return error },
    targets: () => Object.entries(livePeers()).filter(([, peer]) => allowedPeer(peer)).map(([peerId]) => peerId),
    canShare: peerId => userIdFor(peerId) !== null,
    peerIdFor(userId) {
      return Object.entries(livePeers()).find(([, peer]) => peer?.userId === userId && allowedPeer(peer))?.[0] ?? null
    },
    userIdFor,
    close,
  }
}
