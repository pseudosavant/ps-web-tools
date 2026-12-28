// Two isolated local tabs, a synthetic 720p camera and two synthetic microphones.
// CDP shapes the guest's real WebRTC connection. Check the resulting RTP
// counters rather than assuming that a requested impairment took effect.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'

const scenario = process.env.NET_CASE || 'mixed'
const kbps = Number(process.env.NET_KBPS || 450)
const ceiling = Number(process.env.NET_LIMIT || 0)
assert.ok([0, 1000, 1800, 3000].includes(ceiling))
const baseline = process.env.NET_BASELINE === '1'
const control = process.env.NET_CONTROL === '1'
assert.ok(!control || ['weak', 'waves'].includes(scenario), 'Use a control viewer with weak or waves')
const texture = process.env.NET_TEXTURE === '1'
const trace = process.env.NET_TRACE === '1'
assert.ok(['mixed', 'weak', 'waves', 'relays', 'loss'].includes(scenario))
assert.ok(Number.isInteger(kbps) && kbps >= 200 && kbps <= 1000)
const slow = { latency: 30, kbps }
const clearLink = ['clear', 7]
const cutoff = ['relays', 6]
const lossStage = ['loss', 10, { loss: 9 }]
const weakLink = ['weak', 24, slow]
const restoredLink = ['restored', 25]
const stages = {
  relays: [['clear', 4], cutoff, ['restored', 5]],
  loss: [clearLink, lossStage, restoredLink],
  weak: [clearLink, weakLink, restoredLink],
  waves: [clearLink, weakLink, ['reprieve', 5], ['weak-again', 16, slow], restoredLink],
  mixed: [clearLink, cutoff, ['delay', 9, { latency: 100 }], ['jitter', 8, { jitter: true }],
    lossStage, ['stable', 21], weakLink, restoredLink]
}[scenario]
const round = x => Math.round(x * 100) / 100
const max = values => round(Math.max(...values))
const log = row => console.log(JSON.stringify(row))

function observeSockets() {
  const counts = window.discovery = { opened: 0, closed: 0 }
  window.WebSocket = class extends WebSocket {
    constructor(...args) {
      super(...args)
      this.addEventListener('open', () => { counts.opened++ })
      this.addEventListener('close', () => { counts.closed++ })
    }
  }
}

async function observeSender({ texture, trace, ceiling }) {
  if (texture) {
    // A textured pan gives the camera more motion than Chromium's test pattern.
    // Leave both microphone streams on the browser's original synthetic device.
    const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = async options => {
      if (!options.video || options.audio) return capture(options)
      const source = document.createElement('canvas')
      source.width = 1600
      source.height = 720
      const paint = source.getContext('2d', { alpha: false })
      let seed = 12
      const random = n => (seed = seed * 16807 % 2147483647) % n
      for (let i = 0; i < 4000; i++) {
        paint.fillStyle = 'hsl(' + random(360) + ' 50% ' + (random(70) + 15) + '%)'
        paint.fillRect(random(1600), random(720), 8 + random(100), 8 + random(80))
      }
      const scene = document.createElement('canvas')
      scene.width = 1280
      scene.height = 720
      const ctx = scene.getContext('2d', { alpha: false })
      const stream = scene.captureStream(20)
      const [track] = stream.getVideoTracks()
      let frame = 0
      const timer = setInterval(() => {
        if (track.readyState === 'ended') return clearInterval(timer)
        ctx.drawImage(source, -Math.round(160 + 155 * Math.sin(frame++ / 27)), 0)
      }, 50)
      return stream
    }
  }
  const { AdaptiveVideoQuality } = await import('./video-quality.js')
  const sample = AdaptiveVideoQuality.prototype.sample
  AdaptiveVideoQuality.prototype.sample = function(record, reports, ...args) {
    const changed = sample.call(this, record, reports, ...args)
    const limits = this.limits(record, 'camera', { height: 720, bitrate: ceiling || undefined })
    if (window.mediaPC && record.connection !== window.mediaPC) {
      window.controlHeight = limits?.height
      return changed
    }
    if (limits) window.budget = { cap: limits.bitrate, height: limits.height, fps: limits.frameRate, stressed: args[0] }
    if (trace && limits) {
      const tx = [...reports.values()].find(r => r.type === 'outbound-rtp' && r.kind === 'video' && r.active !== false)
      const pair = reports.get(reports.get(tx?.transportId)?.selectedCandidatePairId)
      window.lastPoll = { measured: record.stats?.sending?.fps, tx: tx?.framesPerSecond, pressure: tx?.qualityLimitationReason,
        camera: !!args[1] && reports.get(tx?.mediaSourceId)?.trackIdentifier === args[1], rate: Math.round(pair?.availableOutgoingBitrate / 1000) }
    }
    return changed
  }
  for (const [key, value] of [['height', 720], ['bitrate', ceiling]]) if (value) {
    const select = document.querySelector('[data-quality="camera"] [data-quality-key="' + key + '"]')
    select.value = String(value)
    select.dispatchEvent(new Event('change'))
  }
}

function observeVideo() {
  const video = [...document.querySelectorAll('.tile:not(.tile-self) video')].find(el => el.videoWidth)
  const frames = window.framesSeen = { shown: 0, gap: 0 }
  let previous = performance.now()
  function measure(now) {
    frames.shown++
    frames.gap = Math.max(frames.gap, now - previous)
    previous = now
    video.requestVideoFrameCallback(measure)
  }
  video.requestVideoFrameCallback(measure)
}

async function sample() {
  const pc = window.mediaPC || window.pcs.find(pc => pc.getReceivers().some(r => r.track?.kind === 'audio' && r.track.readyState === 'live'))
  if (pc?.connectionState !== 'connected') throw Error('Media connection interrupted')
  window.mediaPC = pc
  const stats = await pc.getStats()
  const rows = [...stats.values()]
  const inbound = kind => rows.find(r => r.type === 'inbound-rtp' && r.kind === kind)
  const audio = inbound('audio')
  const video = inbound('video')
  const sent = rows.find(r => r.type === 'outbound-rtp' && r.kind === 'video')
  const pair = stats.get(rows.find(r => r.type === 'transport' && r.selectedCandidatePairId)?.selectedCandidatePairId)
  const remote = rows.find(r => r.type === 'remote-inbound-rtp' && r.kind === 'audio')
  const track = pc.getReceivers().find(r => r.track?.kind === 'audio' && r.track.readyState === 'live')?.track
  const playback = [...document.querySelectorAll('.media-audio')].find(el => el.srcObject?.getAudioTracks().includes(track))
  if (!audio || playback?.paused !== false) throw Error('No playing microphone')
  const frames = window.framesSeen
  const gap = frames?.gap
  if (frames) frames.gap = 0
  return { budget: window.budget, controlHeight: window.controlHeight, poll: window.lastPoll,
    rtt: (remote?.roundTripTime ?? pair?.currentRoundTripTime) * 1000,
    estimate: pair?.availableOutgoingBitrate / 1000, jitter: audio.jitter * 1000,
    lost: audio.packetsLost, received: audio.packetsReceived, time: playback.currentTime,
    samples: audio.totalSamplesReceived, concealed: audio.concealedSamples, energy: audio.totalAudioEnergy,
    height: video?.frameHeight, bytes: video?.bytesReceived, shown: frames?.shown, gap,
    sent: sent?.framesPerSecond, reason: sent?.qualityLimitationReason }
}

function sound(before, after) {
  const received = after.received - before.received
  const lost = Math.max(0, after.lost - before.lost)
  const samples = after.samples - before.samples
  const concealed = after.concealed - before.concealed
  return { loss: round(100 * lost / (received + lost)), concealed: round(100 * concealed / samples),
    seconds: round(after.time - before.time), energy: after.energy > before.energy }
}

function summarize(stage, rows) {
  const last = rows.at(-1)
  const changes = []
  let heightChanges = 0
  let recovered = null
  let previous = false
  const rates = []
  for (let i = 1; i < rows.length; i++) {
    const { host, guest, time } = rows[i]
    const prev = rows[i - 1]
    const fps = (guest.shown - prev.guest.shown) / (time - prev.time)
    const good = guest.height >= 720 && fps >= 12
    if (previous && good) recovered ??= round(time)
    if (prev.guest.height !== guest.height) heightChanges++
    if (prev.host.budget.cap !== host.budget.cap || prev.host.budget.height !== host.budget.height ||
        prev.host.budget.fps !== host.budget.fps) {
      changes.push([round(time), host.budget.cap, host.budget.height, host.budget.fps])
    }
    previous = good
    if (i > 8) rates.push(fps)
    if (trace) log({ stage, second: i, fps: round(fps), height: guest.height, estimate: round(host.estimate),
      target: host.budget.height, cap: host.budget.cap, stressed: host.budget.stressed,
      poll: host.poll, sent: host.sent, reason: host.reason, ...sound(prev.guest, guest) })
  }
  const audio = ['guest', 'host'].map(side => {
    const result = sound(rows[0][side], last[side])
    if (rates.length) result.settledConcealed = sound(rows[8][side], last[side]).concealed
    return { ...result, peakJitter: max(rows.slice(1).map(r => r[side].jitter)),
      quiet: rows.slice(1).filter((r, i) => r[side].energy <= rows[i][side].energy).length }
  })
  const video = (key, scale) => round((last.guest[key] - rows[0].guest[key]) / last.time / scale)
  const report = { stage, duration: round(last.time), audio, peakRtt: max(rows.slice(1).flatMap(r => [r.host.rtt, r.guest.rtt])),
    videoKbps: video('bytes', 125), fps: video('shown', 1), gap: max(rows.slice(1).map(r => r.guest.gap)),
    endHeight: last.guest.height, heightChanges, cap: last.host.budget.cap, changes }
  if (rates.length) report.settledFps = round(rates.reduce((a, b) => a + b) / rates.length)
  if (stage === 'stable' || stage === 'restored') report.recovered = recovered
  if (control) {
    const clean = last.listener
    const first = rows[0].listener
    report.control = { fps: round((clean.shown - first.shown) / last.time), endHeight: clean.height,
      minHeight: Math.min(...rows.map(r => r.listener.height)),
      minCap: Math.min(...rows.map(r => r.host.controlHeight)),
      ...sound(first, clean) }
  }
  log(report)
  if (control) assert.ok(report.control.energy && report.control.fps > 0 && report.control.minCap === 720,
    'A separate healthy viewer lost its 720p allowance or media')
  assert.ok(audio.every(a => a.energy && a.seconds > .75 * last.time && a.concealed >= 0 && a.concealed < 100),
    'No sustained microphone playout in ' + stage)
  assert.ok(report.fps > 0, 'No displayed frames in ' + stage)
  return report
}

export async function run({ makePage, joined, load, home, setRelayOutage, disconnectRelays }) {
  const [host, guest] = await Promise.all([makePage(), makePage()])
  const both = task => Promise.all([host, guest].map(task))
  const network = await guest.context().newCDPSession(guest)
  await network.send('Network.enable')
  const change = ({ latency = 1, loss = 0, kbps = 0, jitter = false } = {}) => network.send('Network.emulateNetworkConditionsByRule', {
    offline: false, matchedNetworkConditions: [{ urlPattern: '', latency,
      downloadThroughput: kbps ? kbps * 125 : -1, uploadThroughput: -1,
      packetReordering: jitter, packetLoss: loss, packetQueueLength: 20 }]
  })
  await change()
  await both(page => page.addInitScript(observeSockets))
  let servedBaseline = false
  if (baseline) {
    const body = execFileSync('git', ['show', '861772e:meet/video-quality.js'], { encoding: 'utf8' })
    await host.route('**/video-quality.js', route => {
      servedBaseline = true
      return route.fulfill({ contentType: 'text/javascript', body })
    })
  }
  log({ scenario, baseline, kbps, texture, ceiling, control })
  await load(host, home)
  joined.add(host)
  await host.click('#open-create')
  await host.waitForSelector('#first-invite')
  await host.click('#invite-button')
  await host.click('#copy-guest')
  const url = await host.evaluate(() => window.copied)
  await host.keyboard.press('Escape')
  await host.evaluate(observeSender, { texture, trace, ceiling })
  assert.equal(servedBaseline, baseline)
  await host.click('#mic-button')
  await host.click('#camera-button')
  await load(guest, url)
  await guest.fill('#display-name', 'Viewer')
  joined.add(guest)
  await guest.click('#join-button')
  await guest.waitForFunction(() => document.querySelector('.tile:not(.tile-self) video')?.videoWidth > 0, undefined, { timeout: 45000 })
  await guest.evaluate(observeVideo)
  await guest.click('#mic-button')
  await both(page => page.waitForFunction(() => [...document.querySelectorAll('.media-audio')].some(a => a.currentTime > .5)))
  await host.waitForFunction(() => window.budget?.cap)
  async function joinListener() {
    const listener = await makePage()
    await load(listener, url)
    await listener.fill('#display-name', 'Late listener')
    joined.add(listener)
    await listener.click('#join-button')
    await listener.waitForFunction(() => {
      const audio = [...document.querySelectorAll('.media-audio')]
      return audio.length === 2 && audio.every(el => el.currentTime > .5) &&
        [...document.querySelectorAll('.tile:not(.tile-self) video')].some(el => el.videoWidth)
    }, undefined, { timeout: 45000 })
    return listener
  }
  let listener
  if (control) {
    // Fix the original pair before joining a third participant. Pin the
    // same camera at both receivers to avoid changing gallery demand.
    await both(page => page.evaluate(sample))
    listener = await joinListener()
    await listener.evaluate(() => {
      window.mediaPC = window.pcs.find(pc => pc.getReceivers().some(r =>
        r.track?.kind === 'video' && !r.track.muted && r.track.readyState === 'live'))
      if (!window.mediaPC) throw Error('No control video connection')
    })
    await listener.evaluate(observeVideo)
    for (const receiver of [guest, listener]) await receiver.evaluate(() => {
      const camera = [...document.querySelectorAll('.tile:not(.tile-self) video')].find(el => el.videoWidth)
      camera.closest('.tile').querySelector('.tile-pin').click()
    })
    await host.waitForFunction(() => window.controlHeight === 720 && window.budget?.height === 720)
  }
  await host.waitForTimeout(3500)
  const results = {}
  const read = async start => {
    const [primary, impaired, clean] = await Promise.all([host, guest, listener].map(page => page?.evaluate(sample)))
    return { host: primary, guest: impaired, listener: clean, time: (performance.now() - start) / 1000 }
  }
  try {
    for (const [stage, seconds, profile = {}] of stages) {
      const offline = stage === 'relays'
      if (offline) {
        setRelayOutage(true)
        const closed = await disconnectRelays()
        log({ closed })
        assert.ok(closed > 0, 'No live discovery sockets to disconnect')
      }
      const rows = [await read(0)]
      rows[0].time = 0
      const start = performance.now()
      const wait = ms => host.waitForTimeout(Math.max(1, start + ms - performance.now()))
      if (!profile.jitter) await change(profile)
      for (let i = 0; i < seconds; i++) {
        if (profile.jitter) {
          for (let j = 0; j < 6; j++) {
            await change({ jitter: true, latency: j % 2 ? 5 : 160 })
            await wait(1000 * (i + (j + 1) / 6))
          }
        } else await wait(1000 * (i + 1))
        rows.push(await read(start))
      }
      results[stage] = summarize(stage, rows)
      if (offline) {
        const sockets = await both(page => page.evaluate(() => window.discovery))
        log({ sockets })
        assert.ok(sockets.every(row => row.closed > 0), 'Discovery socket closure was not observed')
        setRelayOutage(false)
      }
    }
    const { clear, delay, jitter, loss, weak, restored } = results
    if (scenario === 'mixed') {
      assert.ok(delay.peakRtt > clear.peakRtt + 50, 'No observed increase in round-trip time')
      assert.ok(jitter.audio.some((a, i) => a.peakJitter > clear.audio[i].peakJitter + 6), 'No observed jitter')
    }
    if (loss) assert.ok(loss.audio.every(a => a.loss > 2), 'No observed packet loss')
    if (weak) assert.ok(weak.videoKbps < clear.videoKbps * .8, 'No observed throughput reduction')
    assert.ok(restored.audio.every(a => a.concealed < 5 && !a.quiet), 'Audio did not recover')
  } finally {
    setRelayOutage(false)
    await network.detach()
  }
  if (results.relays) {
    // A participant without an established connection must be able to
    // discover the room again. This listener sends no tracks.
    const sockets = await both(page => page.evaluate(() => window.discovery))
    log({ sockets })
    assert.ok(sockets.every(row => row.opened > row.closed), 'No open discovery socket after restoration')
    await joinListener()
    log({ rediscovered: true })
  }
  await host.click('#leave-button')
  await host.click('#end-meeting')
  await guest.waitForSelector('#post-call')
}
