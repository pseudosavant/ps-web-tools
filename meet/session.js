import { fromToken, importOrganizerKeys, importSigningKey, importVerificationKey, isAdmission, isToken, meetingLabel, newSigningKeys, newToken, sign, verify } from './invite.js'
import { createActiveCall } from './active-call.js'
import { CallDiscovery } from './call-discovery.js'
import { callCredential, lobbySummary, organizerChallenge, readLobbySummary, signLobbyBadges, verifyLobbyBadge } from './lobby-privacy.js'

const protocolVersion = 2
const controlLimit = 256 * 1024
const reconnectWindow = 90_000
const discoveryRetries = [4000, 12000, 20000, 32000]
const closedCalls = new Set()
const peerName = (value, fallback = 'Guest') => meetingLabel(value, 40, fallback)
const isUserId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value)
const isPoint = value => isToken(value, 65) && fromToken(value)[0] === 4
const isVersion = value => Number.isSafeInteger(value) && value >= 0
const isStartTime = value => isVersion(value) && value <= 8_640_000_000_000_000
const order = (a, b) => a < b ? -1 : a > b ? 1 : 0
const callKey = (room, session) => `${room}/${session}`

function rememberClose(room, session) {
  closedCalls.add(callKey(room, session))
  if (closedCalls.size > 64) closedCalls.delete(closedCalls.values().next().value)
}

function readPolicy(value) {
  if (!value || !isToken(value.id, 16) || !isVersion(value.revision) || !isToken(value.event, 16) || !isStartTime(value.startedAt) ||
      !isUserId(value.host) || !isAdmission(value.admission) || typeof value.locked !== 'boolean' || typeof value.closed !== 'boolean' ||
      !Array.isArray(value.members) || !Array.isArray(value.excluded) || !Array.isArray(value.badges) ||
      !isToken(value.commitment, 32) || !isToken(value.signature, 64)) return null
  const members = new Map()
  for (const entry of value.members) {
    if (!Array.isArray(entry) || entry.length !== 2 || !isUserId(entry[0]) || !isPoint(entry[1]) || members.has(entry[0])) return null
    members.set(entry[0], entry[1])
  }
  const excluded = new Set(value.excluded)
  if (!members.has(value.host) || excluded.size !== value.excluded.length || value.excluded.some(id => !isUserId(id) || members.has(id))) return null
  const badges = new Map()
  for (const entry of value.badges) {
    if (!Array.isArray(entry) || entry.length !== 2 || !members.has(entry[0]) || badges.has(entry[0]) || !isToken(entry[1], 64)) return null
    badges.set(entry[0], entry[1])
  }
  if (badges.size !== members.size) return null
  const { id, revision, event, startedAt, host, admission, locked, closed, commitment, signature } = value
  return { id, revision, event, startedAt, host, admission, locked, closed, commitment,
    members: [...members], excluded: [...excluded], badges: [...badges], signature }
}

// The organizer's signed policy establishes the call nonce and all admission authority.
// A new revision carries the current members and invalidates grants from earlier policies.
const policyPayload = (roomId, p) => JSON.stringify([
  'meeting-policy/2', roomId, p.id, p.revision, p.event, p.startedAt, p.host, p.admission, p.locked, p.closed,
  p.commitment, p.members, p.excluded, p.badges,
])

const grantPayload = (roomId, p, issuer, member, key) => JSON.stringify([
  'meeting-grant/2', roomId, p.id, p.revision, p.event, p.commitment, issuer, member, key,
])

const terminalPayload = (roomId, message) => JSON.stringify([
  'meeting-terminal/2', roomId, message.type, message.id, message.revision, message.event, message.userId,
])

function userHold(storage, name) {
  try { return JSON.parse(storage?.getItem(name) ?? 'null') } catch { return null }
}

async function delegationKey(storage, name) {
  const old = userHold(storage, name)
  if (isPoint(old?.publicToken) && isToken(old?.privateToken, 32)) {
    try {
      return { publicToken: old.publicToken, privateKey: await importSigningKey(old.publicToken, old.privateToken) }
    } catch { /* Use a fresh key if browser storage no longer has a valid pair. */ }
  }
  const key = await newSigningKeys()
  try { storage?.setItem(name, JSON.stringify({ publicToken: key.publicToken, privateToken: key.privateToken })) } catch { /* The active tab keeps its key. */ }
  return key
}

/**
 * Trystero derives its handshake protection from the full invite secret. Its
 * action context supplies the authenticated peer and user IDs. App admission is
 * a second layer. Media, chat and files use the independently authenticated call room.
 */
export async function createSession(room, invite, {
  name, onChange = () => {}, onNotice = () => {}, storage = browserStorage(), startupDelay = 1_100, organizerKeys, joinCall,
  rediscover,
} = {}) {
  const self = await room.getSelf()
  if (!isUserId(self?.userId) || !isUserId(self?.peerId)) throw new Error('The browser did not initialize a meeting identity.')
  let myName = peerName(name, invite.isOrganizer ? 'Organizer' : 'Guest')
  const controlled = invite.mode === 'controlled'
  const { ownerPublic, ownerPrivate } = organizerKeys ?? await importOrganizerKeys(invite)
  const storageKey = `meeting-grants/${invite.roomId}/${self.userId}`
  const key = controlled ? await delegationKey(storage, storageKey) : null
  const control = room.makeAction('ps-meet-control-v2')
  const peers = new Map()
  const members = new Map()
  const muted = new Map()
  const seeking = new Map()
  const rejected = new Set()
  const claimedSessions = new Set()
  const stopListening = []
  let phase = controlled && !ownerPrivate ? 'waiting' : 'discovering'
  let policy = null
  let lobby = null
  let credential = null
  let discovery = null
  let openSession = null
  let started = null
  let stopped = false
  let openProvisional = false
  let announcedSession = false
  let selfMuteRevision = 0
  let queue = Promise.resolve()
  let startupTimer
  let retryTimer
  let quickRetry = false
  let resolveClosed
  const closed = new Promise(resolve => { resolveClosed = resolve })

  const sessionId = () => (phase === 'waiting' ? lobby?.id : null) ?? policy?.id ?? openSession?.id ?? null
  const selfOrganizer = () => Boolean(ownerPrivate && policy?.host === self.userId && phase === 'active')
  const canApprove = () => phase === 'active' && controlled && !policy.locked && members.get(self.userId)?.key === key.publicToken &&
    (selfOrganizer() || policy.admission === 'participants')
  function isCurrentPeer(peer, transports = room.getPeers()) {
    if (!peer?.connected || peer.departed || peers.get(peer.peerId) !== peer) return false
    const transport = transports[peer.peerId]
    return transport?.userId === peer.userId && transport.direct !== false && transport.connection === peer.connection
  }

  const shareable = (peer, transports) => phase === 'active' && Boolean(
    peer?.ready && peer.ready === (policy?.event ?? openSession?.id) && (!controlled || members.has(peer.userId)) &&
    isCurrentPeer(peer, transports))
  const canShare = peerId => shareable(peers.get(peerId))
  const targets = (transports = room.getPeers()) => [...peers.values()]
    .filter(peer => shareable(peer, transports)).map(peer => peer.peerId)
  const knownPeers = (transports = room.getPeers()) => [...peers.values()].filter(peer => isCurrentPeer(peer, transports))
  const liveMembers = transports => policy ? knownPeers(transports)
    .filter(peer => !peer.left && peer.ready === policy.event && members.has(peer.userId)) : []
  function syncDiscovery(transports = room.getPeers()) {
    if (!discovery) return
    const connected = new Set()
    for (const peer of Object.values(activeCall.room?.getPeers() ?? {})) {
      if (peer.connection && peer.direct !== false) connected.add(peer.userId)
    }
    discovery.sync([...peers.values()].filter(peer => shareable(peer, transports)), connected)
  }

  const activeCall = createActiveCall({
    joinCall: joinCall && ((call, { signal }) => {
      discovery = new CallDiscovery(signal, (peer, packet) => {
        if (!signal.aborted && sessionId() === call.id && peer.directSetup && shareable(peer)) {
          void send(peer, { type: 'call-signal', echo: peer.remoteChallenge, sessionId: call.id, packet })
        }
      })
      syncDiscovery()
      return joinCall(call, { signal, discovery })
    }),
    notify: () => { if (!stopped) changed() }, selfUserId: self.userId,
    isAllowedUser(userId) {
      const transports = room.getPeers()
      for (const peer of peers.values()) if (peer.userId === userId && shareable(peer, transports)) return true
      return false
    },
    displayUsers() {
      const transports = room.getPeers()
      const users = new Set()
      for (const peer of peers.values()) if (shareable(peer, transports)) users.add(peer.userId)
      return users
    },
  })

  function useCredential(next) {
    credential = next
    activeCall.setCredential(phase === 'active' ? credential : null)
  }

  function waitingReason(transports) {
    if (phase !== 'waiting') return null
    const status = lobby ?? policy
    if (!status) return 'organizer'
    const present = knownPeers(transports).filter(peer => !peer.left &&
      (peer.lobbyEvent === status.event || peer.ready === status.event))
    if (!present.length) return 'organizer'
    if (status.locked) return 'locked'
    return status.admission === 'organizer' && !present.some(peer => peer.userId === status.host) ? 'organizer' : 'approval'
  }

  function row(peer, transports) {
    return {
      peerId: peer.peerId, userId: peer.userId, name: peer.name,
      isSelf: peer.peerId === self.peerId, isOrganizer: policy?.host === peer.userId,
      connected: peer.peerId === self.peerId || shareable(peer, transports),
      muted: muted.has(peer.userId), mutedBy: muted.get(peer.userId) ?? null,
    }
  }

  function state(transports = room.getPeers()) {
    const people = new Map()
    if (phase === 'active') {
      people.set(self.userId, row({ ...self, name: myName }, transports))
      for (const peer of peers.values()) {
        if (!peer.admitted || peer.left || (controlled && !members.has(peer.userId))) continue
        const current = people.get(peer.userId)
        if (!current || (!current.connected && shareable(peer, transports))) people.set(peer.userId, row(peer, transports))
      }
    }
    const waiting = new Map()
    if (canApprove() && policy.admission !== 'automatic') {
      for (const peer of peers.values()) {
        if (peer.remoteChallenge && peer.requestedName === policy.event && isCurrentPeer(peer, transports) && !members.has(peer.userId) &&
            !policy.excluded.includes(peer.userId) && !rejected.has(peer.userId)) {
          waiting.set(peer.userId, { peerId: peer.peerId, userId: peer.userId, name: peer.name })
        }
      }
    }
    return {
      phase, sessionId: sessionId(), selfPeerId: self.peerId, selfUserId: self.userId,
      isOrganizer: selfOrganizer(), canApprove: canApprove(), startedAt: started,
      admission: policy?.admission ?? lobby?.admission ?? invite.admission, locked: policy?.locked ?? lobby?.locked ?? false,
      waitingReason: waitingReason(transports),
      participants: [...people.values()], waiting: [...waiting.values()],
      selfMuted: muted.has(self.userId), selfMutedBy: muted.get(self.userId) ?? null,
    }
  }

  function changed() {
    const transports = room.getPeers()
    syncDiscovery(transports)
    onChange(state(transports))
  }
  function notice(type, peer) { onNotice({ type, name: peer?.name, peerId: peer?.peerId }) }

  function enqueue(task) {
    const run = queue.then(() => { if (!stopped) return task() })
    queue = run.catch(() => {})
    return run
  }

  async function send(peer, message) {
    if (!isCurrentPeer(peer)) return false
    try {
      await control.send({ v: protocolVersion, ...message }, { target: peer.peerId })
      return true
    } catch { return false }
  }

  // Don't let a stuck data channel hold the session queue or prevent
  // teardown. Leave the transport itself to the normal cleanup path.
  async function sendAll(message, list = knownPeers()) {
    if (!list.length) return
    let timer
    try {
      await Promise.race([Promise.all(list.map(peer => send(peer, message))),
        new Promise(resolve => { timer = setTimeout(resolve, 2000) })])
    } finally { clearTimeout(timer) }
  }

  function hello(peer, requestReply = false) {
    return send(peer, {
      type: 'hello', challenge: peer.challenge, directSetup: true,
      ...(requestReply ? { requestReply: true } : {}),
      ...(controlled ? { key: key.publicToken } : { name: myName }),
    })
  }

  function peerJoined({ peerId, userId }, transport = room.getPeers()[peerId]) {
    if (!isUserId(peerId) || !isUserId(userId) || userId === self.userId) return
    if (!transport?.connection || transport.direct === false || transport.userId !== userId) return
    const old = peers.get(peerId)
    if (old?.connected && old.connection === transport.connection && old.userId === userId) return
    const other = [...peers.values()].find(peer => peer.userId === userId && peer.admitted)
    const peer = {
      peerId, userId, connection: transport.connection, connected: true, name: other?.name ?? 'Guest', admitted: Boolean(other),
      challenge: newToken(), remoteChallenge: null, key: null, ready: null, sent: null, left: Boolean(other?.left),
      muteRevision: -1, lastSession: other?.lastSession ?? null, ownerVerified: false,
      ownerProof: null, lobbyEvent: null, namedEvent: null, requestedName: null,
    }
    rejected.delete(userId)
    for (const [id, candidate] of peers) if (candidate.userId === userId && !candidate.connected) peers.delete(id)
    peers.set(peerId, peer)
    seeking.delete(userId)
    void hello(peer)
    retrySoon()
    if (old?.ready) changed()
  }

  function peerLeft({ peerId }) {
    const peer = peers.get(peerId)
    if (!peer?.connected) return
    // Only announce a departure on an explicit leave. A transport can recover.
    peer.connected = false
    peer.ready = null
    peer.connection = null
    peer.disconnectedAt = Date.now()
    if (!peer.admitted) peers.delete(peerId)
    changed()
  }

  function markPresent(peer, event, message) {
    if (isVersion(message.muteRevision) && message.muteRevision > peer.muteRevision) {
      peer.muteRevision = message.muteRevision
      if (message.mutedBy) muted.set(peer.userId, peerName(message.mutedBy))
      else if (message.muteRevision > 0) muted.delete(peer.userId)
    }
    peer.retryRevision = 0
    if (peer.ready === event) return
    const seen = peer.admitted || [...peers.values()].some(entry => entry !== peer && entry.userId === peer.userId && entry.admitted)
    const wasPresent = [...peers.values()].some(entry => entry !== peer && entry.userId === peer.userId && canShare(entry.peerId))
    peer.ready = event
    peer.admitted = true
    if (phase === 'active' && !seen && !wasPresent) notice('joined', peer)
    else if (phase === 'active' && !wasPresent && peer.left && peer.lastSession === event) notice('rejoined', peer)
    peer.left = false
    peer.lastSession = event
  }

  function lobbyAttestation() {
    const proof = members.get(self.userId)?.proof
    if (!proof) return null
    const rootId = proof[0]?.[0] ?? self.userId
    const rootKey = policy.members.find(([userId]) => userId === rootId)?.[1]
    const badge = policy.badges.find(([userId]) => userId === rootId)?.[1]
    if (!rootKey || !badge) return null
    return { summary: lobbySummary(policy), root: [rootId, rootKey, badge], proof }
  }

  function presence(peer) {
    if (phase !== 'active' || !peer.remoteChallenge) return
    const digest = policy?.event ?? openSession.id
    const count = controlled ? 0 : new Set([self.userId, ...targets().map(id => peers.get(id).userId)]).size
    const knownMember = controlled && members.has(peer.userId)
    const audience = !controlled || knownMember ? 'call' : peer.ownerVerified ? 'organizer' : 'lobby'
    const stamp = JSON.stringify([digest, peer.remoteChallenge, audience, audience === 'lobby' ? null : [selfMuteRevision, myName], count])
    if (peer.sent === stamp) return
    let message
    if (audience === 'lobby') {
      const attestation = lobbyAttestation()
      if (!attestation) return
      message = { type: 'lobby', echo: peer.remoteChallenge, ...attestation }
    } else {
      message = { type: 'present', echo: peer.remoteChallenge, name: myName,
        muteRevision: selfMuteRevision, mutedBy: muted.get(self.userId) ?? null }
      if (controlled) {
        message.policy = policy
        message.proof = members.get(self.userId)?.proof ?? []
        if (audience === 'organizer') {
          // Restore a portable organizer only after a fresh proof from this lobby connection.
          message.secret = credential?.secret
          message.roster = [...members].filter(([, member]) => member.proof.length).map(([id, member]) => [id, member.proof])
        }
      } else {
        message.open = { ...openSession, count, established: !openProvisional }
      }
    }
    peer.sent = stamp
    void send(peer, message).then(ok => { if (!ok && peer.sent === stamp) peer.sent = null })
  }

  function announce() { for (const peer of knownPeers()) presence(peer) }

  async function authenticatedPolicy(raw) {
    const candidate = readPolicy(raw)
    if (!candidate) return null
    if (!candidate.closed && closedCalls.has(callKey(invite.roomId, candidate.id))) return null
    if (policy?.event === candidate.event && policy.signature === candidate.signature && policyPayload(invite.roomId, policy) === policyPayload(invite.roomId, candidate)) return policy
    return await verify(ownerPublic, policyPayload(invite.roomId, candidate), candidate.signature) ? candidate : null
  }

  async function certified(candidate, userId, proof) {
    if (!Array.isArray(proof) || candidate.closed || candidate.excluded.includes(userId)) return null
    const authorities = new Map(candidate.members)
    const rooted = authorities.get(userId)
    if (rooted) return { key: rooted, proof: [] }
    if (candidate.locked || !proof.length) return null
    let member
    for (const entry of proof) {
      if (!Array.isArray(entry) || entry.length !== 4) return null
      const [issuer, id, pub, signature] = entry
      if (!authorities.has(issuer) || (candidate.admission === 'organizer' && issuer !== candidate.host) ||
          !isUserId(id) || authorities.has(id) || candidate.excluded.includes(id) || !isPoint(pub)) return null
      const accepted = await verify(await importVerificationKey(authorities.get(issuer)), grantPayload(invite.roomId, candidate, issuer, id, pub), signature)
      if (!accepted) return null
      authorities.set(id, pub)
      member = id
    }
    return member === userId ? { key: authorities.get(userId), proof } : null
  }

  async function authenticatedLobby(peer, message) {
    const summary = readLobbySummary(message.summary)
    if (!summary || !Array.isArray(message.root) || message.root.length !== 3 ||
        closedCalls.has(callKey(invite.roomId, summary.id))) return null
    const [userId, publicKey, badge] = message.root
    if (!await verifyLobbyBadge(ownerPublic, invite.roomId, summary, userId, publicKey, badge)) return null
    const member = await certified({ ...summary, closed: false, members: [[userId, publicKey]], excluded: [] }, peer.userId, message.proof)
    return member && isCurrentPeer(peer) ? summary : null
  }

  function acceptsLobby(summary) {
    if (!lobby) return true
    if (summary.id === lobby.id) return summary.revision > lobby.revision ||
      (summary.revision === lobby.revision && order(summary.event, lobby.event) >= 0)
    const previousApprover = knownPeers().some(peer => peer.lobbyEvent === lobby.event &&
      (lobby.admission === 'participants' || peer.userId === lobby.host))
    return !previousApprover && summary.startedAt >= lobby.startedAt
  }

  // If a newer signed commitment arrives without its grant, immediately
  // retire the old transport. A fresh challenge requests admission again.
  function awaitRotation(summary) {
    phase = 'waiting'
    lobby = lobbySummary(summary)
    policy = null
    started = null
    members.clear()
    seeking.clear()
    for (const peer of peers.values()) {
      peer.ready = null
      peer.sent = null
      peer.decision = null
      peer.retryRevision = 0
      peer.challenge = newToken()
      peer.ownerVerified = false
    }
    useCredential(null)
    for (const peer of knownPeers()) void hello(peer)
    changed()
  }

  async function receiveLobby(peer, message) {
    if (phase === 'active' && policy) {
      const summary = readLobbySummary(message.summary)
      if (summary?.id === policy.id && newerThanCurrent(summary) && summary.commitment !== policy.commitment) {
        if (await authenticatedLobby(peer, message)) awaitRotation(summary)
        return
      }
      if (summary?.id !== policy.id || summary.event !== policy.event || summary.commitment !== policy.commitment ||
          peer.lobbyEvent === policy.event) return
      const member = await certified(policy, peer.userId, message.proof)
      if (!member || !isCurrentPeer(peer)) return
      peer.lobbyEvent = policy.event
      members.set(peer.userId, member)
      // A newly admitted or reloading member can ask for presence after installing its own credential.
      peer.sent = null
      presence(peer)
      changed()
      return
    }
    if (phase !== 'waiting') return
    const summary = await authenticatedLobby(peer, message)
    if (!summary || !acceptsLobby(summary)) return
    const refresh = peer.lobbyEvent !== summary.event
    lobby = summary
    peer.lobbyEvent = summary.event
    sendLobbyName(peer)
    // The peer may have been waiting alongside us before it was admitted.
    // Ask for automatic admission now, even without a route to the host.
    if (refresh && summary.admission === 'automatic' && !summary.locked) void hello(peer)
    changed()
  }

  function sendLobbyName(peer) {
    if (phase === 'waiting' && lobby && peer.lobbyEvent === lobby.event && peer.remoteChallenge &&
        !lobby.locked && lobby.admission !== 'automatic' &&
        (lobby.admission === 'participants' || peer.userId === lobby.host)) {
      const event = lobby.event
      const stamp = `${event}/${peer.remoteChallenge}`
      if (peer.namedEvent === stamp) return
      peer.namedEvent = stamp
      void send(peer, { type: 'lobby-name', echo: peer.remoteChallenge, event, name: myName })
        .then(ok => { if (!ok && peer.namedEvent === stamp) peer.namedEvent = null })
    }
  }

  async function verifiedCredential(candidate, secret) {
    if (credential?.id === candidate.id && credential.commitment === candidate.commitment) return credential
    if (!isToken(secret, 32)) return null
    const next = await callCredential(invite.roomId, candidate.id, secret)
    return next.commitment === candidate.commitment ? next : null
  }

  function newerThanCurrent(candidate) {
    return !policy || candidate.revision > policy.revision ||
      (candidate.revision === policy.revision && order(candidate.event, policy.event) > 0)
  }

  function installPolicy(candidate, nextCredential = null) {
    const switched = policy && candidate.id !== policy.id
    const revision = policy && !switched
    const rotated = revision && policy.commitment !== candidate.commitment
    const roster = new Map(candidate.members)
    const carryReady = new Set()
    if (policy && !switched && phase === 'active' && !candidate.closed && roster.has(self.userId) &&
        roster.get(self.userId) === members.get(self.userId)?.key) {
      const transports = room.getPeers()
      for (const id of targets(transports)) {
        const peer = peers.get(id)
        // A signed revision preserves both sides' permission only on the transport already verified for this call.
        if (roster.has(peer.userId) && roster.get(peer.userId) === members.get(peer.userId)?.key) carryReady.add(id)
      }
    }
    policy = candidate
    lobby = lobbySummary(candidate)
    started = candidate.startedAt
    members.clear()
    seeking.clear()
    rejected.clear()
    for (const [id, pub] of roster) members.set(id, { key: pub, proof: [] })
    for (const peer of peers.values()) {
      peer.ready = carryReady.has(peer.peerId) ? policy.event : null
      // Carrying permission forward does not mean the remote tab has
      // installed the new policy. Its matching presence confirms delivery.
      peer.retryRevision = revision && peer.remoteChallenge ? 3 : 0
      peer.decision = null
      peer.sent = null
      if (switched || policy.excluded.includes(peer.userId)) peer.admitted = false
    }
    if (revision) retrySoon()
    if (switched) {
      muted.clear()
      selfMuteRevision = 0
      for (const peer of peers.values()) peer.muteRevision = -1
    }
    for (const id of policy.excluded) muted.delete(id)
    phase = members.has(self.userId) ? 'active' : 'waiting'
    const current = credential?.id === candidate.id && credential.commitment === candidate.commitment ? credential : null
    useCredential(nextCredential ?? current)
    if (rotated && credential) {
      // Use the usual signed admission and the current connection challenge.
      // Retained peers can forward the rotation across a partial lobby mesh.
      for (const peerId of carryReady) {
        const peer = peers.get(peerId)
        if (peer?.remoteChallenge) void sendAdmission(peer, members.get(peer.userId))
      }
    }
  }

  async function signPolicy(fields) {
    const signed = { ...fields, badges: await signLobbyBadges(ownerPrivate, invite.roomId, fields) }
    return { ...signed, signature: await sign(ownerPrivate, policyPayload(invite.roomId, signed)) }
  }

  async function newPolicy({ host = self.userId, admission = invite.admission, locked = false, omit, closed = false } = {}) {
    const roster = new Map([...members].map(([uid, member]) => [uid, member.key]))
    roster.set(self.userId, key.publicToken)
    if (omit) roster.delete(omit)
    const excluded = new Set(policy?.excluded)
    if (omit) excluded.add(omit)
    excluded.delete(self.userId)
    // Keep the session ID and reusable invite stable. A removed peer's copy
    // of the old secret must not derive the next active discovery topic.
    const nextCredential = credential && !omit ? credential : await callCredential(invite.roomId, credential?.id ?? newToken())
    const fields = {
      id: nextCredential.id, commitment: nextCredential.commitment, revision: policy ? policy.revision + 1 : 0, event: newToken(),
      startedAt: policy?.startedAt ?? Date.now(), host, admission, locked, closed,
      members: [...roster].sort(([a], [b]) => order(a, b)), excluded: [...excluded].sort(order),
    }
    return { policy: await signPolicy(fields), credential: nextCredential }
  }

  async function claimPolicy() {
    if (!ownerPrivate || claimedSessions.has(policy?.id)) return
    if (policy?.host === self.userId && members.get(self.userId)?.key === key.publicToken) {
      claimedSessions.add(policy.id)
      return
    }
    const { policy: next, credential: nextCredential } = await newPolicy({ admission: policy?.admission ?? invite.admission, locked: policy?.locked ?? false })
    claimedSessions.add(next.id)
    installPolicy(next, nextCredential)
    announce()
    changed()
    if (next.admission === 'automatic' && !next.locked) {
      for (const peer of knownPeers()) if (!members.has(peer.userId)) await routeAdmission(peer)
    }
  }

  function sendAdmission(peer, member) {
    return send(peer, { type: 'admit', echo: peer.remoteChallenge, policy, proof: member.proof, secret: credential.secret })
  }

  async function routeAdmission(peer, manual = false) {
    if (phase !== 'active' || !controlled || !credential || !peer?.remoteChallenge || !peer.key ||
        rejected.has(peer.userId) || !isCurrentPeer(peer)) return false
    let member = members.get(peer.userId)
    if (!member) {
      const mayGrant = manual ? canApprove() : policy.admission === 'automatic' && !policy.locked
      const myCertificate = members.get(self.userId)
      if (!mayGrant || policy.excluded.includes(peer.userId) || myCertificate?.key !== key.publicToken) return false
      const grant = [self.userId, peer.userId, peer.key]
      grant.push(await sign(key.privateKey, grantPayload(invite.roomId, policy, ...grant)))
      if (!isCurrentPeer(peer)) return false
      member = { key: peer.key, proof: [...myCertificate.proof, grant] }
      members.set(peer.userId, member)
      void sendAll({ type: 'member', event: policy.event, userId: peer.userId, proof: member.proof }, targets().map(id => peers.get(id)))
    } else if (peer.ready === policy.event) {
      return false
    }
    // A slow recipient must not block unrelated admissions. The same
    // authenticated connection can ask for the grant again with Hello.
    void sendAdmission(peer, member)
    if (manual) retrySoon()
    if (manual || peer.admitted) changed()
    return true
  }

  async function helloReceived(peer, message) {
    if (!isToken(message.challenge, 16) || (controlled && !isPoint(message.key))) return
    const first = !peer.remoteChallenge
    const repeated = peer.remoteChallenge === message.challenge
    if (repeated) {
      // Both sides send an initial Hello and echo the first one they see.
      // Ignore that duplicate. A later retry asks for the missing reply.
      const elapsed = Date.now() - peer.lastHello
      if (elapsed >= 0 && elapsed < 500) return
      peer.sent = peer.namedEvent = null
      if (!announcedSession) peer.ownerProof = null
    }
    peer.lastHello = Date.now()
    if (!first && !repeated) {
      peer.ready = null
      peer.sent = null
      peer.summaryChecks = 0
      changed()
    }
    peer.remoteChallenge = message.challenge
    peer.directSetup = message.directSetup === true
    if (!controlled) peer.name = peerName(message.name)
    peer.key = controlled ? message.key : null
    if (first || message.requestReply === true) void hello(peer)
    if (ownerPrivate && peer.ownerProof !== message.challenge) {
      const challenge = message.challenge
      peer.ownerProof = challenge
      void sign(ownerPrivate, organizerChallenge(invite.roomId, challenge, self, peer))
        .then(signature => !stopped && peer.ownerProof === challenge &&
          send(peer, { type: 'owner', echo: challenge, signature }))
        .then(ok => { if (!ok && peer.ownerProof === challenge) peer.ownerProof = null })
        .catch(() => { if (peer.ownerProof === challenge) peer.ownerProof = null })
    }
    if (controlled) sendLobbyName(peer)
    // Queue the grant before presence so a reloading member can verify it.
    if (controlled) await routeAdmission(peer)
    presence(peer)
    if (first && peer.ready) syncDiscovery()
  }

  async function receiveOrganizer(peer, message) {
    if (peer.ownerVerified || !await verify(ownerPublic, organizerChallenge(invite.roomId, peer.challenge, peer, self), message.signature) ||
        !isCurrentPeer(peer)) return
    peer.ownerVerified = true
    presence(peer)
  }

  function maySwitch(candidate, peer) {
    if (!policy || candidate.id === policy.id) return true
    if (phase === 'waiting' && !liveMembers().length && peer.userId === candidate.host && candidate.startedAt >= policy.startedAt) return true
    // A newly started organizer can join an earlier live call while still alone.
    // Once peers acknowledge a call, keep that call identity even during a partition.
    return phase === 'active' && selfOrganizer() && !announcedSession &&
      (candidate.startedAt < policy.startedAt || (candidate.startedAt === policy.startedAt && order(candidate.id, policy.id) < 0))
  }

  async function controlledPresence(peer, message) {
    const candidate = await authenticatedPolicy(message.policy)
    if (!candidate || candidate.closed || !maySwitch(candidate, peer) ||
        (phase === 'waiting' && !acceptsLobby(lobbySummary(candidate)))) return
    const member = await certified(candidate, peer.userId, message.proof)
    if (!member || !isCurrentPeer(peer)) return
    const fresh = !policy || candidate.id !== policy.id || newerThanCurrent(candidate)
    if (!fresh && policy.event !== candidate.event) return
    if (candidate.excluded.includes(self.userId)) {
      await finish('removed', peer)
      return
    }
    // Only a portable organizer uses a credential offered through presence.
    // Other participants receive it through an admission addressed to their challenge.
    const nextCredential = await verifiedCredential(candidate, ownerPrivate ? message.secret : undefined)
    if (!isCurrentPeer(peer)) return
    if (!nextCredential) {
      if (policy?.id === candidate.id && fresh && candidate.commitment !== policy.commitment) awaitRotation(candidate)
      return
    }
    if (fresh) installPolicy(candidate, nextCredential)
    members.set(peer.userId, member)
    peer.name = peerName(message.name)
    markPresent(peer, policy.event, message)
    if (canShare(peer.peerId)) announcedSession = true
    if (ownerPrivate && !claimedSessions.has(policy.id)) {
      if (Array.isArray(message.roster)) {
        for (const record of message.roster) {
          if (!Array.isArray(record) || record.length !== 2 || !isUserId(record[0]) || members.has(record[0])) continue
          const proof = await certified(policy, record[0], record[1])
          if (proof) members.set(record[0], proof)
        }
      }
      await claimPolicy()
    }
    announce()
    await routeAdmission(peer)
    changed()
  }

  function preferOpenCall(proposal) {
    if (!openSession) return true
    if (proposal.id === openSession.id) return false
    // A call can be down to one person while a guest reloads. Prefer a
    // group over a solo call, and an established call over a provisional
    // proposal. Two equally ranked rooms need the same tie-breaker.
    const incoming = proposal.count >= 2 ? 2 : proposal.established === true ? 1 : 0
    const current = openProvisional ? 0 : targets().length ? 2 : 1
    // Earlier versions cannot signal whether a solo call is established.
    // They can refuse to switch to another solo call once their guest
    // leaves. Join them if we have no other live participants to move.
    if (current < 2 && proposal.established === undefined) return true
    return incoming > current || (incoming === current && order(proposal.id, openSession.id) < 0)
  }

  async function openPresence(peer, message) {
    const proposal = message.open
    if (!proposal || !isToken(proposal.id, 16) || !isToken(proposal.secret, 32) || !isStartTime(proposal.startedAt) ||
        !Number.isSafeInteger(proposal.count) || proposal.count < 1) return
    if (preferOpenCall(proposal)) {
      const nextCredential = await callCredential(invite.roomId, proposal.id, proposal.secret)
      if (!isCurrentPeer(peer)) return
      openSession = { id: proposal.id, startedAt: proposal.startedAt, secret: nextCredential.secret }
      phase = 'active'
      started = proposal.startedAt
      muted.clear()
      selfMuteRevision = 0
      for (const candidate of peers.values()) {
        candidate.ready = null
        candidate.muteRevision = -1
      }
      useCredential(nextCredential)
    }
    if (proposal.id !== openSession?.id) {
      presence(peer)
      return
    }
    if (proposal.secret !== credential?.secret) return
    if (openProvisional) activeCall.setCredential(credential)
    peer.name = peerName(message.name)
    markPresent(peer, openSession.id, message)
    openProvisional = false
    announce()
    changed()
  }

  // A delegation can arrive before there is a direct lobby route to the
  // other person. They have no tile yet, so disconnect recovery cannot see
  // them. Only a verified grant can request a short discovery retry.
  function seek(userId) {
    if (!rediscover || userId === self.userId || knownPeers().some(peer => peer.userId === userId)) return
    seeking.set(userId, { since: Date.now(), step: 0 })
  }

  async function accepted(peer, message) {
    const candidate = await authenticatedPolicy(message.policy)
    if (!candidate || candidate.closed || !maySwitch(candidate, peer) ||
        (phase === 'waiting' && !acceptsLobby(lobbySummary(candidate)))) return
    const given = await certified(candidate, self.userId, message.proof)
    if (!given || !isCurrentPeer(peer)) return
    const nextCredential = await verifiedCredential(candidate, message.secret)
    if (!nextCredential || !isCurrentPeer(peer)) return
    if (!policy || candidate.id !== policy.id || newerThanCurrent(candidate)) installPolicy(candidate, nextCredential)
    if (policy.event !== candidate.event) return
    members.set(self.userId, given)
    const waiting = phase !== 'active'
    phase = 'active'
    useCredential(nextCredential)
    if (waiting) {
      if (candidate.host !== peer.userId) seek(candidate.host)
      notice('admitted', peer)
    }
    announce()
    changed()
  }

  async function finish(next, peer, terminalNotice) {
    const closingId = sessionId()
    if (terminalNotice?.type === 'ended') rememberClose(invite.roomId, terminalNotice.id)
    stopped = true
    phase = next
    policy = null
    lobby = null
    openSession = null
    credential = null
    started = null
    members.clear()
    seeking.clear()
    muted.clear()
    clearTimeout(startupTimer)
    clearTimeout(retryTimer)
    const callClosing = activeCall.close()
    try {
      if (next === 'ended') notice('ended', peer)
      else if (next === 'removed') notice('removed', peer)
      else if (next === 'declined') notice('declined', peer)
      changed()
      for (const stop of stopListening) if (typeof stop === 'function') stop()
      if (terminalNotice) await sendAll(terminalNotice, knownPeers().filter(recipient => recipient !== peer))
      if (next === 'left' && closingId) await sendAll({ type: 'left', sessionId: closingId })
    } finally {
      if (next !== 'disconnected') {
        try { storage?.removeItem(storageKey) } catch { /* Session storage may be unavailable. */ }
      }
      try { await Promise.all([room.leave(), callClosing]) } finally {
        peers.clear()
        resolveClosed()
      }
    }
  }

  async function terminal(type, candidate, userId = null) {
    const message = { type, id: candidate.id, revision: candidate.revision, event: candidate.event, userId }
    return { ...message, signature: await sign(ownerPrivate, terminalPayload(invite.roomId, message)) }
  }

  async function closedOrRemoved(peer, message) {
    const { type, id, revision, event, userId, signature } = message
    if (!isToken(id, 16) || !isVersion(revision) || !isToken(event, 16) ||
        (type === 'ended' ? userId !== null : userId !== self.userId) ||
        !await verify(ownerPublic, terminalPayload(invite.roomId, message), signature)) return
    if (type === 'ended') {
      rememberClose(invite.roomId, id)
      // Some guests can reach another participant but not the organizer.
      // Forward only the authenticated fields, at most once, before leaving.
      if (id === sessionId()) await finish('ended', peer, { type, id, revision, event, userId, signature })
    } else if (id === sessionId() && newerThanCurrent(message)) await finish('removed', peer)
  }

  async function declined(peer, message) {
    if (phase !== 'waiting') return
    const candidate = await authenticatedLobby(peer, message)
    if (!candidate || !acceptsLobby(candidate)) return
    if (candidate.admission === 'organizer' && candidate.host !== peer.userId) return
    if (candidate.admission === 'automatic' || candidate.locked) return
    await finish('declined', peer)
  }

  function participantControl(peer, message) {
    if (!canShare(peer.peerId) || message.sessionId !== sessionId()) return
    if (message.type === 'left') {
      // A late presence cannot undo Leave. A new transport gets its own challenge.
      peer.departed = true
      peer.left = true
      peer.ready = null
      notice('left', peer)
    } else if (message.type === 'unmute') {
      muted.delete(peer.userId)
    } else if (message.type === 'mute' && message.userId !== peer.userId &&
      (message.userId === self.userId || [...peers.values()].some(entry => entry.userId === message.userId && canShare(entry.peerId)))) {
      muted.set(message.userId, peer.name)
      if (message.userId === self.userId) {
        selfMuteRevision++
        notice('muted', peer)
        announce()
      }
    }
    changed()
  }

  async function handleMessage(message, context, connection) {
    if (!message || message.v !== protocolVersion || typeof message.type !== 'string') return
    const peer = peers.get(context.peerId)
    if (!peer || peer.userId !== context.userId || peer.connection !== connection || !isCurrentPeer(peer)) return
    if (message.type === 'hello') return helloReceived(peer, message)
    if (controlled && (message.type === 'ended' || message.type === 'revoked')) return closedOrRemoved(peer, message)
    if (controlled && message.type === 'member' && canShare(peer.peerId) && message.event === policy.event &&
        isUserId(message.userId) && !members.has(message.userId)) {
      const member = await certified(policy, message.userId, message.proof)
      if (member && isCurrentPeer(peer)) {
        members.set(message.userId, member)
        seek(message.userId)
        for (const candidate of knownPeers()) if (candidate.userId === message.userId) presence(candidate)
        changed()
      }
      return
    }
    if (message.type === 'mute' || message.type === 'unmute' || message.type === 'left') return participantControl(peer, message)
    if (message.echo !== peer.challenge) return
    if (message.type === 'call-signal') {
      if (peer.directSetup && message.sessionId === sessionId() && shareable(peer)) discovery?.receive(peer, message.packet)
      return
    }
    if (controlled && message.type === 'owner') return receiveOrganizer(peer, message)
    if (controlled && message.type === 'lobby') return receiveLobby(peer, message)
    if (controlled && message.type === 'lobby-name' && canApprove() && message.event === policy.event &&
        !members.has(peer.userId) && !policy.excluded.includes(peer.userId)) {
      peer.name = peerName(message.name)
      peer.requestedName = message.event
      peer.retryRevision = 0
      changed()
      return
    }
    if (message.type === 'present') {
      if (controlled) return controlledPresence(peer, message)
      return openPresence(peer, message)
    }
    if (controlled && message.type === 'admit') return accepted(peer, message)
    if (controlled && message.type === 'decline') return declined(peer, message)
  }

  function sendDecision(peer, message) {
    peer.decision = { message, retries: 2 }
    retrySoon()
    void send(peer, message)
    return true
  }

  async function revise(changes) {
    if (!selfOrganizer()) return false
    const { policy: next, credential: nextCredential } = await newPolicy({ admission: policy.admission, locked: policy.locked, ...changes })
    const revoked = changes.omit ? await terminal('revoked', next, changes.omit) : null
    installPolicy(next, nextCredential)
    // Stop local media and transfers immediately, even if the remote notice cannot be sent yet.
    changed()
    announce()
    if (revoked) {
      for (const peer of knownPeers()) if (peer.userId === changes.omit) sendDecision(peer, revoked)
    }
    if (policy.admission === 'automatic' && !policy.locked) {
      for (const peer of knownPeers()) await routeAdmission(peer)
    }
    return true
  }

  const controller = {
    get state() { return state() },
    get sessionId() { return sessionId() },
    get activeCall() { return activeCall },
    canShare, targets, closed,
    setAdmission(value) { return enqueue(() => isAdmission(value) && value !== policy?.admission ? revise({ admission: value }) : false) },
    setLocked(value) { return enqueue(() => typeof value === 'boolean' && value !== policy?.locked ? revise({ locked: value }) : false) },
    admit(peerId) { return enqueue(() => canApprove() && peers.has(peerId) ? routeAdmission(peers.get(peerId), true) : false) },
    decline(peerId) {
      return enqueue(() => {
        const peer = peers.get(peerId)
        if (!canApprove() || !peer?.remoteChallenge || !isCurrentPeer(peer) || members.has(peer.userId)) return false
        const attestation = lobbyAttestation()
        if (!attestation) return false
        rejected.add(peer.userId)
        changed()
        return sendDecision(peer, { type: 'decline', echo: peer.remoteChallenge, ...attestation })
      })
    },
    remove(peerId) {
      return enqueue(() => {
        const peer = peers.get(peerId)
        if (!selfOrganizer() || !peer || !members.has(peer.userId)) return false
        return revise({ omit: peer.userId, admission: policy.admission === 'automatic' ? 'organizer' : policy.admission })
      })
    },
    mute(peerId) {
      return enqueue(async () => {
        if (!canShare(peerId)) return false
        const userId = peers.get(peerId).userId
        muted.set(userId, myName)
        changed()
        await sendAll({ type: 'mute', sessionId: sessionId(), userId }, targets().map(id => peers.get(id)))
        return true
      })
    },
    rename(value) {
      return enqueue(() => {
        const next = peerName(value, '')
        if (phase !== 'active' || !next) return false
        if (next !== myName) {
          myName = next
          changed()
          announce()
        }
        return myName
      })
    },
    unmuteSelf() {
      return enqueue(async () => {
        if (phase !== 'active') return false
        muted.delete(self.userId)
        selfMuteRevision++
        changed()
        await sendAll({ type: 'unmute', sessionId: sessionId() }, targets().map(id => peers.get(id)))
        announce()
        return true
      })
    },
    leave() { return enqueue(() => finish('left')) },
    disconnect() { return enqueue(() => finish('disconnected')) },
    end() {
      return enqueue(async () => {
        if (!selfOrganizer()) return false
        await finish('ended', null, await terminal('ended', policy))
        return true
      })
    },
  }

  stopListening.push(
    control.onReceive?.(({ byteLength, peerId }) => byteLength <= controlLimit && peers.has(peerId)),
    control.onMessage((message, context) => {
      const transport = room.getPeers()[context.peerId]
      if (transport?.connection && transport.userId === context.userId) {
        void enqueue(() => handleMessage(message, context, transport.connection)).catch(() => {})
      }
    }),
    room.onPeerJoin(context => { if (!stopped) peerJoined(context) }, { replay: true }),
    room.onPeerLeave(context => { if (!stopped) peerLeft(context) }),
  )
  function refreshTransports(transports) {
    for (const [peerId, entry] of Object.entries(transports)) peerJoined({ peerId, userId: entry.userId }, entry)
  }
  refreshTransports(room.getPeers())

  startupTimer = setTimeout(() => {
    void enqueue(async () => {
      if (controlled && ownerPrivate && !policy) await claimPolicy()
      else if (!controlled && !openSession) {
        const nextCredential = await callCredential(invite.roomId, newToken())
        openSession = { id: nextCredential.id, secret: nextCredential.secret, startedAt: Date.now() }
        openProvisional = startupDelay !== 0
        started = openSession.startedAt
        phase = 'active'
        // A saved link can still find an existing call after the grace period.
        // Avoid deriving keys for a throwaway call until someone echoes our
        // proposal. A freshly created Meet now link has no earlier call.
        if (!openProvisional) useCredential(nextCredential)
        else credential = nextCredential
        announce()
        changed()
      }
    }).catch(() => {})
  }, startupDelay)

  // Coalesce a burst of joins into one early check. Steady-state calls
  // keep the existing two-second transport check and send no heartbeats.
  function retrySoon() {
    if (quickRetry || stopped) return
    quickRetry = true
    clearTimeout(retryTimer)
    retryTimer = setTimeout(retryHello, 800)
  }

  function retryHello() {
    if (stopped) return
    quickRetry = true
    const transports = room.getPeers()
    refreshTransports(transports)
    if (seeking.size) {
      const now = Date.now()
      let due = false
      for (const [id, retry] of seeking) {
        const age = now - retry.since
        if (age > 40000 || age < 0) seeking.delete(id)
        else if (age >= discoveryRetries[retry.step]) {
          due = true
          while (age >= discoveryRetries[retry.step]) retry.step++
          if (retry.step === discoveryRetries.length) seeking.delete(id)
        }
      }
      if (due) rediscover()
    }
    // Keep the tile through short outages. If a tab vanished without
    // sending Leave, retire just its transport record on the existing
    // retry clock. Admission, exclusions and mute state live separately.
    if (globalThis.navigator?.onLine !== false) {
      const cutoff = Date.now() - reconnectWindow
      let removed = false
      for (const [id, peer] of peers) {
        if (!peer.connected && peer.disconnectedAt <= cutoff) {
          peers.delete(id)
          if (!peer.left) removed = true
        }
      }
      if (removed) changed()
    }
    for (const peer of knownPeers(transports)) {
      if (peer.decision) {
        const { message } = peer.decision
        if (peer.decision.retries > 0 && (!message.echo || message.echo === peer.remoteChallenge)) {
          peer.decision.retries--
          void send(peer, message)
        }
        continue
      }
      const revision = peer.retryRevision > 0
      if (revision) {
        peer.retryRevision--
        peer.sent = null
        presence(peer)
      }
      if (shareable(peer, transports)) {
        if (revision || !peer.remoteChallenge) void hello(peer, !peer.remoteChallenge)
        if (!peer.sent) presence(peer)
        continue
      }
      // Once the guest and approver have exchanged the request, wait for
      // a decision. If a grant goes missing, the approver requests a new
      // Hello. Every credential goes through the usual admission checks.
      const member = controlled && phase === 'active' && members.has(peer.userId)
      if (peer.remoteChallenge && controlled && !member) {
        if (phase === 'waiting') {
          if (lobby && peer.lobbyEvent === lobby.event && (lobby.locked || lobby.admission !== 'automatic')) continue
          // Two waiting guests cannot approve each other. After three
          // unanswered checks, poll less often until a signed status arrives.
          if (!peer.lobbyEvent) {
            peer.summaryChecks = (peer.summaryChecks ?? 0) + 1
            if (peer.summaryChecks > 3 && peer.summaryChecks % 5) continue
          }
        }
        if (phase === 'active' && (peer.requestedName === policy.event || rejected.has(peer.userId) ||
            (peer.sent && (policy.locked || (policy.admission !== 'automatic' && !canApprove()))))) continue
      }
      // When restoring the private link, a participant without approval
      // rights cannot grant access. Its reply lets us repeat a lost proof.
      void hello(peer, !peer.remoteChallenge || member || (ownerPrivate && !announcedSession))
    }
    quickRetry = false
    retryTimer = setTimeout(retryHello, 2_000)
  }
  retryTimer ??= setTimeout(retryHello, 2_000)
  changed()
  return controller
}

function browserStorage() {
  try { return globalThis.sessionStorage } catch { return null }
}
