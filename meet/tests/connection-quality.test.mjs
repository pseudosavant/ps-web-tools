import assert from 'node:assert/strict'
import { test } from 'node:test'
import { connectionSummary, renderPeerConnections, watchNetwork } from '../connection-quality.js'
import { MeetingMedia } from '../media.js'

test('quality reflects the worse measured signal, with no invented round trip or packet counts', () => {
  const summary = stats => connectionSummary({}, { state: 'connected', sampledAt: 100, ...stats }, 101)
  assert.deepEqual(summary({ route: 'direct', rttMs: 20.6, incomingLossPct: 0 }), {
    detail: 'Direct connection · 21 ms round trip · 0% incoming packet loss', grade: 'good', label: 'Good connection'
  })
  assert.equal(summary({ rttMs: 200 }).grade, 'fair')
  assert.equal(summary({ rttMs: 400, incomingLossPct: 0 }).grade, 'poor')
  assert.equal(summary({ rttMs: 10, incomingLossPct: 5 }).grade, 'poor')
  assert.deepEqual(summary({ route: 'relay', incomingLossPct: 2.25 }), {
    detail: 'Relayed connection · 2.3% incoming packet loss', grade: 'fair', label: 'Fair connection'
  })
  assert.deepEqual(summary({ route: 'direct', incomingLossPct: null }), { detail: 'Direct connection' })
  assert.deepEqual(summary({ incomingLossPct: -4, rttMs: Infinity }), { detail: 'Checking connection' })
  assert.deepEqual(summary({ incomingLossPct: 101, rttMs: -1 }), { detail: 'Checking connection' })
})

test('reconnecting, interrupted, unsampled and stale paths never show a healthy rating', () => {
  const stats = { state: 'connected', rttMs: 8, sampledAt: 500 }
  assert.deepEqual(connectionSummary({ connected: false }, stats, 500), { detail: 'Reconnecting' })
  for (const state of ['disconnected', 'failed', 'closed']) {
    assert.deepEqual(connectionSummary({}, { ...stats, state }, 500), { detail: 'Connection issue' })
    assert.deepEqual(connectionSummary({}, { ...stats, iceState: state }, 500), { detail: 'Connection issue' })
  }
  assert.deepEqual(connectionSummary({}, undefined, 500), { detail: 'Checking connection' })
  assert.equal(connectionSummary({}, stats, 6501).grade, undefined)
  assert.equal(connectionSummary({}, { ...stats, state: 'connecting' }, 500).grade, undefined)
  assert.equal(connectionSummary({}, { ...stats, state: undefined, iceState: 'completed' }, 500).grade, 'good')
})

test('the regular stats poll weights incoming audio and video by packet count and keeps audio pacing separate', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const media = new MeetingMedia({ isAdmitted: id => id === 'guest', getSessionId: () => 'session' })
  t.after(() => media.dispose())
  const audio = { type: 'inbound-rtp', kind: 'audio', id: 'a', packetsReceived: 30, packetsLost: 4 }
  const video = { type: 'inbound-rtp', kind: 'video', id: 'v', packetsReceived: 50, packetsLost: 2 }
  const feedback = { type: 'remote-inbound-rtp', kind: 'audio', id: 'r', packetsReceived: 80, packetsLost: 0 }
  const reports = [audio, video, feedback, { id: 'local', candidateType: 'host', address: 'private-address' },
    { id: 'remote', candidateType: 'srflx' }, { id: 'pair', type: 'candidate-pair', nominated: true, state: 'succeeded',
      localCandidateId: 'local', remoteCandidateId: 'remote', currentRoundTripTime: .04 }]
  let reads = 0
  const connection = {
    connectionState: 'connected',
    async getStats() {
      reads++
      return new Map(reports.map(report => [report.id, report]))
    }
  }
  const subscribe = () => () => {}
  media.setRoom({
    getPeers: () => ({ guest: { connection }, waiting: { connection } }),
    makeAction: () => ({ onMessage: subscribe, send: async () => {} }),
    onPeerStream: subscribe, onPeerJoin: subscribe, onPeerLeave: subscribe
  })
  const poll = async () => {
    t.mock.timers.tick(1500)
    await new Promise(resolve => setImmediate(resolve))
    return media.getState().connections.get('guest')
  }
  assert.equal((await poll()).incomingLossPct, null)
  audio.packetsReceived += 20
  video.packetsReceived += 76
  video.packetsLost += 4
  feedback.packetsReceived += 10
  feedback.packetsLost += 10
  const stats = await poll()
  assert.equal(reads, 2, 'one read per poll for the admitted peer only')
  assert.equal(stats.route, 'direct')
  assert.equal(stats.rttMs, 40)
  assert.equal(stats.incomingLossPct, 4)
  assert.equal(stats.audioLossPct, 25)
  assert.equal(media.shouldPauseTransfer('guest'), true)
  assert.doesNotMatch(JSON.stringify(stats), /private-address|packetsReceived|packetsLost/)
  connection.connectionState = 'disconnected'
  assert.equal(media.getState().connections.get('guest').rttMs, undefined)
  connection.connectionState = 'connected'
  assert.equal((await poll()).incomingLossPct, null, 'idle interval')
  video.packetsReceived += 5
  video.packetsLost++
  assert.equal((await poll()).incomingLossPct, null, 'tiny interval')
  video.packetsReceived = 0
  video.packetsLost += 25
  audio.packetsReceived += 40
  delete audio.packetsLost
  assert.equal((await poll()).incomingLossPct, null, 'reset and missing counters')
  video.packetsReceived += 100
  assert.equal((await poll()).incomingLossPct, 0, 'valid zero after reset')
})

test('People lists only remote peers, preserves failures and skips identical DOM updates', t => {
  class Element {
    children = []
    dataset = {}
    append(...children) { this.children.push(...children) }
    replaceChildren(...children) { this.children = children }
  }
  globalThis.document = { createElement: () => new Element() }
  t.after(() => { delete globalThis.document })
  const list = new Element()
  const state = { selfPeerId: 'me', participants: [
    { peerId: 'me', name: 'Self' }, { peerId: 'a', name: '<b>Anne</b>' }, { peerId: 'b', name: 'Ben' }
  ] }
  const connections = new Map([['a', { state: 'connected', sampledAt: Date.now(), rttMs: 30 }]])
  const failures = new Map([['b', { message: 'Problem for {name}', values: { name: 'Ben' } }]])
  renderPeerConnections(list, state, connections, failures)
  const rows = list.children
  assert.equal(rows.length, 2)
  assert.equal(rows[0].children[0].children[0].textContent, '<b>Anne</b>')
  assert.equal(rows[0].children[0].children[1].dataset.grade, 'good')
  assert.equal(rows[1].children[0], 'Problem for Ben')
  renderPeerConnections(list, state, connections, failures)
  assert.equal(rows, list.children)
  assert.equal(failures.size, 1)
  const peer = connections.get('a')
  peer.sending = { codec:'H264', efficient:true, width:1920, height:1080, fps:30,
    kbps:2200, target:3500, ms:23, rates:[2200] }
  renderPeerConnections(list,state,connections,failures)
  const row = list.children[0].children.at(-1)
  assert.equal(row.className,'camera-health')
  assert.equal(row.children[0].textContent,'Camera sent')
  assert.match(row.children.at(-1).textContent,/2,200 kbps.*Target 3,500 kbps/)
  peer.sampledAt -= 6500
  renderPeerConnections(list,state,connections,failures)
  assert.ok(!list.children[0].children.some(x=>x.className==='camera-health'))
})

test('browser notices persist offline, handle flapping and stop on departure', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const target = new EventTarget()
  target.navigator = { onLine: true }
  const group = {
    children: [],
    ownerDocument: { createElement: () => ({
      dataset: {},
      remove() { this.parentNode = null; group.children = [] }
    }) },
    append(child) { child.parentNode = this; this.children.push(child) }
  }
  const setOnline = onLine => {
    target.navigator.onLine = onLine
    target.dispatchEvent(new Event(onLine ? 'online' : 'offline'))
  }
  const stop = watchNetwork(group, target)
  assert.equal(group.children.length, 0)
  setOnline(false)
  setOnline(false)
  t.mock.timers.tick(20_000)
  assert.equal(group.children.length, 1)
  assert.match(group.children[0].textContent, /offline/)
  setOnline(true)
  assert.equal(group.children[0].textContent, 'Your browser is back online.')
  setOnline(false)
  t.mock.timers.tick(6000)
  assert.equal(group.children[0].dataset.network, 'offline')
  setOnline(true)
  t.mock.timers.tick(5000)
  assert.equal(group.children.length, 0)
  stop()
  setOnline(false)
  assert.equal(group.children.length, 0)
  const stopOffline = watchNetwork(group, target)
  assert.equal(group.children[0].dataset.network, 'offline')
  stopOffline()
  assert.equal(group.children.length, 0)
})
