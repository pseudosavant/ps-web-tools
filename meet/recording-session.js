import { isToken, newToken } from './invite.js'
import { createAudioRecording } from './recording-audio.js'

// Consent belongs to one request on one admitted transport. No decisions are
// saved to the invite, local storage, or a later connection with the same name.
export function createRecordingSession({ openRoom, getState, getMedia, send, changed, finished,
  create = createAudioRecording, now = () => performance.now() }) {
  let owner, guest, closed = false
  const requested = new Map()
  const eligible = person => person && (openRoom || person.isOrganizer)
  const others = state => state.participants.filter(person => !person.isSelf)
  const tell = (peer, type, id) => send(peer, { type, id })

  function status() {
    if (owner) return { role: 'owner', phase: owner.phase, elapsed: owner.audio.elapsed(), pending: owner.pending }
    if (guest) return { role: 'guest', phase: guest.phase, name: guest.name }
    return null
  }

  function stop(reason) {
    if (owner) {
      const current = owner
      owner = null
      // Disconnect all sources synchronously, before sending the notification.
      const result = current.audio.finish()
      for (const peer of current.peers.values()) tell(peer.id, 'end', current.id)
      finished(result, reason)
    } else if (guest) {
      tell(guest.peer, 'stop', guest.id)
      guest = null
    }
    changed()
  }

  function sync(state = getState(), media) {
    if (closed || (!owner && !guest)) return
    if (state?.phase !== 'active' || state.sessionId !== (owner ?? guest).sessionId) return stop()
    const time = now()
    if (guest) {
      const person = others(state).find(p => p.connected && p.peerId === guest.peer && p.userId === guest.user)
      if (!eligible(person) || time - guest.seen > 20000) stop()
      return
    }

    if (!eligible(state)) return stop()
    const people = others(state)
    const current = owner
    const { peers, audio } = current
    for (const [user, peer] of peers) {
      if (!people.some(p => p.userId === user && p.connected && p.peerId === peer.id)) {
        peers.delete(user)
        tell(peer.id, 'end', current.id)
      }
    }
    for (const person of people) {
      if (!person.connected || peers.has(person.userId)) continue
      peers.set(person.userId, { id: person.peerId, agreed: false, seen: time, sent: -Infinity })
    }
    const recipients = [...peers.values()]
    if (recipients.some(peer => peer.agreed && time - peer.seen > 16000)) return stop('timeout')
    const pending = people.length - recipients.filter(peer => peer.agreed).length
    const phase = !current.ready || pending ? 'waiting' : 'live'
    const transition = current.phase !== phase || current.pending !== pending
    if (phase === 'waiting') {
      if (current.phase !== 'waiting') current.waitSince = time
      if (time - current.waitSince > 60000) return stop('timeout')
      audio.silence()
    } else {
      try { audio.update(state.participants, media ?? getMedia()) }
      catch { return stop('error') }
    }
    current.pending = pending
    current.phase = phase
    // Keep the remote indicator synchronized. Stop on lost acknowledgments.
    for (const peer of recipients) {
      if (transition || time - peer.sent >= 4000) {
        peer.sent = time
        tell(peer.id, peer.agreed ? phase : 'ask', current.id)
      }
    }
    if (transition) changed()
  }

  function begin() {
    const state = getState()
    if (closed || owner || guest || state?.phase !== 'active' || !eligible(state)) return false
    const current = { sessionId: state.sessionId, id: newToken(), peers: new Map(), ready: false }
    current.audio = create(() => { if (owner === current) stop('error') })
    owner = current
    current.audio.ready.then(() => {
      if (owner !== current) return
      current.ready = true
      sync()
    }, () => { if (owner === current) stop('error') })
    sync()
    return true
  }

  function allow() {
    if (guest?.phase !== 'ask') return
    guest.phase = 'waiting'
    tell(guest.peer, 'yes', guest.id)
    changed()
  }

  function receive(packet, peerId) {
    if (closed || !isToken(packet?.id, 16)) return
    const state = getState()
    if (state?.phase !== 'active') return
    const person = others(state).find(p => p.connected && p.peerId === peerId)
    if (!person) return
    const { type, id } = packet
    if (owner && id === owner.id && owner.sessionId === state.sessionId) {
      const peer = owner.peers.get(person.userId)
      if (peer?.id !== peerId) return
      if (type === 'stop') return stop('declined')
      if (type === 'yes') {
        peer.seen = now()
        if (!peer.agreed) {
          peer.agreed = true
          peer.sent = -Infinity
          sync()
        }
      }
      return
    }
    if (!eligible(person)) return
    if (guest && guest.id === id && guest.peer === peerId && guest.user === person.userId &&
        guest.sessionId === state.sessionId) {
      if (type === 'end') {
        guest = null
        changed()
      } else if (['ask', 'waiting', 'live'].includes(type)) {
        guest.seen = now()
        if (guest.phase === 'ask') return
        tell(peerId, 'yes', id)
        if (type !== 'ask' && guest.phase !== type) {
          guest.phase = type
          changed()
        }
      }
      return
    }
    if (type !== 'ask') return
    const last = requested.get(person.userId)
    if (guest || owner || last?.id === id || now() - last?.time < 2500) return tell(peerId, 'stop', id)
    requested.set(person.userId, { id, time: now() })
    guest = { id, peer: peerId, user: person.userId, sessionId: state.sessionId,
      name: person.name, phase: 'ask', seen: now() }
    changed()
  }

  return { status, begin, stop, allow, sync, receive, close() { closed = true; stop() } }
}
