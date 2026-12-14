import { isToken } from './invite.js'

// A Trystero signaling route over the authenticated lobby. Trystero
// encrypts the offer, answer and candidates and verifies the new connection.
// No media or application data passes through this adapter.
export class CallDiscovery {
  #topics = new Map()
  #peers = new Map()
  #announcement = null
  #send
  #signal
  #startFallback
  #timer
  #fallback = new Promise(resolve => { this.#startFallback = resolve })

  get fallback() { return this.#fallback }

  constructor(signal, send) {
    this.#signal = signal
    this.#send = send
    const stop = () => {
      clearTimeout(this.#timer)
      this.#startFallback?.(false)
      this.#startFallback = null
      this.#send = null
      this.#topics.clear()
      this.#peers.clear()
      this.#announcement = null
    }
    if (signal.aborted) stop()
    else signal.addEventListener('abort', stop, { once: true })
  }

  subscribe(topic, receive) {
    if (!this.#signal.aborted) this.#topics.set(topic, receive)
    return () => this.#topics.delete(topic)
  }

  #useRelays() {
    clearTimeout(this.#timer)
    this.#startFallback?.(!this.#signal.aborted)
    this.#startFallback = null
  }

  sync(peers, connectedUsers) {
    if (this.#signal.aborted) return
    // Older clients need Nostr immediately. A slow or failed direct setup
    // gets the same relay pool without replacing the active call or identity.
    if (this.#startFallback) {
      if (peers.some(peer => !peer.directSetup)) this.#useRelays()
      else if (peers.some(peer => !connectedUsers.has(peer.userId))) {
        this.#timer ??= setTimeout(() => this.#useRelays(), 1200)
      } else {
        clearTimeout(this.#timer)
        this.#timer = null
      }
    }
    // A reconnect gets a new lobby record even if the user or peer ID is unchanged.
    const current = new Set(peers.filter(peer => peer.directSetup))
    for (const peer of this.#peers.keys()) if (!current.has(peer)) this.#peers.delete(peer)
    for (const peer of current) {
      if (this.#peers.has(peer)) continue
      this.#peers.set(peer, null)
      if (this.#announcement) this.#send(peer, this.#announcement)
    }
  }

  publish(topic, payload, { selfTopic, kind }) {
    if (this.#signal.aborted) return
    const packet = { topic, from: selfTopic, payload: typeof payload === 'string' ? payload : JSON.stringify(payload) }
    const announce = kind === 'announce'
    if (announce) this.#announcement = packet
    for (const [peer, inbox] of this.#peers) {
      if (announce || inbox === topic) this.#send(peer, packet)
    }
  }

  receive(peer, packet) {
    if (!this.#peers.has(peer) || !packet || !isToken(packet.from, 32) ||
        typeof packet.payload !== 'string' || packet.payload.length > 128 * 1024) return
    const receive = this.#topics.get(packet.topic)
    if (!receive || this.#topics.has(packet.from)) return
    const inbox = this.#peers.get(peer)
    if (inbox !== packet.from) {
      // Never fan out an individual reply or retarget a live connection.
      if (inbox || [...this.#peers.values()].includes(packet.from)) return
      this.#peers.set(peer, packet.from)
    }
    receive(packet.topic, packet.payload)
  }
}
