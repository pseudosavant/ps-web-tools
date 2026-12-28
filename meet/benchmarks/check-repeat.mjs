// A meeting ends. The same two tabs immediately start a different one.
// Keep no references to retired native objects across iterations.
import assert from 'node:assert/strict'

function observe() {
  const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
  const tracks = new Set(), live = new Set(), leases = new Set()
  navigator.mediaDevices.getUserMedia = async options => {
    const stream = await capture(options)
    for (const track of stream.getTracks()) tracks.add(track)
    return stream
  }
  const original = window.AudioContext
  if (original) window.AudioContext = class extends original {
    constructor(...args) { super(...args); live.add(this) }
  }
  if (navigator.wakeLock) {
    const request = navigator.wakeLock.request.bind(navigator.wakeLock)
    navigator.wakeLock.request = async (...args) => {
      const lock = await request(...args)
      leases.add(lock)
      return lock
    }
  }
  window.checkReleased = () => {
    const result = {
      inputs: [...tracks].filter(t => t.readyState !== 'ended').length,
      contexts: [...live].filter(c => c.state !== 'closed').length,
      wake: [...leases].filter(l => !l.released).length,
      connections: window.pcs.filter(pc => pc.connectionState !== 'closed').length,
      elements: document.querySelectorAll('.tile').length,
      streams: [...document.querySelectorAll('video,audio')].filter(el => el.srcObject).length
    }
    return result
  }
  window.resetProbe = () => {
    const captured = tracks.size
    tracks.clear()
    leases.clear()
    live.clear()
    window.pcs.length = window.kdf.length = 0
    window.copied = null
    return captured
  }
}

// Optional expensive follow-up. Keep snapshots entirely in memory. Only
// print aggregate counts for a fixed list of native browser object types.
async function resources(cdp) {
  let data = ''
  const append = event => { data += event.chunk }
  cdp.on('HeapProfiler.addHeapSnapshotChunk', append)
  try { await cdp.send('HeapProfiler.takeHeapSnapshot') }
  finally { cdp.off('HeapProfiler.addHeapSnapshotChunk', append) }
  const { snapshot: { meta }, strings, nodes } = JSON.parse(data)
  const counts = { CryptoKey: 0, MediaStreamTrack: 0, RTCPeerConnection: 0, Text: 0 }
  const type = meta.node_fields.indexOf('type'), name = meta.node_fields.indexOf('name')
  const detached = meta.node_fields.indexOf('detachedness')
  for (let i = 0; i < nodes.length; i += meta.node_fields.length) {
    if (meta.node_types[type][nodes[i + type]] !== 'native') continue
    const kind = strings[nodes[i + name]]
    if (!/^(?:Text|HTML\w*Element|WebSocket|RTCPeerConnection|RTCRtp\w+|MediaStream\w*|VideoFrame|Worker|MessagePort|AudioContext|CryptoKey|EventListener|Comment|Document|HistoryItem|MutationObserver)$/.test(kind)) continue
    const key = (detached >= 0 && nodes[i + detached] === 2 ? 'detached ' : '') + kind
    counts[key] = (counts[key] || 0) + 1
  }
  return counts
}

export async function run({ makePage, home, joined, load }) {
  const rounds = Number(process.env.REPEAT_CALLS || 6)
  assert.ok(Number.isInteger(rounds) && rounds > 0 && rounds <= 200)
  const pages = [await makePage(), await makePage()]
  const [host, guest] = pages
  const sessions = []
  for (const p of pages) {
    await p.addInitScript(observe)
    await load(p, home)
    await p.waitForSelector('#open-create')
    joined.add(p)
    const cdp = await p.context().newCDPSession(p)
    await cdp.send('Performance.enable')
    sessions.push(cdp)
  }
  const measure = async (p, i) => {
    const cdp = sessions[i]
    const captured = await p.evaluate(() => window.resetProbe())
    await cdp.send('HeapProfiler.collectGarbage')
    const { metrics } = await cdp.send('Performance.getMetrics')
    const { Nodes, JSEventListeners, JSHeapUsedSize } = Object.fromEntries(metrics.map(m => [m.name, m.value]))
    return { captured, nodes: Nodes, listeners: JSEventListeners, heapKB: Math.round(JSHeapUsedSize / 1024) }
  }
  const initial = []
  for (let i = 1; i <= rounds; i++) {
    const time = Date.now()
    await host.click('#open-create')
    await host.click('#first-copy')
    const link = await host.evaluate(() => window.copied)
    await host.click('#mic-button')
    await host.click('#camera-button')
    await guest.click('#open-join')
    await guest.fill('#invite-input', link)
    await guest.press('#invite-input', 'Enter')
    if (i === 1 || process.env.RETYPE_NAME) await guest.fill('#display-name', 'Guest')
    await guest.click('#preview-mic')
    await guest.click('#join-button')
    await guest.waitForFunction(() => document.querySelector('.tile:not(.tile-self) video')?.videoWidth > 0, null, { timeout: 60000 })
    const flowing = p => p.waitForFunction(async () => {
      const element = document.querySelector('.media-audio')
      if (!element?.srcObject?.active || element.paused) return false
      for (const pc of window.pcs) {
        if (pc.connectionState !== 'connected' || !pc.getReceivers().length) continue
        for (const r of (await pc.getStats()).values()) {
          if (r.type === 'inbound-rtp' && r.kind === 'audio' && r.packetsReceived > 10 &&
              r.totalSamplesReceived - (r.concealedSamples || 0) > 4800) return true
        }
      }
      return false
    }, null, { polling: 200 })
    try {
      await Promise.all(pages.map(flowing))
    } catch (error) {
      for (const page of pages) {
        console.log('Stalled audio', JSON.stringify(await page.evaluate(async () => ({
          mic: document.querySelector('#mic-button').getAttribute('aria-pressed'),
          audio: [...document.querySelectorAll('.media-audio')].map(el => [el.paused, el.srcObject?.active]),
          counters: await Promise.all(window.pcs.map(async pc => [...(await pc.getStats()).values()]
            .filter(r => r.kind === 'audio' && r.type.endsWith('bound-rtp'))
            .map(r => [r.type, r.packetsReceived, r.totalSamplesReceived, r.concealedSamples, r.packetsSent]))),
          active: window.checkReleased(), pcs: window.pcs.map(pc => ({
            state: pc.connectionState, negotiation: pc.signalingState,
            s: pc.getSenders().map(r => r.track?.kind),
            r: pc.getReceivers().map(r => [r.track?.kind, r.track?.muted])
          }))
        }))))
      }
      throw error
    }
    const startMs = Date.now() - time
    const staleFlags = (await Promise.all(pages.map(p => p.evaluate(() => +!window.pcs.some(pc =>
      pc.getReceivers().some(r => r.track.kind === 'audio' && !r.track.muted)))))).reduce((sum, n) => sum + n)
    if (process.env.CHECK_AUDIO) {
      const levels = await Promise.all(pages.map(p => p.evaluate(async () => {
        const stream = document.querySelector('.media-audio').srcObject
        const track = stream.getAudioTracks()[0]
        const context = new AudioContext()
        const input = context.createMediaStreamSource(stream)
        const meter = context.createAnalyser()
        input.connect(meter)
        const data = new Float32Array(meter.fftSize)
        const muted = track.muted
        let peak = 0
        try {
          await context.resume()
          for (let i = 0; i < 100; i++) {
            await new Promise(resolve => setTimeout(resolve, 25))
            meter.getFloatTimeDomainData(data)
            for (const x of data) peak = Math.max(peak, Math.abs(x))
          }
          return { muted, after: track.muted, peak: Math.round(peak * 1000) }
        } finally { input.disconnect(); await context.close() }
      })))
      console.log('Signal', JSON.stringify(levels))
      assert.ok(levels.every(row => row.peak > 0), 'Received stream contained no audible samples')
    }
    await host.click('#leave-button')
    await host.click('#end-meeting')
    await Promise.all(pages.map(p => p.click('#post-home')))
    await Promise.all(pages.map(p => p.waitForSelector('#open-create')))
    const ended = Date.now()
    for (const page of pages) {
      const released = () => page.evaluate(() => window.checkReleased())
      let info = await released()
      while (Object.values(info).some(Boolean) && Date.now() - ended < 4000) {
        await page.waitForTimeout(100)
        info = await released()
      }
      assert.deepEqual(info, { inputs: 0, connections: 0, elements: 0, streams: 0, contexts: 0, wake: 0 })
    }
    const releaseMs = Date.now() - ended
    const stats = await Promise.all(pages.map(measure))
    assert.ok(stats[0].captured >= 2 && stats[1].captured >= 1)
    console.log(JSON.stringify({ round: i, startMs, staleFlags, releaseMs, stats }))
    if (process.env.CHECK_NATIVE && (i === 1 || i === rounds)) {
      if (i === rounds && process.env.SETTLE_SECONDS) await host.waitForTimeout(1000 * Number(process.env.SETTLE_SECONDS))
      for (const [j, session] of sessions.entries()) {
        const counts = await resources(session)
        if (i === 1) initial[j] = counts
        else console.log('After settling', j, { keys: counts.CryptoKey, tracks: counts.MediaStreamTrack, pcs: counts.RTCPeerConnection })
        if (i > 1) console.log('Changes', j, Object.fromEntries(Object.entries(counts)
          .filter(([k, n]) => n !== (initial[j][k] || 0))
          .map(([k, n]) => [k, [initial[j][k] || 0, n]])))
      }
    }
  }
}
