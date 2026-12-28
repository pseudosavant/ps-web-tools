import { isToken, newToken } from './invite.js'
import { createAudioRecording } from './recording-audio.js'

const receiptLifetime = 16000
function expired({ sent, seen }, time) {
  return Number.isFinite(sent) && time - (Number.isFinite(seen) ? seen : sent) >= receiptLifetime
}

function renew(receipt) {
  // Keep accepting a stop in flight, but never a delayed delivery receipt.
  receipt.previous = receipt.id
  receipt.id = newToken()
  receipt.sent = receipt.seen = -Infinity
}

// Start immediately. A delivery receipt is automatic and scoped to one admitted
// connection. Never include a remote mic whose app cannot display the notice.
export function createRecordingSession({ openRoom, getState, getMedia, send, changed, finished,
  create = createAudioRecording, now = () => performance.now() }) {
  let owner, guest, closed = false
  const ended = new Map()
  const eligible = person => person && (openRoom || person.isOrganizer)
  const tell = (peer, type, id) => send(peer, { type, id })

  function status() {
    if (owner) return { role: 'owner', phase: owner.ready ? 'live' : 'starting',
      elapsed: owner.audio.elapsed(), excluded: owner.excluded, interrupted: owner.interrupted, storage: owner.audio.storage }
    if (guest) return { role: 'guest', phase: 'live', name: guest.name, id: guest.id }
    return null
  }

  function stop(reason) {
    if (owner) {
      const current = owner
      owner = null
      const result = current.audio.finish()
      for (const [peer, receipt] of current.peers) tell(peer, 'end', receipt.id)
      finished(result, reason)
    } else if (guest) {
      // Losing the recorder's heartbeat only expires our receipt. Sending a
      // stop here would end everyone else's recording on a one-way dropout.
      if (reason !== 'expired') ended.set(guest.user, guest.id)
      if (!reason) tell(guest.peer, 'stop', guest.id)
      guest = null
    }
    changed()
  }

  function sync(state = getState(), media) {
    if (closed || (!owner && !guest)) return
    if (state?.phase !== 'active' || state.sessionId !== (owner ?? guest).sessionId) return stop('closed')
    const time = now()
    const people = state.participants
    if (guest) {
      const person = people.find(p => !p.isSelf && p.connected && p.peerId === guest.peer && p.userId === guest.user)
      if (!eligible(person) || time - guest.seen > 20000) stop('expired')
      return
    }

    if (!eligible(state)) return stop()
    const current = owner
    if (!current.ready) return
    const { peers, audio } = current
    for (const [peer, receipt] of peers) {
      if (!people.some(p => !p.isSelf && p.connected && p.peerId === peer && p.userId === receipt.user)) {
        peers.delete(peer)
        tell(peer, 'end', receipt.id)
      }
    }
    let excluded = false
    const leases = new Map()
    const included = people.filter(person => {
      if (person.isSelf) return true
      if (!person.connected) return false
      const peer = person.peerId
      let receipt = peers.get(peer)
      if (!receipt) {
        receipt = { user: person.userId, id: newToken(), since: time, sent: -Infinity, seen: -Infinity }
        peers.set(peer, receipt)
      } else if (!current.interrupted && expired(receipt, time)) renew(receipt)
      const expires = receipt.seen + receiptLifetime
      const delivered = expires > time
      if (time - receipt.sent >= (delivered ? 4000 : 2000)) {
        receipt.sent = time
        tell(peer, 'live', receipt.id)
      }
      if (delivered) leases.set(peer, expires)
      else if (!current.interrupted && time - receipt.since > 5000) excluded = true
      return delivered
    })
    try { if (!current.interrupted) audio.update(included, media ?? getMedia(), leases) }
    catch { return stop('error') }
    if (current.excluded !== excluded) {
      current.excluded = excluded
      changed()
    }
  }

  function begin(options) {
    const state = getState()
    if (closed || owner || guest || state?.phase !== 'active' || !eligible(state)) return false
    const current = { sessionId: state.sessionId, peers: new Map(), ready: false, excluded: false, interrupted: false }
    current.audio = create(() => { if (owner === current) stop('error') }, {
      ...options,
      onInterruption(interrupted) {
        if (owner !== current || current.interrupted === interrupted) return
        current.interrupted = interrupted
        if (!interrupted) {
          // Require a fresh notice before reconnecting remote audio. An old
          // delivery receipt cannot unlock the new recording interval.
          for (const receipt of current.peers.values()) {
            renew(receipt)
            receipt.since = now()
          }
        }
        sync()
        changed()
      },
    })
    owner = current
    changed()
    current.audio.ready.then(() => {
      if (owner !== current) return
      current.ready = true
      sync()
      if (owner === current) changed()
    }, () => { if (owner === current) stop('error') })
    return true
  }

  function receive(packet, peerId) {
    if (closed || !isToken(packet?.id, 16)) return
    const state = getState()
    if (state?.phase !== 'active') return
    const person = state.participants.find(p => !p.isSelf && p.connected && p.peerId === peerId)
    if (!person) return
    const { type, id } = packet
    if (owner && owner.sessionId === state.sessionId) {
      const receipt = owner.peers.get(peerId)
      if (receipt && receipt.user === person.userId && (receipt.id === id || type === 'stop' && receipt.previous === id)) {
        if (type === 'stop') return stop('stopped')
        if (type === 'shown' && receipt.seen < receipt.sent) {
          // A delayed acknowledgment cannot extend the notice lifetime.
          // Timers might not have run since the tab was backgrounded.
          if (!expired(receipt, now())) receipt.seen = receipt.sent
          // The packet was checked against this exact participant snapshot.
          // Reuse it instead of rebuilding the call roster for every reply.
          if (!owner.interrupted) sync(state)
        }
        return
      }
    }
    if (!eligible(person)) return
    if (guest?.id === id && guest.peer === peerId && guest.user === person.userId &&
        guest.sessionId === state.sessionId) {
      if (type === 'end') return stop('ended')
      if (type === 'live') {
        guest.seen = now()
        tell(peerId, 'shown', id)
      }
      return
    }
    if (type !== 'live') return
    if (ended.get(person.userId) === id) return tell(peerId, 'stop', id)
    // A reconnected recorder issues a fresh receipt. An old end packet may
    // have been lost. Show the notice again before acknowledging the new one.
    if (guest?.user === person.userId) ended.set(guest.user, guest.id)
    else if (guest || owner) return tell(peerId, 'stop', id)
    guest = { id, peer: peerId, user: person.userId, sessionId: state.sessionId, name: person.name, seen: now() }
    changed()
    tell(peerId, 'shown', id)
  }

  function resume() {
    if (owner?.interrupted) owner.audio.resume()
  }

  return { status, begin, stop, sync, receive, resume, close() { closed = true; stop('closed') } }
}
