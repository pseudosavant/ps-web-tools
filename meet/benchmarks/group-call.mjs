// Real mesh calls, isolated browser profiles, synthetic devices, local discovery.
// Reuse the security checks and relay fixture in join.mjs. No user data or cloud calls.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { checkOutput, saveOutput } from './archive-output.mjs'

// Keep executable path and process IDs under runner control. Counters are
// Windows engine-specific busy percentages, not an estimate of power use.
async function sampleHardware(processes, duration) {
  if (!process.env.WINDOWS_LOAD || process.platform !== 'win32' || duration < 15) return
  const interval = Math.max(2, Math.ceil((duration - 10) / 24))
  const samples = Math.floor((duration - 10) / interval)
  const ids = processes.map(p => p.id).filter(n => Number.isSafeInteger(n) && n > 0)
  const path = fileURLToPath(new URL('./windows-load.ps1', import.meta.url))
  try {
    const { stdout } = await promisify(execFile)('pwsh.exe', ['-NoProfile', '-File', path,
      '-ProcessIds', ids.join(','), '-Samples', String(samples), '-Interval', String(interval)],
    { windowsHide: true, timeout: (duration + 10) * 1000 })
    return JSON.parse(stdout)
  } catch (error) {
    return { counterError: error.code || 'unavailable' }
  }
}

export async function openRelay(handle, root) {
  const { WebSocketServer } = createRequire(import.meta.url)(process.env.WS_PATH)
  const html = await readFile(resolve(root, 'index.html'), 'utf8')
  const http = createServer((req, res) => {
    if (req.url !== '/meet/') return res.writeHead(404).end()
    res.writeHead(200, { 'Content-Type': 'text/html' })
    res.end(html.replace("connect-src 'self' wss:", "connect-src 'self' ws://127.0.0.1:" + port))
  })
  const server = new WebSocketServer({ server: http, maxPayload: 256 * 1024 })
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  const port = http.address().port
  const counters = { events: 0, received: 0, delivered: 0, sockets: 0 }
  const ids = new Set()
  const sameRoute = new Set()
  const payloads = new Set()
  server.on('connection', (socket, req) => {
    const host = req.url.split('/relay/')[1]
    if (req.headers.origin !== 'http://127.0.0.1:' + port || !host || !/^[a-z0-9.-]+$/i.test(host)) return socket.close()
    counters.sockets++
    handle({
      url: () => 'wss://' + host,
      onClose: cb => socket.once('close', cb),
      onMessage: cb => socket.on('message', bytes => {
        const message = bytes.toString()
        if (message.startsWith('["EVENT"')) {
          counters.events++
          if (process.env.RELAY_COUNTS) {
            const [, event] = JSON.parse(message)
            ids.add(event.id)
            sameRoute.add(host + event.id)
            payloads.add(event.content)
          }
        }
        counters.received++
        cb(message)
      }),
      send: message => { counters.delivered++; socket.send(message) }
    })
  })
  return { port, counters, ids, sameRoute, payloads, close() {
    for (const client of server.clients) client.terminate()
    server.close()
    http.close()
  } }
}

const size = Number(process.env.PEOPLE || 4)
const cameras = Number(process.env.CAMERAS ?? 1)
const mics = Number(process.env.MICROPHONES ?? size)
const seconds = Number(process.env.WINDOW_SECONDS || 12)
const repeats = Number(process.env.STAGE_REPEATS || 1)
const timeout = Number(process.env.GROUP_TIMEOUT || 150000)
const stress = process.env.GROUP_STRESS === '1'
// Optional A/B test. Each value controls the synthetic sharing source,
// never the RTP settings chosen by the app. Zero follows getDisplayMedia.
const shareRates = process.env.SHARE_RATES?.split(',').map(Number)
if (shareRates) assert.ok(stress && shareRates.every(n => Number.isInteger(n) && n >= 0 && n <= 30))
const liveJoin = process.env.LIVE_JOIN === '1'
const lateViewer = process.env.LATE_VIEWER === '1'
if (lateViewer) assert.ok(liveJoin && size >= 7 && cameras > 0 && cameras < size)
const earlyLoss = process.env.EARLY_LOSS === '1'
const traceVideo = process.env.GROUP_TRACE === '1'
const initialRate = Number(process.env.START_KBPS || 0)
const log = fields => console.log(JSON.stringify({ size, cameras, mics, ...fields }))
const total = (items, key) => items.reduce((n, i) => n + (i[key] || 0), 0)
const round = n => Math.round(n * 100) / 100
const midpoint = values => {
  const sorted = values.slice().sort((a, b) => a - b)
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : null
}
assert.ok(Number.isInteger(size) && size >= 2 && size <= 8)
assert.ok(Number.isInteger(cameras) && cameras >= 0 && cameras <= size)
assert.ok(Number.isInteger(mics) && mics >= 2 && mics <= size)
assert.ok(!liveJoin || (!process.env.BLUR && !process.env.SOFTWARE), 'Use default camera settings for live joins')
assert.ok(!earlyLoss || (process.env.LOSS && !liveJoin))
assert.ok(!initialRate || (traceVideo && Number.isInteger(initialRate) && initialRate > 0 && initialRate <= 3500 &&
  size === 2 && cameras && !stress && !liveJoin), 'Initial bitrate is only for the two-person camera experiment')
assert.ok(seconds >= 2 && seconds <= 3600)
assert.ok(Number.isInteger(repeats) && repeats >= 1 && repeats <= 120)

function instrument({ trace, startRate, retainRate }) {
  // Correlate camera size changes with the app's existing sender polls.
  // No additional WebRTC queries or copies of video data.
  const entries = []
  const log = (...args) => { if (entries.length < 1000) entries.push([Date.now(), ...args]) }
  if (trace) {
    window.videoTimeline = entries
    // Local experiment only. The fixture never contacts a real participant.
    if (startRate) {
      const remote = RTCPeerConnection.prototype.setRemoteDescription
      const applied = new WeakSet()
      RTCPeerConnection.prototype.setRemoteDescription = function (description, ...args) {
        if ((!applied.has(this) ? description.type === 'answer' : retainRate) && description.sdp.includes('m=video') &&
            this.getSenders().some(s => s.track?.kind === 'video')) {
          const sdp = description.sdp.replace(/^a=fmtp:\d+ .*profile-level-id=.*$/gm, line =>
            line + ';x-google-start-bitrate=' + startRate)
          if (description.sdp !== sdp) {
            applied.add(this)
            log('initial rate', startRate)
            description = { type: 'answer', sdp }
          }
        }
        return remote.call(this, description, ...args)
      }
    }
    const parameters = RTCRtpSender.prototype.setParameters
    RTCRtpSender.prototype.setParameters = function (values) {
      const e = values.encodings?.[0]
      if (e && this.track?.kind === 'video') log('limit', e.scaleResolutionDownBy, e.maxBitrate, e.maxFramerate,
        values.degradationPreference, e.codec?.mimeType)
      return parameters.call(this, values)
    }
    const stats = RTCPeerConnection.prototype.getStats
    RTCPeerConnection.prototype.getStats = function (...args) {
      const result = stats.apply(this, args)
      result.then(reports => {
        for (const r of reports.values()) {
          if (r.type !== 'outbound-rtp' || r.kind !== 'video') continue
          log('sent', r.frameHeight, r.framesEncoded, r.framesPerSecond, r.qualityLimitationReason,
            r.powerEfficientEncoder, r.qualityLimitationResolutionChanges, reports.get(r.mediaSourceId)?.height,
            r.bytesSent, r.qpSum, reports.get(r.codecId)?.sdpFmtpLine?.match(/profile-level-id=(\w+)/)?.[1])
        }
      }, () => {})
      return result
    }
  }
  window.stalls = { count: 0, worst: 0 }
  let last = performance.now()
  setInterval(() => {
    const now = performance.now()
    const late = Math.max(0, now - last - 250)
    if (late > 100) window.stalls.count++
    window.stalls.worst = Math.max(late, window.stalls.worst)
    last = now
  }, 250)
  window.cameraTimes = []
  window.frameCounts = new WeakMap()
  const byCamera = new Map()
  window.preview = { count: 0, width: 0, height: 0 }
  const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
  navigator.mediaDevices.getDisplayMedia = constraints => {
    if (window.shareRate == null) return capture({ video: true })
    const frameRate = window.shareRate ? { ideal: window.shareRate, max: window.shareRate } : constraints.video.frameRate
    return capture({ video: { width: 1280, height: 720, frameRate } })
  }
  document.addEventListener('playing', e => {
    const el = e.target
    if (el.matches('.tile-self:not(.tile-screen) video')) {
      const stream = el.srcObject
      if (!stream || window.preview.stream === stream) return
      const preview = window.preview = { stream, count: 0 }
      const next = now => {
        if (stream !== el.srcObject || !el.isConnected || preview !== window.preview) return
        if (trace) {
          if (preview.height !== el.videoHeight) log('source', el.videoHeight)
          if (now - preview.last > 500) log('source gap', Math.round(now - preview.last))
          preview.last = now
        }
        preview.count++
        if (window.lateSizes) {
          const row = window.lateSizes.at(-1)
          if (row?.height === el.videoHeight) row.frames++
          else window.lateSizes.push({ height: el.videoHeight, frames: 1, at: Date.now() })
        }
        preview.width = el.videoWidth
        preview.height = el.videoHeight
        el.requestVideoFrameCallback(next)
      }
      el.requestVideoFrameCallback(next)
    }
    if (!el.matches('.tile:not(.tile-self):not(.tile-screen) video')) return
    const stream = el.srcObject
    if (!stream || window.frameCounts.get(el)?.stream === stream) return
    // Renegotiation can replace the stream, or even its element. Preserve
    // the last presented time so that an actual outage is still counted.
    const key = el.closest('.tile').querySelector('[data-pin]')?.dataset.pin ?? el
    const previous = byCamera.get(key)
    const obs = { stream, count: 0, gap: previous?.gap || 0, last: previous?.last,
      priorFrames: previous ? previous.priorFrames + previous.count : 0 }
    byCamera.set(key, obs)
    window.frameCounts.set(el, obs)
    const measure = now => {
      if (stream !== el.srcObject || !el.isConnected || obs !== window.frameCounts.get(el)) return
      if (!obs.count) window.cameraTimes.push(Math.round(performance.timeOrigin + now))
      if (trace) {
        if (obs.height !== el.videoHeight) log('display', el.videoHeight)
        if (now - obs.last > 500) log('display gap', Math.round(now - obs.last))
        obs.height = el.videoHeight
      }
      if (obs.last) obs.gap = Math.max(obs.gap, now - obs.last)
      obs.last = now
      obs.count++
      el.requestVideoFrameCallback(measure)
    }
    el.requestVideoFrameCallback(measure)
  }, true)
}

async function sample() {
  const pcs = window.pcs.filter(pc => pc.connectionState === 'connected')
  const stats = await Promise.all(pcs.map(pc => pc.getStats()))
  const videos = [...document.querySelectorAll('.tile:not(.tile-self):not(.tile-screen) video')]
    .map(el => window.frameCounts.get(el)).filter(o => o?.count)
  const result = { links: pcs.length, attempts: window.pcs.length, stalls: window.stalls, audio: 0, energy: {}, concealed: 0, samples: 0,
    lost: 0, received: 0, sending: 0, hw: 0, frames: 0, encoded: 0, decoded: 0, bytes: 0,
    height: [], codecs: [], video: videos.length, gap: 0, times: window.cameraTimes,
    heap: performance.memory?.usedJSHeapSize, previewHeight: window.preview.height, preview: window.preview.count }
  window.stalls = { count: 0, worst: 0 }
  for (const obs of videos) {
    result.frames += obs.priorFrames + obs.count
    result.gap = Math.max(result.gap, obs.gap, performance.now() - obs.last)
    obs.gap = 0
  }
  const screen = document.querySelector('.tile-screen video')
  if (screen) {
    result.shareFrames = screen.getVideoPlaybackQuality().totalVideoFrames
    result.shareHeight = screen.videoHeight
    result.shareRate = screen.srcObject?.getVideoTracks()[0]?.getSettings().frameRate
  }
  for (const [i, report] of stats.entries()) for (const r of report.values()) {
    if (r.type === 'inbound-rtp') {
      result.lost += r.packetsLost || 0
      result.received += r.packetsReceived || 0
      if (r.kind === 'audio') {
        result.audio++
        // A renegotiation can leave a former inbound SSRC in getStats.
        // Keep all counters, but require fresh energy on each live path.
        result.energy[window.pcs.indexOf(pcs[i]) + '/' + r.id] = r.totalAudioEnergy || 0
        result.concealed += r.concealedSamples || 0
        result.samples += r.totalSamplesReceived || 0
      } else result.decoded += r.framesDecoded || 0
    }
    if (r.type === 'outbound-rtp' && r.kind === 'video' && r.framesEncoded && r.active !== false && report.get(r.mediaSourceId)) {
      result.sending++
      result.hw += Number(r.powerEfficientEncoder === true)
      result.encoded += r.framesEncoded
      result.bytes += r.bytesSent
      result.height.push(r.frameHeight)
      result.codecs.push(report.get(r.codecId)?.mimeType || '?')
    }
  }
  return result
}

export async function run({ browser, makePage, home, joined, load, local }) {
  const archive = process.env.RECORDING_ARCHIVE
  if (stress) await checkOutput(archive)
  if (local) {
    for (const key in local.counters) local.counters[key] = 0
    for (const set of [local.ids, local.sameRoute, local.payloads]) set.clear()
  }
  const client = await browser.newBrowserCDPSession()
  const processes = async () => (await client.send('SystemInfo.getProcessInfo')).processInfo
  const pages = await Promise.all(Array.from({ length: size }, () => makePage()))
  const [host, ...others] = pages
  let conditions, network
  if (process.env.LOSS) {
    // Register before the first connection. Changing the browser's network
    // state later can leave existing UDP sockets completely unaffected.
    const last = pages.at(-1)
    network = await last.context().newCDPSession(last)
    await network.send('Network.enable')
    conditions = params => network.send('Network.emulateNetworkConditionsByRule',
      { offline: false, matchedNetworkConditions: params ? [{ urlPattern: '', ...params }] : [] })
    await conditions({ latency: 1, downloadThroughput: -1, uploadThroughput: -1 })
  }
  const all = task => Promise.all(pages.map(task))
  const read = () => all(page => page.evaluate(sample))
  const microphonesHeard = (before, after) => after.map((row, i) =>
    Object.entries(row.energy).filter(([id, level]) => level > (before[i].energy[id] || 0)).length)
  const wait = ms => host.waitForTimeout(ms)
  await all(async page => {
    page.setDefaultTimeout(timeout)
    if (process.env.VIEW_WIDTH) await page.setViewportSize({ width: Number(process.env.VIEW_WIDTH), height: 800 })
    await page.addInitScript(instrument, { trace: traceVideo, startRate: initialRate, retainRate: process.env.RETAIN_RATE === '1' })
  })
  await load(host, home)
  joined.add(host)
  await host.click('#open-create')
  await host.click('#invite-button')
  await host.click('#copy-guest')
  const link = await host.evaluate(() => window.copied)
  await host.click('#links-dialog [data-close=links-dialog]')
  if (liveJoin) {
    await host.click('#mic-button')
    if (cameras) {
      await host.click('#camera-button')
      await host.waitForFunction(() => window.preview.count > 0)
    }
  }
  await Promise.all(others.map(async (page, i) => {
    await load(page, link)
    await page.fill('#display-name', 'Viewer ' + (i + 1))
    assert.equal(await page.evaluate(() => window.pcs.length), 0)
    if (process.env.MISS_DIRECT && i === others.length - 1) {
      // This one participant loses their direct setup messages. All the
      // usual public fallback logic must work against the local fixtures.
      await page.evaluate(async () => {
        const { CallDiscovery } = await import('./call-discovery.js')
        CallDiscovery.prototype.receive = () => {}
      })
    }
  }))
  const start = Date.now()
  let lastJoinAt
  await Promise.all(others.map(async (page, i) => {
    if (process.env.JOIN_GAP) await wait(i * Number(process.env.JOIN_GAP))
    if (liveJoin) {
      if (i + 1 < mics) {
        await page.click('#preview-mic')
        await page.waitForSelector('#preview-mic[aria-pressed=true]')
      }
      if (i + 1 < cameras) {
        await page.click('#preview-camera')
        await page.waitForFunction(() => document.querySelector('#preview-video').videoWidth > 0)
      }
      assert.equal(await page.evaluate(() => window.pcs.length), 0)
    }
    if (lateViewer && page === pages.at(-1)) {
      const sources = pages.slice(0, cameras)
      try {
        await Promise.all(sources.map(p => p.waitForFunction(n =>
          window.pcs.filter(pc => pc.connectionState === 'connected').length === n && window.preview.height === 240,
        (size - 2) * 2)))
      } catch (error) {
        log({ stage: 'precondition', sources: await Promise.all(sources.map(p => p.evaluate(() => ({
          links: window.pcs.filter(pc => pc.connectionState === 'connected').length,
          height: window.preview.height, attempts: window.pcs.length
        })))) })
        throw error
      }
      await wait(2000)
      await Promise.all(sources.map(p => p.evaluate(() => { window.lateSizes = [] })))
      lastJoinAt = Date.now()
    }
    joined.add(page)
    await page.click('#join-button')
  }))
  const connections = () => all(page => page.waitForFunction(n =>
    window.pcs.filter(pc => pc.connectionState === 'connected').length === n, 2 * (size - 1)))
  const heard = () => all((page, i) => page.waitForFunction(n => [...document.querySelectorAll('.media-audio')]
    .filter(el => el.srcObject && !el.paused && el.currentTime > 0).length === n, mics - Number(i < mics)))
  const seen = () => all((page, i) => page.waitForFunction(n =>
    [...document.querySelectorAll('.tile:not(.tile-self):not(.tile-screen) video')].filter(el =>
      el.srcObject && el.srcObject === window.frameCounts.get(el)?.stream && window.frameCounts.get(el).count).length === n,
  cameras - Number(i < cameras)))
  const measure = async (stage, duration = seconds, repeat = 1) => {
    const before = await read()
    const cpu = await processes()
    const hardware = sampleHardware(cpu, duration)
    const t = performance.now()
    await wait(duration * 1000)
    const after = await read()
    const elapsed = (performance.now() - t) / 1000
    const current = await processes()
    const cores = items => round(items.reduce((sum, item) => {
      const prev = cpu.find(p => p.id === item.id)
      return sum + (prev ? item.cpuTime - prev.cpuTime : 0)
    }, 0) / elapsed)
    // A reconnect can remove entire RTP counters. Keep link counts and the
    // failure, but never report a negative rate for an interrupted sample.
    const continuous = after.every((row, i) => row.links === 2 * (size - 1) && row.links === before[i].links &&
      row.attempts === before[i].attempts && row.video === before[i].video && row.audio === before[i].audio)
    const delta = key => continuous && after.every((row, i) => row[key] >= before[i][key])
      ? total(after, key) - total(before, key) : NaN
    const count = total(after, 'video')
    const audio = mics * (size - 1)
    const progressing = microphonesHeard(before, after)
    const audible = progressing.reduce((sum, n) => sum + n, 0)
    log({ stage, repeat, continuous, elapsed: round(elapsed), cores: cores(current), gpuProcessCores: cores(current.filter(p => p.type === 'GPU')),
      attempts: total(after, 'attempts'), stalls: total(after.map(a => a.stalls), 'count'),
      worstUi: Math.round(Math.max(...after.map(a => a.stalls.worst))),
      ...(stage === 'screen' && {
        hostUi: Math.round(after[0].stalls.worst), captureRate: after[0].shareRate,
        shareHeight: midpoint(after.slice(1).map(r => r.shareHeight)),
        shareFps: round((total(after.slice(1), 'shareFrames') - total(before.slice(1), 'shareFrames')) / (size - 1) / elapsed)
      }),
      previewHeight: midpoint(after.map(a => a.previewHeight).filter(Boolean)), previewFps: cameras ? round(delta('preview') / cameras / elapsed) : null,
      heapMB: round(total(after, 'heap') / 1048576), links: total(after, 'links'), audio: audible,
      inactiveAudio: total(after, 'audio') - audible,
      audioSecondsPerPath: round(delta('samples') / (48000 * audio)), missingPct: round(100 * delta('concealed') / delta('samples')),
      packetLossPct: round(100 * delta('lost') / (delta('received') + delta('lost'))),
      video: count, encoders: total(after, 'sending'), hw: total(after, 'hw'),
      codecs: [...new Set(after.flatMap(p => p.codecs))],
      kbps: round(delta('bytes') / (125 * elapsed)), height: midpoint(after.flatMap(p => p.height)),
      displayedFps: count ? round(delta('frames') / count / elapsed) : null,
      worstGap: Math.round(Math.max(...after.map(p => p.gap))), decoded: delta('decoded'), encoded: delta('encoded'),
      ...local?.counters, ...await hardware })
    if (['gallery', 'saver', 'saver-off', 'rejoined', 'focused', 'screen'].includes(stage)) {
      assert.equal(total(after, 'links'), 2 * size * (size - 1), 'A lobby or call connection dropped')
      assert.deepEqual(progressing, pages.map((_, i) => mics - Number(i < mics)), 'Unexpected active microphone count by receiver')
      assert.equal(count, cameras * (size - 1), 'Camera stopped playing')
      assert.ok(after.every((row, index) => row.samples > before[index].samples), 'No new audio samples at a receiver')
      if (stage === 'saver') {
        assert.equal(total(after, 'sending'), count, 'Missing outgoing camera statistics')
        assert.ok(after.every(row => row.height.every(h => h <= 360)), 'Uncapped camera')
      }
    }
    if (stress && ['focused', 'screen', 'rejoined'].includes(stage)) {
      assert.ok(await all(page => page.isVisible('#record-bar[data-phase=live]')).then(rows => rows.every(Boolean)), 'Lost recording notice')
      if (repeat < repeats) await measure(stage, duration, repeat + 1)
    }
  }
  try {
    await connections()
    const meshMs = Date.now() - start
    const joinedStats = await all(page => page.evaluate(() => ({
      attempts: window.pcs.length, worst: window.stalls.worst, ms: performance.now() - window.clickTime
    })))
    log({ stage: 'mesh', ms: meshMs, width: host.viewportSize().width, attempts: total(joinedStats, 'attempts'),
      worstUi: Math.round(Math.max(...joinedStats.map(a => a.worst))), lastJoin: Math.round(joinedStats.at(-1).ms),
      ...local?.counters })
    if (local && process.env.RELAY_COUNTS) log({ stage: 'unique', events: local.counters.events,
      ids: local.ids.size, messages: local.payloads.size, routes: local.sameRoute.size })
    if (!liveJoin) await Promise.all(pages.slice(0, mics).map(page => page.click('#mic-button')))
    await heard()
    log({ stage: 'all-hearing', ms: Date.now() - start, ...local?.counters })
    if (process.env.SOFTWARE) await all(page => page.evaluate(() => {
      const input = document.querySelector('#hardware-encoding')
      input.checked = false
      input.dispatchEvent(new Event('change', { bubbles: true }))
    }))
    if (process.env.BLUR) {
      await host.click('#settings-button')
      await host.waitForSelector('#background-mode option[value=blur]:enabled', { state: 'attached' })
      await host.selectOption('#background-mode', 'blur')
      await host.keyboard.press('Escape')
    }
    const restrict = () => conditions({ latency: 40, downloadThroughput: Number(process.env.DOWN_BYTES || 250000),
      uploadThroughput: 125000, packetLoss: Number(process.env.LOSS), packetQueueLength: 50 })
    if (earlyLoss) {
      await restrict()
      await wait(1800)
    }
    if (traceVideo && !liveJoin) {
      log({ stage: 'before-camera', clients: await all(page => page.evaluate(async () => {
        const stats = await Promise.all(window.pcs.filter(pc => pc.connectionState === 'connected').map(pc => pc.getStats()))
        return stats.flatMap(reports => [...reports.values()].filter(r => r.type === 'candidate-pair' && r.nominated)
          .map(r => ({ rtt: r.currentRoundTripTime, outgoing: r.availableOutgoingBitrate,
            audio: [...reports.values()].some(r => r.type === 'outbound-rtp' && r.kind === 'audio'),
            sent: r.bytesSent, received: r.bytesReceived })))
      })) })
    }
    const on = liveJoin ? start : Date.now()
    if (!liveJoin) await Promise.all(pages.slice(0, cameras).map(async (page, i) => {
      if (process.env.CAMERA_GAP) await wait(i * Number(process.env.CAMERA_GAP))
      await page.click('#camera-button')
    }))
    await seen()
    const times = (await read()).flatMap(r => r.times).map(t => t - on)
    log({ stage: 'cameras', liveJoin, first: Math.min(...times), middle: midpoint(times), last: Math.max(...times),
      count: times.length, tile: await host.evaluate(() => {
        const rect = document.querySelector('.tile')?.getBoundingClientRect()
        return rect && [Math.round(rect.width), Math.round(rect.height)]
      }) })
    await wait(2000)
    await measure(earlyLoss ? 'restricted' : 'gallery')
    if (lateViewer) {
      const sources = await Promise.all(pages.slice(0, cameras).map(p => p.evaluate(() => window.lateSizes)))
      const firstFrames = await pages.at(-1).evaluate(() => window.cameraTimes)
      log({ stage: 'late', receivedMs: firstFrames.map(t => t - lastJoinAt),
        sources: sources.map(rows => rows.map(r => [r.at - lastJoinAt, r.height, r.frames])) })
    }
    if (process.env.SAVER_COMPARE === '1') {
      // Change both ends of the same live streams. Retain all the audio
      // checks and leave time for the effects pipeline to resize.
      for (const enabled of [true, false]) {
        const before = await read()
        await all(page => page.evaluate(value => {
          const input = document.querySelector('#data-saver')
          if (input.checked !== value) input.click()
          if (input.checked !== value) throw new Error('Data saver did not toggle')
        }, enabled))
        await wait(5000)
        const after = await read()
        log({ stage: 'saver-switch', enabled, worstGap: Math.round(Math.max(...after.map(p => p.gap))),
          worstUi: Math.round(Math.max(...after.map(p => p.stalls.worst))),
          audio: microphonesHeard(before, after).reduce((sum, n) => sum + n, 0), video: total(after, 'video') })
        assert.ok(after.every((row, i) => row.samples > before[i].samples && row.attempts === before[i].attempts),
          'Interrupted audio or reconnection during Data saver change')
        await measure(enabled ? 'saver' : 'saver-off')
      }
    }
    if (process.env.MIC_RENEGOTIATE === '1') {
      for (const page of [host, others[0]]) {
        await read()
        const start = Date.now()
        await page.click('#mic-button')
        await page.waitForSelector('#mic-button[aria-pressed=false]')
        await wait(1250)
        await page.click('#mic-button')
        await heard()
        await wait(6000)
        const stats = await read()
        log({ stage: 'mic', sender: page === host, elapsed: Date.now() - start,
          worstGap: Math.round(Math.max(...stats.map(p => p.gap))), streams: total(stats, 'video') })
      }
    }
    if (traceVideo) {
      const traces = await all(page => page.evaluate(() => window.videoTimeline))
      log({ stage: 'video trace', entries: traces.flatMap((rows, i) => rows.map(([t, ...args]) =>
        [t - on, i, ...args])).sort((a, b) => a[0] - b[0]) })
    }
    if (process.env.CHECK_EXPAND) {
      assert.ok(cameras === 1 && size >= 3 && size <= 8)
      const viewer = others[0]
      const large = size >= 7 ? 540 : process.env.BLUR ? 720 : size === 3 ? 1080 : 900
      const small = size >= 6 ? 240 : 480
      const tile = viewer.locator('.tile:not(.tile-self)').filter({ has: viewer.locator('video:not([hidden])') }).first()
      await host.waitForFunction(height => window.preview.height === height, small)
      await viewer.evaluate(() => { window.galleryVideo = [...document.querySelectorAll('.tile:not(.tile-self) video')].find(el => el.srcObject) })
      await host.evaluate(() => {
        const start = performance.now()
        window.expandStats = []
        window.adjustedScales = []
        const apply = RTCRtpSender.prototype.setParameters
        RTCRtpSender.prototype.setParameters = function (params) {
          const setting = params.encodings[0]
          if (this.track?.kind === 'video') window.adjustedScales.push([Math.round(performance.now() - start),
            window.pcs.findIndex(pc => pc.getSenders().includes(this)),
            Math.round(1000 * setting?.scaleResolutionDownBy) / 1000, setting?.maxFramerate])
          return apply.call(this, params)
        }
        let pending = false
        window.inspectExpansion = setInterval(async () => {
          if (pending) return
          pending = true
          const stats = await Promise.all(window.pcs.filter(pc => pc.connectionState === 'connected').map(pc => pc.getStats()))
          const row = [window.preview.height, ...stats.flatMap(r => [...r.values()].filter(v =>
            v.type === 'outbound-rtp' && v.kind === 'video' && v.framesEncoded).map(v => v.frameHeight))]
          const sizes = row.join('/')
          if (sizes !== window.expandStats.at(-1)?.[1]) window.expandStats.push([Math.round(performance.now() - start), sizes])
          pending = false
        }, 150)
      })
      await read()
      const before = Date.now()
      await tile.locator('.tile-pin').click()
      await host.waitForFunction(() => window.preview.height >= 720)
      const sourceMs = Date.now() - before
      await viewer.waitForFunction(() => window.galleryVideo.videoHeight > 360, null, { timeout: 30000 })
      const detailMs = Date.now() - before
      await viewer.waitForFunction(h => window.galleryVideo.videoHeight >= h, large, { timeout: 30000 })
      const pinMs = Date.now() - before
      const pinGap = Math.round(Math.max(...(await read()).map(p => p.gap)))
      await tile.locator('.tile-pin').click()
      await host.waitForFunction(height => window.preview.height === height, small)
      await viewer.waitForFunction(() => window.galleryVideo.videoHeight >= 120 && window.galleryVideo.videoHeight <= 324)
      const restoreMs = Date.now() - before - pinMs
      await host.locator('.tile-self .tile-fullscreen').click()
      await host.waitForFunction(() => window.preview.height >= 720)
      await host.waitForSelector('body.meeting-fullscreen-active')
      await host.locator('.tile-self .tile-fullscreen').evaluate(b => b.click())
      await host.waitForFunction(height => window.preview.height === height, small)
      await wait(1600)
      const restoreGap = Math.round(Math.max(...(await read()).map(p => p.gap)))
      assert.equal(await host.evaluate(() => window.preview.stream.active), true)
      assert.equal(await viewer.evaluate(() => window.galleryVideo.isConnected && window.galleryVideo.srcObject.active), true)
      log({ stage: 'expanded', sourceMs, detailMs, pinMs, restoreMs, pinGap, restoreGap, ...await host.evaluate(() => {
        clearInterval(window.inspectExpansion)
        return { sizes: window.expandStats, scales: window.adjustedScales }
      }) })
    }
    if (process.env.LOSS) {
      if (!earlyLoss) {
        await restrict()
        await measure('restricted')
      }
      await conditions(null)
      await network.detach()
      await measure('restored')
    }
    if (stress) {
      await host.click('#more-button')
      await host.click('#record-open')
      await host.click('#record-start')
      await all(page => page.waitForSelector('#record-bar[data-phase=live]'))
      if (cameras) {
        const target = others[0].locator('.tile:not(.tile-self)').filter({ has: others[0].locator('video:not([hidden])') }).first()
        await target.locator('.tile-pin').click()
        await target.locator('.tile-fullscreen').click()
        await others[0].waitForSelector('body.meeting-fullscreen-active')
        await measure('focused')
        await target.locator('.tile-fullscreen').evaluate(b => b.click())
        await target.locator('.tile-pin').click()
      }
      for (const rate of shareRates || [null]) {
        if (rate != null) await host.evaluate(rate => { window.shareRate = rate }, rate)
        await host.click('#screen-button')
        const shareStart = Date.now()
        await host.click('#start-share')
        await all(page => page.waitForFunction(() => document.querySelector('.tile-screen video')?.videoWidth > 0))
        log({ stage: 'share-start', rate, ms: Date.now() - shareStart })
        await measure('screen')
        await host.click('#stop-sharing')
        await all(page => page.waitForSelector('.tile-screen', { state: 'detached' }))
        if (shareRates) await wait(2500)
      }
      const returning = pages.at(-1)
      await returning.reload()
      await returning.click('#join-button')
      await returning.waitForSelector('#record-bar[data-phase=live]')
      if (mics === size) await returning.click('#mic-button')
      if (cameras === size) await returning.click('#camera-button')
      await connections()
      await heard()
      await seen()
      await measure('rejoined')
      await host.click('#record-bar')
      await host.click('#record-stop')
      await host.waitForSelector('#recordings-dialog')
      const tracks = await host.locator('#recordings-list select option').count()
      assert.equal(tracks, mics + 1, 'One mix and one track per microphone')
      const exportStart = Date.now()
      const [download] = await Promise.all([host.waitForEvent('download'), host.click('[data-record=zip]')])
      assert.equal(await download.failure(), null)
      if (archive) await saveOutput(download, archive)
      await host.click('#recordings-dialog .button[data-close="recordings-dialog"]')
      log({ stage: 'archive', tracks, exportMs: Date.now() - exportStart })
    }
    await host.click('#leave-button')
    await host.click('#end-meeting')
    await all(page => page.waitForSelector('#call', { state: 'hidden' }))
  } catch (error) {
    log({ stage: 'failed', ...local?.counters, state: await Promise.race([read().catch(() => null), wait(3000).then(() => null)]) })
    throw error
  } finally { await client.detach() }
}
