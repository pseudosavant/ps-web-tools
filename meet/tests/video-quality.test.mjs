import assert from 'node:assert/strict'
import test from 'node:test'
import { AdaptiveVideoQuality, profiles } from '../video-quality.js'

const source = { getVideoTracks: () => [{ readyState: 'live' }] }
const camera = { camera: source }
const both = { ...camera, screen: source }
const audience = count => Array.from({ length: count }, () => ({ requests: { camera: 'normal', screen: 'pinned' } }))
const outbound = reason => ({ type: 'outbound-rtp', kind: 'video', qualityLimitationReason: reason })
const healthy = [outbound('none')]

test('only live, requested video counts toward the audience', () => {
  const quality = new AdaptiveVideoQuality()
  const peers = audience(2)
  const [first] = peers
  peers.push({ requests: null }, { requests: { camera: 'off', screen: 'off' } })
  assert.equal(quality.updateAudience(peers.values(), both), false)
  assert.deepEqual(quality.limits(first, 'camera'), profiles.camera.normal)
  assert.deepEqual(quality.limits(first, 'screen'), profiles.screen.pinned)
  assert.equal(quality.limits(peers[2], 'camera'), null)
  assert.equal(quality.limits(peers[3], 'screen'), null)
  assert.equal(quality.limits(first, 'audio'), null)
  peers.push({ requests: { camera: 'off', screen: 'thumbnail' } })
  assert.equal(quality.updateAudience(peers, { ...camera, screen: { getVideoTracks: () => [{ readyState: 'ended' }] } }), false)
  assert.equal(quality.updateAudience(peers, both), true)
  assert.equal(quality.updateAudience(peers, camera), true)
  assert.deepEqual(quality.limits(first, 'camera'), profiles.camera.normal)
})

test('each outgoing copy adds work, screen text stays sharp and manual caps win', () => {
  const quality = new AdaptiveVideoQuality()
  const peers = audience(3)
  const [first, second, third] = peers
  first.requests.camera = 'pinned'
  third.requests.camera = 'thumbnail'
  third.requests.screen = 'off'
  assert.equal(quality.updateAudience(peers, both), true)
  assert.equal(quality.updateAudience(peers, both), false)
  const screen = quality.limits(first, 'screen')
  assert.equal(screen.height, profiles.screen.pinned.height)
  assert.ok(screen.frameRate < profiles.screen.pinned.frameRate)
  const pinned = quality.limits(first, 'camera')
  assert.ok(pinned.height < profiles.camera.pinned.height)
  assert.ok(pinned.bitrate > quality.limits(second, 'camera').bitrate)
  assert.ok(quality.limits(second, 'camera').bitrate > quality.limits(third, 'camera').bitrate)
  third.requests.screen = 'pinned'
  assert.equal(quality.updateAudience(peers, both), true)
  const sixCopies = quality.limits(first, 'camera')
  assert.ok(sixCopies.bitrate < pinned.bitrate)
  assert.deepEqual(quality.limits(first, 'camera', { height: null, frameRate: 60, bitrate: 128 }),
    { ...sixCopies, bitrate: 128 })
  peers.push(...audience(2))
  assert.equal(quality.updateAudience(peers, both), true)
  assert.ok(quality.limits(first, 'camera').bitrate < sixCopies.bitrate)
  const low = { height: 120, frameRate: 1, bitrate: 64 }
  assert.deepEqual(quality.limits(third, 'camera', low), low)
})

test('per-connection pressure needs sustained evidence, then recovers gradually', () => {
  const quality = new AdaptiveVideoQuality()
  const peers = audience(3)
  const [first, second] = peers
  quality.updateAudience(peers, camera)
  const baseline = quality.limits(first, 'camera')
  const loaded = new Map([['video', outbound('cpu')]])
  assert.equal(quality.sample(first, loaded), false)
  assert.equal(quality.sample(first, healthy), false)
  assert.equal(quality.sample(first, loaded), false)
  assert.equal(quality.sample(first, [outbound('bandwidth')]), true)
  const reduced = quality.limits(first, 'camera')
  assert.ok(reduced.bitrate < baseline.bitrate)
  assert.deepEqual(quality.limits(second, 'camera'), baseline)
  for (let i = 0; i < 6; i++) assert.equal(quality.sample(first, []), false)
  for (let i = 0; i < 4; i++) assert.equal(quality.sample(first, healthy), false)
  assert.deepEqual(quality.limits(first, 'camera'), reduced)
  assert.equal(quality.sample(first, healthy), true)
  assert.deepEqual(quality.limits(first, 'camera'), baseline)
})

test('protect audio and heed receiver loss without reacting to unrelated incoming stats', () => {
  const quality = new AdaptiveVideoQuality()
  const peers = audience(4)
  const [first, second] = peers
  quality.updateAudience(peers, camera)
  const baseline = quality.limits(first, 'camera')
  const irrelevant = [
    { type: 'inbound-rtp', kind: 'video', fractionLost: 1 },
    { ...outbound('cpu'), active: false },
    { ...outbound('bandwidth'), kind: 'audio' }
  ]
  for (let i = 0; i < 3; i++) assert.equal(quality.sample(first, irrelevant), false)
  const loss = timestamp => [...healthy, { type: 'remote-inbound-rtp', mediaType: 'video', fractionLost: 0.15, timestamp }]
  assert.equal(quality.sample(first, loss(1000)), false)
  assert.equal(quality.sample(first, loss(1000)), false, 'do not react twice to stale feedback')
  assert.equal(quality.sample(first, loss(2500)), false)
  assert.equal(quality.sample(first, loss(4000)), true)
  assert.equal(quality.sample(second, healthy, true), false)
  assert.equal(quality.sample(second, healthy, true), true)
  assert.ok(quality.limits(first, 'camera').bitrate < baseline.bitrate)
  assert.ok(quality.limits(second, 'camera').bitrate < baseline.bitrate)
  first.requests.camera = 'off'
  quality.updateAudience(peers, camera)
  first.requests.camera = 'normal'
  quality.updateAudience(peers, camera)
  assert.deepEqual(quality.limits(first, 'camera'), baseline)
  quality.updateAudience([second], camera)
  assert.deepEqual(quality.limits(second, 'camera'), profiles.camera.normal)
  assert.equal(quality.sample(second, loss(5500), true), false)
  quality.updateAudience(peers, camera)
  assert.deepEqual(quality.limits(second, 'camera'), baseline)
})
