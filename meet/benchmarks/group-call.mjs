// Real mesh calls, isolated browser profiles, synthetic devices, local discovery.
// Reuse the security checks and relay fixture in join.mjs. No user data or cloud calls.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'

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
  const counters = { events: 0, received: 0, delivered: 0 }
  server.on('connection', (socket, req) => {
    const host = req.url.split('/relay/')[1]
    if (req.headers.origin !== 'http://127.0.0.1:' + port || !host || !/^[a-z0-9.-]+$/i.test(host)) return socket.close()
    handle({
      url: () => 'wss://' + host,
      onClose: cb => socket.once('close', cb),
      onMessage: cb => socket.on('message', bytes => {
        const message = bytes.toString()
        if (message.startsWith('["EVENT"')) counters.events++
        counters.received++
        cb(message)
      }),
      send: message => { counters.delivered++; socket.send(message) }
    })
  })
  return { port, counters, close() {
    for (const client of server.clients) client.terminate()
    server.close()
    http.close()
  } }
}

const size = Number(process.env.PEOPLE || 4)
const cameras = Number(process.env.CAMERAS ?? 1)
const seconds = Number(process.env.WINDOW_SECONDS || 12)
const timeout = Number(process.env.GROUP_TIMEOUT || 150000)
const stress = process.env.GROUP_STRESS === '1'
const log = fields => console.log(JSON.stringify({ size, cameras, ...fields }))
const total = (items, key) => items.reduce((n, i) => n + (i[key] || 0), 0)
const round = n => Math.round(n * 100) / 100
const midpoint = values => {
  const sorted = values.slice().sort((a, b) => a - b)
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : null
}
assert.ok(Number.isInteger(size) && size >= 2 && size <= 8)
assert.ok(Number.isInteger(cameras) && cameras >= 0 && cameras <= size)
assert.ok(seconds >= 2 && seconds <= 3600)

function instrument() {
  window.cameraTimes = []
  window.frameCounts = new WeakMap()
  const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
  navigator.mediaDevices.getDisplayMedia = () => capture({ video: true })
  document.addEventListener('playing', e => {
    const el = e.target
    if (!el.matches('.tile:not(.tile-self):not(.tile-screen) video')) return
    const stream = el.srcObject
    if (!stream || window.frameCounts.get(el)?.stream === stream) return
    const obs = { stream, count: 0, gap: 0 }
    window.frameCounts.set(el, obs)
    const measure = now => {
      if (stream !== el.srcObject || !el.isConnected || obs !== window.frameCounts.get(el)) return
      if (!obs.count) window.cameraTimes.push(Math.round(performance.timeOrigin + now))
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
  const result = { links: pcs.length, audio: 0, activeAudio: 0, concealed: 0, samples: 0,
    lost: 0, received: 0, sending: 0, hw: 0, frames: 0, encoded: 0, decoded: 0, bytes: 0,
    height: [], video: videos.length, gap: 0, times: window.cameraTimes,
    heap: performance.memory?.usedJSHeapSize }
  for (const obs of videos) {
    result.frames += obs.count
    result.gap = Math.max(result.gap, obs.gap, performance.now() - obs.last)
    obs.gap = 0
  }
  for (const report of stats) for (const r of report.values()) {
    if (r.type === 'inbound-rtp') {
      result.lost += r.packetsLost || 0
      result.received += r.packetsReceived || 0
      if (r.kind === 'audio') {
        result.audio++
        if (r.totalAudioEnergy > 0) result.activeAudio++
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
    }
  }
  return result
}

export async function run({ browser, makePage, home, joined, load, local }) {
  if (local) for (const key in local.counters) local.counters[key] = 0
  const client = await browser.newBrowserCDPSession()
  const processes = async () => (await client.send('SystemInfo.getProcessInfo')).processInfo
  const pages = await Promise.all(Array.from({ length: size }, () => makePage()))
  const [host, ...others] = pages
  const all = task => Promise.all(pages.map(task))
  const read = () => all(page => page.evaluate(sample))
  const wait = ms => host.waitForTimeout(ms)
  await all(async page => {
    page.setDefaultTimeout(timeout)
    if (process.env.VIEW_WIDTH) await page.setViewportSize({ width: Number(process.env.VIEW_WIDTH), height: 800 })
    await page.addInitScript(instrument)
  })
  await load(host, home)
  joined.add(host)
  await host.click('#open-create')
  await host.click('#invite-button')
  await host.click('#copy-guest')
  const link = await host.evaluate(() => window.copied)
  await host.click('#links-dialog [data-close=links-dialog]')
  await Promise.all(others.map(async (page, i) => {
    await load(page, link)
    await page.fill('#display-name', 'Viewer ' + (i + 1))
    assert.equal(await page.evaluate(() => window.pcs.length), 0)
    joined.add(page)
  }))
  const start = Date.now()
  await Promise.all(others.map(page => page.click('#join-button')))
  const connections = () => all(page => page.waitForFunction(n =>
    window.pcs.filter(pc => pc.connectionState === 'connected').length === n, 2 * (size - 1)))
  const heard = () => all(page => page.waitForFunction(n => [...document.querySelectorAll('.media-audio')]
    .filter(el => el.srcObject && !el.paused && el.currentTime > 0).length === n, size - 1))
  const seen = () => all((page, i) => page.waitForFunction(n =>
    [...document.querySelectorAll('.tile:not(.tile-self):not(.tile-screen) video')].filter(el =>
      el.srcObject && el.srcObject === window.frameCounts.get(el)?.stream && window.frameCounts.get(el).count).length === n,
  cameras - Number(i < cameras)))
  const measure = async (stage, duration = seconds) => {
    const before = await read()
    const cpu = await processes()
    const t = performance.now()
    await wait(duration * 1000)
    const after = await read()
    const elapsed = (performance.now() - t) / 1000
    const current = await processes()
    const cores = items => round(items.reduce((sum, item) => {
      const prev = cpu.find(p => p.id === item.id)
      return sum + (prev ? item.cpuTime - prev.cpuTime : 0)
    }, 0) / elapsed)
    const delta = key => total(after, key) - total(before, key)
    const count = total(after, 'video')
    const audio = size * (size - 1)
    log({ stage, elapsed: round(elapsed), cores: cores(current), gpuProcessCores: cores(current.filter(p => p.type === 'GPU')),
      heapMB: round(total(after, 'heap') / 1048576), links: total(after, 'links'), audio: total(after, 'activeAudio'),
      audioSecondsPerPath: round(delta('samples') / (48000 * audio)), missingPct: round(100 * delta('concealed') / delta('samples')),
      packetLossPct: round(100 * delta('lost') / (delta('received') + delta('lost'))),
      video: count, encoders: total(after, 'sending'), hw: total(after, 'hw'),
      kbps: round(delta('bytes') / (125 * elapsed)), height: midpoint(after.flatMap(p => p.height)),
      displayedFps: count ? round(delta('frames') / count / elapsed) : null,
      worstGap: Math.round(Math.max(...after.map(p => p.gap))), decoded: delta('decoded'), encoded: delta('encoded') })
  }
  try {
    await connections()
    log({ stage: 'mesh', ms: Date.now() - start, width: host.viewportSize().width, ...local?.counters })
    await all(page => page.click('#mic-button'))
    await heard()
    log({ stage: 'all-hearing', ms: Date.now() - start })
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
    const on = Date.now()
    await Promise.all(pages.slice(0, cameras).map(page => page.click('#camera-button')))
    await seen()
    const times = (await read()).flatMap(r => r.times).map(t => t - on)
    log({ stage: 'cameras', first: Math.min(...times), middle: midpoint(times), last: Math.max(...times), count: times.length })
    await wait(2000)
    await measure('gallery')
    if (process.env.LOSS) {
      const path = await pages.at(-1).context().newCDPSession(pages.at(-1))
      const conditions = matchedNetworkConditions => path.send('Network.emulateNetworkConditionsByRule',
        { offline: false, matchedNetworkConditions })
      await conditions([{ urlPattern: '', latency: 40, downloadThroughput: 250000, uploadThroughput: 125000,
        packetLoss: Number(process.env.LOSS), packetQueueLength: 50 }])
      await measure('restricted')
      await conditions([])
      await path.detach()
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
      await host.click('#screen-button')
      await host.click('#start-share')
      await all(page => page.waitForFunction(() => document.querySelector('.tile-screen video')?.videoWidth > 0))
      await measure('screen')
      await host.click('#stop-sharing')
      await all(page => page.waitForSelector('.tile-screen', { state: 'detached' }))
      const returning = pages.at(-1)
      await returning.reload()
      await returning.click('#join-button')
      await returning.waitForSelector('#record-bar[data-phase=live]')
      await returning.click('#mic-button')
      if (cameras === size) await returning.click('#camera-button')
      await connections()
      await heard()
      await seen()
      await measure('rejoined')
      await host.click('#record-bar')
      await host.click('#record-stop')
      await host.waitForSelector('#recordings-dialog')
      const tracks = await host.locator('#recordings-list select option').count()
      assert.equal(tracks, size + 1, 'One mix and one track per participant')
      const [download] = await Promise.all([host.waitForEvent('download'), host.click('[data-record=zip]')])
      assert.equal(await download.failure(), null)
      if (process.env.RECORDING_ARCHIVE) await download.saveAs(process.env.RECORDING_ARCHIVE)
      await host.click('#recordings-dialog .button[data-close="recordings-dialog"]')
      log({ stage: 'archive', tracks })
    }
    await host.click('#leave-button')
    await host.click('#end-meeting')
    await all(page => page.waitForSelector('#call', { state: 'hidden' }))
  } catch (error) {
    log({ stage: 'failed', ...local?.counters, state: await Promise.race([read().catch(() => null), wait(3000).then(() => null)]) })
    throw error
  } finally { await client.detach() }
}
