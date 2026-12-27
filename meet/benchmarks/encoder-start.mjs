// Isolate the browser from meeting discovery, UI, filtering and WebRTC renegotiation.
// All input is synthetic. No relay, STUN, remote browser or device involved.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--disable-features=WebRtcHideLocalIpsWithMdns'] })
try {
  const page = await browser.newPage()
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<video autoplay muted playsinline></video>' }))
  await page.goto('http://127.0.0.1:4173/')
  console.log(JSON.stringify({ browser: browser.version() }))
  const client = await browser.newBrowserCDPSession()
  const timeline = []
  if (process.env.ENCODER_TRACE) {
    client.on('Tracing.dataCollected', ({ value }) => {
      for (const e of value) {
        if (e.ph === 'M' && e.name === 'thread_name') timeline.push([e.tid, e.args.name])
        if (e.dur > 40000 || /InitializeEncoder|CreateVideoEncoder|InitEncode|EncodeAccelerator.*Init|^RTCPeerConnection$/.test(e.name))
          timeline.push([e.tid, e.name, e.ts, e.dur ?? 0, e.ph])
      }
    })
    await client.send('Tracing.start', { categories: 'webrtc,media,gpu,blink,disabled-by-default-webrtc,disabled-by-default-media,toplevel' })
  }
  for (const mode of (process.env.ENCODERS || 'h264,h264,vp8,default,choose,main').split(',')) {
    const result = await page.evaluate(async ({ mode, height, dwell, parallel }) => {
      const t0 = performance.now()
      const time = () => Math.round(performance.now() - t0)
      const capture = await navigator.mediaDevices.getUserMedia({ video: { height, frameRate: 30 } })
      const [track] = capture.getVideoTracks()
      const width = track.getSettings().width
      const run = async () => {
        const out = { mode, width, height, capture: time() }
        const a = new RTCPeerConnection({ iceServers: [] })
        const b = new RTCPeerConnection({ iceServers: [] })
        out.constructed = time()
        const v = document.createElement('video')
        v.autoplay = v.muted = v.playsInline = true
        document.body.append(v)
        const firstFrame = new Promise(resolve => v.requestVideoFrameCallback(() => resolve(time())))
        b.ontrack = ({ streams }) => { v.srcObject = streams[0] }
        a.onicecandidate = e => { if (e.candidate) void b.addIceCandidate(e.candidate) }
        b.onicecandidate = e => { if (e.candidate) void a.addIceCandidate(e.candidate) }
        const sender = a.addTrack(track, capture)
        const tx = a.getTransceivers()[0]
        const codecs = RTCRtpSender.getCapabilities('video').codecs
        const match = c => c.mimeType.toLowerCase() === 'video/' + (mode === 'main' ? 'h264' : mode) &&
          (mode !== 'main' || /profile-level-id=4d/i.test(c.sdpFmtpLine))
        if (!['default', 'choose'].includes(mode)) {
          if (!codecs.some(match)) throw Error('Unsupported ' + mode)
          tx.setCodecPreferences([...codecs].sort((a, b) => Number(match(b)) - Number(match(a))))
        }
        try {
          await a.setLocalDescription()
          await b.setRemoteDescription(a.localDescription)
          await b.setLocalDescription()
          await a.setRemoteDescription(b.localDescription)
          out.negotiated = time()
          const p = sender.getParameters()
          const e = p.encodings[0]
          if (mode === 'choose') e.codec = p.codecs.find(c => c.mimeType === 'video/H264')
          e.maxFramerate = 30
          e.maxBitrate = 3500000
          p.degradationPreference = 'maintain-resolution'
          await sender.setParameters(p)
          out.configured = time()
          let watching = true
          async function sample(pc, type, keys) {
            do {
              const reports = await pc.getStats()
              const r = [...reports.values()].find(r => r.type === type && r.kind === 'video')
              for (const key of keys) if (r?.[key] > 0) out[key] ??= time()
              if (keys.every(key => key in out)) return
              await new Promise(resolve => setTimeout(resolve, 75))
            } while (watching)
          }
          const progress = Promise.all([sample(a, 'outbound-rtp', ['framesEncoded', 'framesSent']),
            sample(b, 'inbound-rtp', ['framesReceived', 'framesDecoded'])])
          out.frame = await Promise.race([firstFrame, new Promise(resolve => setTimeout(() => resolve(null), 45000))])
          await new Promise(resolve => setTimeout(resolve, dwell))
          watching = false
          await progress
          const stats = await a.getStats()
          const r = [...stats.values()].find(r => r.type === 'outbound-rtp')
          const c = stats.get(r?.codecId)
          return { ...out, codec: c?.mimeType, fmtp: c?.sdpFmtpLine, encoder: r?.encoderImplementation,
            hardware: r?.powerEfficientEncoder, encoded: r?.framesEncoded, sentHeight: r?.frameHeight, bytes: r?.bytesSent }
        } finally { a.close(); b.close(); v.remove() }
      }
      try { return await Promise.all(Array.from({ length: parallel }, run)) }
      finally { track.stop() }
    }, { mode, height: Number(process.env.HEIGHT || 1080), dwell: Number(process.env.DWELL || 500), parallel: Number(process.env.COPIES || 1) })
    console.log(JSON.stringify(result))
    assert.ok(result.every(r => r.frame && r.encoded))
  }
  if (process.env.ENCODER_TRACE) {
    const done = new Promise(resolve => client.once('Tracing.tracingComplete', resolve))
    await client.send('Tracing.end')
    await done
    const names = new Map(timeline.filter(t => t.length === 2))
    const events = timeline.filter(t => t.length > 2).sort((a, b) => a[2] - b[2])
    for (const [tid, name, ts, dur, phase] of events)
      console.log(Math.round((ts - events[0][2]) / 1000), Math.round(dur / 1000), names.get(tid) || tid, name, phase)
  }
} finally { await browser.close() }
