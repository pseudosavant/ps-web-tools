import assert from 'node:assert/strict'
import test from 'node:test'
import { AdaptiveVideoQuality, galleryDemand, processingHeight, profiles } from '../video-quality.js'

const source = { getVideoTracks: () => [{ readyState: 'live' }] }
const camera = { camera: source }
const both = { ...camera, screen: source }
const audience = count => Array.from({ length: count }, () => ({ requests: { camera: 'normal', screen: 'pinned' } }))
const outbound = reason => ({ type: 'outbound-rtp', kind: 'video', qualityLimitationReason: reason })
const healthy = [outbound('none')]

test('Data saver only lowers ceilings, including tiny galleries and manual mobile limits', () => {
  for (const mobile of [false, true]) for (const count of [1, 3, 5, 7]) {
    const quality = new AdaptiveVideoQuality({ mobile })
    const peers = audience(count)
    const [viewer] = peers
    quality.updateAudience(peers, both)
    for (const kind of ['camera', 'screen']) for (const request of Object.keys(profiles[kind])) {
      viewer.requests[kind] = request
      quality.dataSaver = false
      const before = quality.limits(viewer, kind)
      quality.dataSaver = true
      const cap = quality.limits(viewer, kind)
      assert.equal(cap.height, kind === 'screen' ? before.height : Math.min(360, before.height))
      assert.equal(cap.frameRate, Math.min(before.frameRate, kind === 'screen' ? 10 : 15))
      assert.equal(cap.bitrate, Math.min(before.bitrate, kind === 'screen' ? 1500 : 500))
      const low = { height: 120, frameRate: 1, bitrate: 64 }
      assert.deepEqual(quality.limits(viewer, kind, low), low)
      quality.dataSaver = false
      assert.deepEqual(quality.limits(viewer, kind), before)
    }
  }
})

test('a repeated stats snapshot cannot throttle or restore video on its own', () => {
  const quality = new AdaptiveVideoQuality()
  const peers = audience(3)
  const [peer] = peers
  quality.updateAudience(peers, both)
  const poll = (timestamp, reason) => quality.sample(peer, [
    { ...outbound('none'), timestamp }, { ...outbound(reason), timestamp }
  ])
  for (let i = 0; i < 5; i++) assert.equal(poll(1000, 'cpu'), false)
  assert.equal(poll(2500, 'cpu'), false)
  assert.equal(poll(4000, 'cpu'), true, 'both streams sampled at the same time still count')
  for (let i = 0; i < 7; i++) assert.equal(poll(5500, 'none'), false)
  for (let i = 1; i <= 5; i++) assert.equal(poll(5500 + 1500 * i, 'none'), i === 5)
})

test('persistent audio problems step down further for that viewer and recover in two stages', () => {
  const quality = new AdaptiveVideoQuality()
  const viewers = audience(3)
  const [peer, other] = viewers
  quality.updateAudience(viewers, both)
  const before = quality.limits(peer, 'camera')
  const tick = stressed => quality.sample(peer, healthy, stressed)
  assert.equal(tick(true), false)
  assert.equal(tick(true), true)
  const reduced = quality.limits(peer, 'camera')
  const screen = quality.limits(peer, 'screen')
  assert.equal(tick(true), false)
  assert.equal(tick(false), false)
  assert.equal(tick(true), false)
  assert.equal(tick(true), true)
  assert.ok(quality.limits(peer, 'camera').bitrate < reduced.bitrate)
  assert.equal(quality.limits(peer, 'screen').height, screen.height)
  assert.ok(quality.limits(peer, 'screen').frameRate < screen.frameRate)
  assert.deepEqual(quality.limits(other, 'camera'), before)
  for (let i = 0; i < 7; i++) assert.equal(quality.sample(peer, []), false)
  for (const expected of [reduced, before]) {
    for (let i = 0; i < 4; i++) assert.equal(tick(false), false)
    assert.equal(tick(false), true)
    assert.deepEqual(quality.limits(peer, 'camera'), expected)
  }
})

test('no profile permits more than 30 fps, including explicit settings in a small call', () => {
  const quality = new AdaptiveVideoQuality()
  const [viewer] = audience(1)
  quality.updateAudience([viewer], both)
  for (const kind of ['camera', 'screen']) {
    for (const request of Object.keys(profiles[kind])) {
      viewer.requests[kind] = request
      assert.ok(quality.limits(viewer, kind).frameRate <= 30)
      assert.ok(quality.limits(viewer, kind, { frameRate: 60 }).frameRate <= 30)
      assert.equal(quality.limits(viewer, kind, { frameRate: 5 }).frameRate, 5)
    }
  }
})

test('mobile cameras keep conservative defaults and a pinned view can still use full HD', () => {
  const quality = new AdaptiveVideoQuality({ mobile: true })
  const [viewer] = audience(1)
  quality.updateAudience([viewer], camera)
  assert.deepEqual(quality.limits(viewer, 'camera'), { height: 480, frameRate: 24, bitrate: 800 })
  viewer.requests.camera = 'pinned'
  assert.deepEqual(quality.limits(viewer, 'camera'), { height: 1080, frameRate: 30, bitrate: 2400 })
  assert.deepEqual(quality.limits(viewer, 'screen'), profiles.screen.pinned)
})

test('three to five desktop copies use an intermediate budget and six keep their existing group limit', () => {
  const quality = new AdaptiveVideoQuality()
  const peers = audience(5)
  const [normal, pinned, compact] = peers
  pinned.requests.camera = 'pinned'
  compact.requests.compactCamera = true
  quality.updateAudience(peers, camera)
  const high = { height: 1440, frameRate: 60, bitrate: 5000 }
  assert.deepEqual(quality.limits(normal, 'camera', high), { height: 720, frameRate: 24, bitrate: 1200 })
  assert.deepEqual(quality.limits(pinned, 'camera', high), { height: 900, frameRate: 24, bitrate: 1800 })
  assert.deepEqual(quality.limits(compact, 'camera', high), { height: 360, frameRate: 19, bitrate: 533 })
  for (const viewer of [normal, pinned]) {
    quality.sample(viewer, [outbound('cpu')])
    quality.sample(viewer, [outbound('cpu')])
  }
  assert.deepEqual(quality.limits(normal, 'camera'), { height: 540, frameRate: 19, bitrate: 800 })
  assert.deepEqual(quality.limits(pinned, 'camera'), { height: 676, frameRate: 19, bitrate: 1200 })
  peers.push(...audience(1))
  quality.updateAudience(peers, camera)
  assert.deepEqual(quality.limits(peers[5], 'camera', high), { height: 240, frameRate: 16, bitrate: 360 })
})

test('grid requests use the final tile size and leave pairs and larger groups alone', () => {
  assert.equal(galleryDemand(2, 412, 200), 'normal')
  assert.equal(galleryDemand(2, 800, 312), 'normal')
  assert.equal(galleryDemand(3, 800, 312), 'large')
  assert.equal(galleryDemand(3, 800, 330), 'large')
  assert.equal(galleryDemand(3, 800, 331), 'normal')
  assert.equal(galleryDemand(3, 800, 312, 1.25), 'normal')
  assert.equal(galleryDemand(3, 680, 312), 'thumbnail')
  assert.equal(galleryDemand(3, 800, 169), 'normal')
  assert.equal(galleryDemand(4, 800, 240), 'medium')
  assert.equal(galleryDemand(4, 800, 312), 'medium')
  assert.equal(galleryDemand(4, 800, 312, 2), 'large')
  assert.equal(galleryDemand(4, 1260, 314), 'large')
  assert.equal(galleryDemand(4, 1260, 314, 2), 'normal')
  assert.equal(galleryDemand(4, 2056, 520), 'normal')
  assert.equal(galleryDemand(5, 412, 205), 'thumbnail')
  assert.equal(galleryDemand(6, 800, 227), 'thumbnail')
  assert.equal(galleryDemand(8, 1280, 240), 'thumbnail')
})

test('three-person camera processing waits for both small galleries and expands for one pin', () => {
  const quality = new AdaptiveVideoQuality()
  const peers = new Set(audience(2))
  const [a, b] = peers
  quality.updateAudience(peers, camera)
  a.requests.galleryCamera = 'large'
  assert.equal(processingHeight('large', peers), Infinity)
  assert.equal(quality.limits(a, 'camera').height, 324)
  assert.equal(quality.limits(b, 'camera').height, 1080)
  b.requests.camera = 'thumbnail'
  assert.equal(processingHeight('large', peers), Infinity)
  b.requests.camera = 'normal'
  b.requests.galleryCamera = 'large'
  assert.equal(processingHeight('large', peers), 480)
  assert.equal(processingHeight('normal', peers), Infinity)
  assert.equal(quality.limits(a, 'camera', { height: 240 }).height, 240)
  b.requests.camera = 'pinned'
  assert.equal(processingHeight('large', peers), Infinity)
  assert.equal(quality.limits(b, 'camera').height, 1080)
  assert.equal(quality.limits(a, 'camera').height, 324)
  b.requests.camera = 'off'
  assert.equal(processingHeight('large', peers), Infinity)
  peers.delete(b)
  assert.equal(processingHeight('large', peers), Infinity)
})

test('only a large group of small previews can use the lowest processing budget', () => {
  const peers = new Set(audience(5))
  for (const { requests } of peers) requests.camera = 'thumbnail'
  const [viewer, second, third] = peers
  assert.equal(processingHeight('normal', peers), Infinity)
  assert.equal(processingHeight('medium', peers), 480)
  assert.equal(processingHeight('thumbnail', peers), 240)
  viewer.requests.galleryCamera = 'medium'
  assert.equal(processingHeight('thumbnail', peers), 480)
  viewer.requests = { camera: 'pinned' }
  assert.equal(processingHeight('thumbnail', peers), Infinity)
  viewer.requests.camera = second.requests.camera = third.requests.camera = 'off'
  assert.equal(processingHeight('thumbnail', peers), 480)
  for (const { requests } of peers) requests.camera = 'off'
  assert.equal(processingHeight('thumbnail', peers), Infinity)
})

test('a connection waiting for its first profile cannot resize a settled thumbnail gallery', () => {
  const peers = new Set(audience(5))
  for (const { requests } of peers) requests.camera = 'thumbnail'
  const guest = { requests: null }
  peers.add(guest)
  // No new reductions until every viewer has supplied preferences.
  assert.equal(processingHeight('thumbnail', peers), Infinity)
  assert.equal(processingHeight('thumbnail', peers, 480), 480)
  assert.equal(processingHeight('thumbnail', peers, 240), 240)
  assert.equal(processingHeight('normal', peers, 240), Infinity)
  const [viewer] = peers
  viewer.requests.camera = 'pinned'
  assert.equal(processingHeight('thumbnail', peers, 240), Infinity)
  viewer.requests.camera = 'thumbnail'
  guest.requests = { camera: 'pinned' }
  assert.equal(processingHeight('thumbnail', peers, 240), Infinity)
  guest.requests.camera = 'thumbnail'
  assert.equal(processingHeight('thumbnail', peers, 480), 240)
})

test('six normal requests fit 240p until a pin, larger preview or smaller group needs more', () => {
  const quality = new AdaptiveVideoQuality()
  const peers = new Set(audience(6))
  const [first, last] = peers
  first.requests.galleryCamera = 'large'
  quality.updateAudience(peers, camera)
  const height = processingHeight('thumbnail', peers)
  assert.equal(height, 240)
  for (const record of peers) assert.ok(quality.limits(record, 'camera', { height: 1440 }).height <= height)
  assert.equal(processingHeight('normal', peers, height), Infinity)
  assert.equal(processingHeight('medium', peers, height), Infinity)
  first.requests.camera = 'pinned'
  assert.equal(processingHeight('thumbnail', peers, height), Infinity)
  first.requests.camera = 'normal'
  last.requests.camera = 'off'
  assert.equal(processingHeight('thumbnail', peers, height), Infinity)
  last.requests.camera = 'normal'
  peers.delete(last)
  assert.equal(processingHeight('thumbnail', peers, height), Infinity)
})

test('gallery hints improve medium tiles while preserving thumbnail, mobile and sender limits', () => {
  const quality = new AdaptiveVideoQuality()
  const peers = audience(4)
  const [viewer] = peers
  viewer.requests.camera = 'thumbnail'
  quality.updateAudience(peers, camera)
  const original = quality.limits(viewer, 'camera')
  viewer.requests.galleryCamera = 'unknown'
  assert.deepEqual(quality.limits(viewer, 'camera'), original)
  viewer.requests.galleryCamera = 'large'
  assert.deepEqual(quality.limits(viewer, 'camera'), { height: 324, frameRate: 15, bitrate: 432 })
  viewer.requests.galleryCamera = 'medium'
  assert.deepEqual(quality.limits(viewer, 'camera'), { height: 270, frameRate: 15, bitrate: 360 })
  const manual = { height: 144, frameRate: 8, bitrate: 140 }
  assert.deepEqual(quality.limits(viewer, 'camera', manual), manual)
  viewer.requests.compactCamera = true
  assert.deepEqual(quality.limits(viewer, 'camera'), original)
  viewer.requests.compactCamera = false
  for (let i = 0; i < 2; i++) quality.sample(viewer, [outbound('cpu')])
  assert.ok(quality.limits(viewer, 'camera').height < 270)
  quality.updateAudience(peers, both)
  assert.ok(quality.limits(viewer, 'camera').height <= original.height)
  viewer.requests.camera = 'off'
  assert.equal(quality.limits(viewer, 'camera'), null)
})

test('a smooth 720p camera can ramp up in a group and steps down if motion suffers', () => {
  const quality = new AdaptiveVideoQuality()
  const peers = audience(3)
  const [viewer] = peers
  quality.updateAudience(peers, camera)
  const reports = fps => new Map([
    ['source', { type: 'media-source', trackIdentifier: 'camera' }],
    ['out', { ...outbound('bandwidth'), mediaSourceId: 'source', framesPerSecond: fps }],
  ])
  assert.equal(quality.preferDetail(viewer, 720, 1200), true)
  for (let i = 0; i < 4; i++) assert.equal(quality.sample(viewer, reports(24), false, 'camera', true), false)
  assert.equal(quality.sample(viewer, reports(6), false, 'camera', true), false)
  assert.equal(quality.sample(viewer, reports(7), false, 'camera', true), true)
  assert.equal(quality.preferDetail(viewer, 720, 1200), false)
  assert.equal(quality.limits(viewer, 'camera').height, 540)
})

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
  assert.deepEqual(pinned, { height: 900, frameRate: 24, bitrate: 1800 })
  assert.deepEqual(quality.limits(second, 'camera'), { height: 720, frameRate: 24, bitrate: 1200 })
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

test('HD tolerates startup bandwidth estimates but protects motion and audio under pressure', () => {
  const quality = new AdaptiveVideoQuality()
  const peers = audience(2)
  const [first, second] = peers
  quality.updateAudience(peers, camera)
  const bandwidth = (framesPerSecond, trackIdentifier = 'camera') => new Map([
    ['source', { type: 'media-source', trackIdentifier }],
    ['sender', { ...outbound('bandwidth'), framesPerSecond, mediaSourceId: 'source' }]
  ])
  for (let i = 0; i < 4; i++) assert.equal(quality.sample(first, bandwidth(26), false, 'camera'), false)
  for (let i = 0; i < 4; i++) assert.equal(quality.sample(first, bandwidth(3, 'screen'), false, 'camera'), false)
  for (let i = 0; i < 4; i++) assert.equal(quality.sample(first, bandwidth(10), false, null), false)
  assert.equal(quality.sample(first, bandwidth(7), false, 'camera'), false)
  assert.equal(quality.sample(first, bandwidth(8), false, 'camera'), false)
  assert.equal(quality.sample(first, bandwidth(5), false, 'camera'), true)
  assert.deepEqual(quality.limits(first, 'camera'), { height: 810, frameRate: 24, bitrate: 2333 })
  assert.deepEqual(quality.limits(second, 'camera'), profiles.camera.normal)
  assert.equal(quality.sample(second, healthy, true), false)
  assert.equal(quality.sample(second, healthy, true), true)
  assert.ok(quality.limits(second, 'camera').height < profiles.camera.normal.height)
  for (let i = 0; i < 4; i++) assert.equal(quality.sample(first, healthy), false)
  assert.equal(quality.sample(first, healthy), true)
  assert.deepEqual(quality.limits(first, 'camera'), profiles.camera.normal)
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

// Use the camera's selected ICE pair. A second healthy path and a matching
// timestamp on another video source must not change this decision.
function bottleneck({ rate = 420_000, fps = 4, reason = 'bandwidth', id = 'camera', state = 'succeeded', timestamp } = {}) {
  return new Map([
    ['source', { type: 'media-source', trackIdentifier: id }],
    ['tx', { ...outbound(reason), timestamp, framesPerSecond: fps, mediaSourceId: 'source', transportId: 'transport' }],
    ['transport', { type: 'transport', selectedCandidatePairId: 'selected' }],
    ['other', { type: 'candidate-pair', state: 'succeeded', availableOutgoingBitrate: 5_000_000 }],
    ['selected', { type: 'candidate-pair', state, availableOutgoingBitrate: rate }]
  ])
}

test('a weak delivery path needs both sustained low capacity and a stuttering motion camera', () => {
  for (const evidence of [{ rate: 0 }, { rate: NaN }, { rate: 2_000_000 }, { state: 'failed' },
    { fps: 22 }, { id: 'screen' }, { reason: 'cpu' }, { reason: 'none' }]) {
    const quality = new AdaptiveVideoQuality()
    const [peer] = audience(1)
    quality.updateAudience([peer], both)
    for (let i = 0; i < 5; i++) quality.sample(peer, bottleneck(evidence), false, 'camera')
    assert.ok(quality.limits(peer, 'camera').height > 360, JSON.stringify(evidence))
  }
})

test('short dips, repeated samples and deliberately slow cameras keep the normal camera budget', () => {
  const quality = new AdaptiveVideoQuality()
  const [peer] = audience(1)
  quality.updateAudience([peer], camera)
  quality.sample(peer, bottleneck({timestamp: 1000}), false, 'camera')
  for (let i = 0; i < 5; i++) assert.equal(quality.sample(peer, bottleneck({timestamp: 1000}), false, 'camera'), false)
  for (let i = 0; i < 4; i++) {
    assert.equal(quality.sample(peer, bottleneck(), false, 'camera'), false)
    assert.equal(quality.sample(peer, healthy, false, 'camera'), false)
  }
  for (let i = 0; i < 5; i++) quality.sample(peer, bottleneck(), false, null)
  assert.deepEqual(quality.limits(peer, 'camera'), profiles.camera.normal)
})

test('one weak viewer gets smaller frames without replacing audio protection or raising any limit', () => {
  const quality = new AdaptiveVideoQuality()
  const peers = audience(2)
  const [peer, other] = peers
  quality.updateAudience(peers, both)
  const poll = stressed => quality.sample(peer, bottleneck(), stressed, 'camera')
  assert.equal(poll(false), false)
  assert.equal(poll(false), true)
  const cap = quality.limits(peer, 'camera')
  assert.ok(cap.height <= 360)
  assert.deepEqual(quality.limits(other, 'camera'), profiles.camera.normal)
  assert.equal(quality.limits(peer, 'screen').height, profiles.screen.pinned.height)
  const low = { height: 144, frameRate: 7, bitrate: 150 }
  assert.deepEqual(quality.limits(peer, 'camera', low), low)
  quality.dataSaver = true
  assert.ok(quality.limits(peer, 'camera').bitrate <= 500)
  assert.ok(quality.limits(peer, 'camera').height <= cap.height)
  quality.dataSaver = false
  assert.equal(poll(true), false)
  assert.equal(poll(true), true)
  assert.equal(quality.limits(peer, 'camera').bitrate, 200)
  for (let i = 0; i < 8; i++) quality.sample(peer, [], false, 'camera')
  assert.equal(quality.limits(peer, 'camera').bitrate, 200)
  peer.requests.camera = peer.requests.screen = 'off'
  quality.updateAudience(peers, both)
  peer.requests.camera = 'normal'
  quality.updateAudience(peers, both)
  assert.deepEqual(quality.limits(peer, 'camera'), profiles.camera.normal)
})

test('brief headroom and fresh drops do not cycle the camera back to HD', () => {
  const quality = new AdaptiveVideoQuality()
  const [peer] = audience(1)
  quality.updateAudience([peer], camera)
  const tick = (fps, rate) => quality.sample(peer, bottleneck({ fps, rate }), false, 'camera')
  tick(3, 420_000)
  assert.equal(tick(5, 420_000), true)
  const low = quality.limits(peer, 'camera')
  for (let round = 0; round < 3; round++) {
    for (const rate of [370_000, 430_000, 480_000, 510_000, 750_000, 390_000]) {
      assert.equal(tick(18, rate), false)
      assert.deepEqual(quality.limits(peer, 'camera'), low)
    }
  }
  for (let i = 0; i < 3; i++) assert.equal(tick(19, 1_500_000), false)
  assert.equal(tick(19, 1_500_000), true)
  assert.deepEqual(quality.limits(peer, 'camera'), profiles.camera.normal)
})

test('a low estimate that stops changing cannot trap a smooth camera in the smaller frame', () => {
  const quality = new AdaptiveVideoQuality()
  const [peer] = audience(1)
  quality.updateAudience([peer], camera)
  const tick = fps => quality.sample(peer, bottleneck({ fps }), false, 'camera')
  tick(4)
  assert.equal(tick(3), true)
  for (let i = 0; i < 9; i++) assert.equal(tick(19), false)
  assert.equal(tick(19), true)
  assert.deepEqual(quality.limits(peer, 'camera'), profiles.camera.normal)
})

test('one group member adapts independently and compact galleries keep their existing policy', () => {
  const quality = new AdaptiveVideoQuality()
  const peers = audience(4)
  const [weak, strong, gallery] = peers
  gallery.requests.galleryCamera = 'medium'
  quality.updateAudience(peers, camera)
  const original = quality.limits(strong, 'camera')
  const small = quality.limits(gallery, 'camera')
  gallery.stats = { sending: { ceiling: small.height } }
  const tick = peer => quality.sample(peer, bottleneck(), false, 'camera', true)
  assert.equal(tick(weak), false)
  assert.equal(tick(weak), true)
  assert.equal(quality.limits(weak, 'camera').height, 270)
  assert.deepEqual(quality.limits(strong, 'camera'), original)
  assert.equal(tick(gallery), false)
  assert.equal(tick(gallery), true)
  assert.ok(quality.limits(gallery, 'camera').height < small.height)
  const smooth = bottleneck({ fps: 17 })
  for (let i = 0; i < 10; i++) quality.sample(weak, smooth, false, 'camera')
  assert.deepEqual(quality.limits(weak, 'camera'), original)
  assert.deepEqual(quality.limits(strong, 'camera'), original)
  for (let i = 0; i < 5; i++) quality.sample(gallery, healthy)
  assert.deepEqual(quality.limits(gallery, 'camera'), small)
})

test('a reduced camera can recover from a lingering bandwidth flag without ignoring CPU or loss', () => {
  const quality = new AdaptiveVideoQuality()
  const [peer] = audience(1)
  quality.updateAudience([peer], camera)
  const slow = bottleneck()
  slow.get('tx').framesPerSecond = undefined
  for (let i = 0; i < 4; i++) assert.equal(quality.sample(peer, slow, false, 'camera'), false)
  peer.stats = { sending: { fps: 2 } }
  assert.equal(quality.sample(peer, slow, false, 'camera'), false)
  assert.equal(quality.sample(peer, slow, false, 'camera'), true, 'use the existing measured camera rate')
  const stopped = bottleneck({ fps: 0, rate: 1_550_000 })
  for (let i = 0; i < 5; i++) assert.equal(quality.sample(peer, stopped, false, 'camera'), false)
  const tick = extra => {
    const reports = bottleneck({ fps: 6, rate: 1_550_000 })
    if (extra) reports.set('other-stream', extra)
    return quality.sample(peer, reports, false, 'camera')
  }
  for (const warning of [outbound('cpu'), { type: 'remote-inbound-rtp', kind: 'video', fractionLost: .12 }]) {
    for (let i = 0; i < 5; i++) assert.equal(tick(warning), false)
  }
  for (let i = 0; i < 3; i++) assert.equal(tick(), false)
  assert.equal(tick(), true)
  assert.deepEqual(quality.limits(peer, 'camera'), profiles.camera.normal)
})

test('a lingering 10 fps bandwidth warning after audio protection needs strong capacity to lift', () => {
  const quality = new AdaptiveVideoQuality()
  const [peer] = audience(1)
  quality.updateAudience([peer], camera)
  for (let i = 0; i < 4; i++) quality.sample(peer, healthy, true)
  assert.equal(quality.limits(peer, 'camera').bitrate, 200)
  // The motion marker comes back only after the protective cap is gone.
  for (let i = 0; i < 5; i++) quality.sample(peer, healthy)
  const reduced = quality.limits(peer, 'camera')
  assert.equal(reduced.frameRate, 24)
  const tick = (rate, fps = 10) => quality.sample(peer, bottleneck({ rate, fps }), false, 'camera')
  for (let i = 0; i < 6; i++) {
    assert.equal(tick(2_500_000), false)
    assert.equal(tick(4_000_000, 0), false)
    assert.deepEqual(quality.limits(peer, 'camera'), reduced)
  }
  for (let i = 0; i < 4; i++) assert.equal(tick(4_000_000), false)
  assert.equal(tick(4_000_000), true)
  assert.deepEqual(quality.limits(peer, 'camera'), profiles.camera.normal)
  // The exception must end. The usual three polls apply on the next dip.
  for (let i = 0; i < 3; i++) assert.equal(tick(4_000_000), i === 2)
})
