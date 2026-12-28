import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'

// Expose the pinned bundle's peer constructor only in this in-memory module.
// This runs Trystero's actual negotiation logic without a browser or relays.
const source = await readFile(new URL('../vendor/trystero-0.27.0.js', import.meta.url), 'utf8')
const fixture = Buffer.from(`${source}
export { Mi as createPeer }
export function seedCaches() { xs.set('test', {}); Fo.set('test', {}) }
export function peerCacheSize() { return xs.size + Fo.size }
//# sourceURL=trystero-fixture.js`)
const { createPeer, releasePeerCaches, seedCaches, peerCacheSize } =
  await import(`data:text/javascript;base64,${fixture.toString('base64')}`)

test('the pinned transport releases both peer caches when the final lobby closes', () => {
  seedCaches()
  assert.equal(peerCacheSize(), 2)
  releasePeerCaches()
  releasePeerCaches()
  assert.equal(peerCacheSize(), 0)
})

async function answeringPeer(blockAt) {
  const gate = Promise.withResolvers()
  let paused = false
  function pause(step) {
    if (step !== blockAt) return
    paused = true
    return gate.promise
  }

  class Connection extends EventTarget {
    signalingState = 'stable'
    connectionState = 'new'
    tracks = []
    offers = 0

    createDataChannel() { return { readyState: 'connecting', close() {} } }
    close() { this.connectionState = 'closed' }
    addTrack(track) {
      this.tracks.push(track.kind)
      this.onnegotiationneeded(new Event('negotiationneeded'))
      return { track }
    }
    async setLocalDescription() {
      this.offers++
      this.signalingState = 'have-local-offer'
      this.localDescription = { type: 'offer', sdp: ['application', ...this.tracks].join(' ') }
    }
    async setRemoteDescription(description) {
      this.remoteDescription = description
      // The browser can report stable while Trystero is still processing the answer.
      this.signalingState = 'stable'
      await pause('setRemoteDescription')
    }
    async addIceCandidate() { await pause('addIceCandidate') }
  }

  const peer = createPeer(true, { rtcPolyfill: Connection })
  const signals = []
  assert.equal((await peer.getOffer()).sdp, 'application')
  peer.setHandlers({ signal: signal => signals.push(signal) })
  await peer.signal({ type: 'candidate', sdp: JSON.stringify({ candidate: 'early candidate' }) })
  const answer = peer.signal({ type: 'answer', sdp: 'm=application' })
  await flush()
  assert.equal(paused, true)
  peer.channel.readyState = 'open'
  return {
    peer, signals,
    async finish() {
      gate.resolve()
      await answer
      await flush()
    },
  }
}

for (const step of ['setRemoteDescription', 'addIceCandidate']) {
  test(`media added during ${step} produces one follow-up offer`, async () => {
    const { peer, signals, finish } = await answeringPeer(step)
    peer.addTrack({ kind: 'video' })
    peer.addTrack({ kind: 'audio' })
    await finish()
    assert.equal(peer.connection.offers, 2)
    assert.deepEqual(signals, [{ type: 'offer', sdp: 'application video audio' }])
  })
}

test('data-only peers stay idle until a track needs negotiation', async () => {
  const { peer, signals, finish } = await answeringPeer('addIceCandidate')
  await finish()
  assert.deepEqual(signals, [])
  peer.addTrack({ kind: 'video' })
  await flush()
  assert.deepEqual(signals, [{ type: 'offer', sdp: 'application video' }])
})

test('closing a peer discards a deferred media offer', async () => {
  const { peer, signals, finish } = await answeringPeer('addIceCandidate')
  peer.addTrack({ kind: 'video' })
  peer.destroy()
  await finish()
  assert.equal(peer.connection.offers, 1)
  assert.deepEqual(signals, [])
})
