import assert from 'node:assert/strict'
import test from 'node:test'
import { CallHealth, recentHealth } from '../call-health.js'
import { createDiagnostics } from '../privacy-tools.js'
import { cameraHealth } from '../camera-health.js'

function setup() {
  let clock = 0
  const history = new CallHealth(() => clock)
  const tick = ms => { clock += ms }
  const read = (stats, playback, effect) => history.observe(new Map([
    ['PRIVATE KEY', { state: 'connected', sampledAt: clock, ...stats }]
  ]), playback, effect, clock)
  return { history, tick, read, report: () => createDiagnostics({ history }).recent }
}

test('timeline only retains counters, never input bytes, labels, identifiers or absolute timestamps', () => {
  const { history, tick, read, report } = setup()
  const secret = 'PRIVATE KEY'
  const progress = { submitted: 34, presented: 18, key: secret }
  history.mark(secret)
  history.mark('offline')
  history.mark('offline')
  history.interruptions(new Set(['camera', secret]))
  history.interruptions(new Set(['camera']))
  read({ deviceId: secret, rttMs: 123.45, audioJitterMs: Infinity, audioLossPct: secret,
    sending: { codec: secret, framesChanged: true, sourceChanged: false, transportChanged: secret },
    receiving: { transportChanged: false, framesChanged: false, id: secret } },
  { presenting: secret, blocked: secret, restarts: 1 }, progress)
  tick(1500)
  progress.submitted++
  read({ sampledAt: -9000 }, {}, progress)
  const first = report()
  assert.doesNotMatch(JSON.stringify(first), /PRIVATE|deviceId|codec|sampledAt/)
  assert.deepEqual(first.events.map(e => e.kind), ['offline','cameraInterrupted','playbackRestart'])
  assert.equal(first.samples.length, 2)
  assert.deepEqual(first.samples[0].source, { reporting: 1, advancing: 0 })
  assert.equal(first.samples[0].send, undefined)
  assert.equal(first.samples[0].rttMs, 123)
  assert.equal(first.samples[0].jitterMs, null)
  assert.equal(first.samples[0].lossPct, null)
  assert.equal(first.samples[1].stale, 1)
  assert.equal(first.samples[1].effectInput, true)
  assert.equal(first.samples[1].effectOutput, false)
  first.samples[0].source.label = secret
  assert.doesNotMatch(JSON.stringify(report()), /PRIVATE/)
  assert.equal(createDiagnostics({ history: { samples: [secret], toJSON() { throw Error('unsafe') } } }).recent, undefined)
  history.clear()
  assert.equal(report(), undefined)
})

test('sampling is bounded, coalesced across peers, expires while idle and clears on leave', () => {
  const { tick, read, report, history } = setup()
  for (let i = 0; i < 320; i++) {
    tick(1000)
    read({})
    read({})
    history.mark(i % 2 ? 'hidden' : 'visible')
  }
  assert.equal(report().samples.length, 120)
  assert.equal(report().events.length, 48)
  tick(120001)
  assert.deepEqual(report(), { samples: [], events: [] })
  history.clear()
  history.mark('online')
  read({})
  assert.equal(recentHealth(history), undefined)
})

test('troubleshooting requires sustained evidence and resets across stale samples and hidden tabs', () => {
  const { tick, read, history } = setup()
  const sample = stats => { tick(1500); read(stats) }
  const freeze = { sending: { framesChanged: false, sourceChanged: true } }
  for (let i = 0; i < 6; i++) sample({ sending: { framesChanged: false } })
  assert.equal(history.hint, '')
  for (let i = 0; i < 3; i++) sample(freeze)
  assert.equal(history.hint, '')
  sample(freeze)
  assert.equal(history.hint, 'camera')
  tick(5500)
  assert.equal(history.hint, '')
  for (let i = 0; i < 3; i++) sample({ audioLossPct: 6 })
  assert.equal(history.hint, 'network')
  history.mark('hidden')
  assert.equal(history.hint, '')
  sample({ rttMs: 900 })
  assert.equal(history.hint, '')
  sample({})
  assert.equal(history.hint, '')
})

test('the same camera sample distinguishes stopped source, stalled encoder, sender and decoder', () => {
  const entry = {}, reports = new Map([['raw', { frames: 12 }]])
  const data = { id: 1, timestamp: 100, mediaSourceId: 'raw', bytesSent: 12, framesEncoded: 12, framesSent: 8 }
  const sample = () => cameraHealth(entry, reports, data, true)
  assert.equal(sample().sourceChanged, null)
  data.timestamp += 1500
  reports.get('raw').frames++
  const stalled = sample()
  assert.deepEqual([stalled.sourceChanged, stalled.framesChanged, stalled.transportChanged], [true,false,false])
  data.timestamp += 1500
  data.framesSent++
  const drained = sample()
  assert.deepEqual([drained.sourceChanged, drained.framesChanged, drained.transportChanged], [false,false,true])
  data.id++
  data.timestamp += 1500
  assert.equal(sample().transportChanged, null)
  const incoming = { id: 'a', timestamp: 1, bytesReceived: 5, framesReceived: 1, framesDecoded: 1 }
  cameraHealth(entry, reports, incoming, false)
  incoming.timestamp += 1500
  incoming.framesReceived++
  const decoder = cameraHealth(entry, reports, incoming, false)
  assert.equal(decoder.transportChanged, true)
  assert.equal(decoder.framesChanged, false)
})
