// Isolate startup, resolution and rate control from the application.
// This probe expects a synthetic monochrome 1080p30 Y4M with fresh18 markers.
// The two endpoints run in a single page without any external signaling.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { open } from 'node:fs/promises'
import { resolve } from 'node:path'
import { freshOptions, installFresh18 } from './fresh18.mjs'

const source = resolve(process.env.TEST_CAMERA)
const options = await freshOptions({ TEST_CAMERA: source, SUITE: 'call', FRESH18: 'marker' })
const { decode } = installFresh18(options)
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const rows = [131, 249, 365, 482, 601, 723, 849, 975]
const file = await open(source, 'r')
const references = []
try {
  const header = Buffer.alloc(1024)
  await file.read(header, 0, header.length, 0)
  for (let i = 0; i < options.frames; i++) {
    const pixels = []
    const offset = header.indexOf(10) + 7 + i * (1920 * 1080 * 1.5 + 6)
    for (const row of rows) {
      const line = Buffer.alloc(1920)
      assert.equal((await file.read(line, 0, 1920, offset + row * 1920)).bytesRead, 1920)
      for (let x = 0; x < 1920; x += 4) pixels.push(line[x])
    }
    references.push(pixels)
  }
} finally { await file.close() }

const round = n => Number.isFinite(n) ? Math.round(n * 100) / 100 : null
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    '--use-file-for-fake-video-capture=' + source, '--disable-features=WebRtcHideLocalIpsWithMdns'] })
try {
  const page = await browser.newPage()
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }))
  await page.goto('http://127.0.0.1:4173/')
  for (const test of process.argv.slice(2)) {
    assert.ok(['steady', 'switch', 'cap', 'start800', 'start1400', 'start2200'].includes(test))
    const result = await page.evaluate(probe, { test, rows })
    for (const stage of result.stages) {
      let sum = 0, samples = 0
      const covered = new Set()
      const scores = {}
      for (const [marker, bytes] of stage.observations) {
        const id = decode(marker)
        if (id === null || covered.has(id)) continue
        const pixels = Buffer.from(bytes, 'base64')
        const reference = references[id]
        assert.equal(pixels.length, reference.length)
        let frameError = 0
        for (let i = 0; i < pixels.length; i++) {
          const error = reference[i] - (16 + pixels[i] * 219 / 255)
          frameError += error * error
        }
        scores[id] = round(frameError / pixels.length)
        sum += frameError
        covered.add(id)
        samples += pixels.length
      }
      stage.sampled = stage.observations.length
      stage.frameIds = covered.size
      stage.psnr = samples ? round(10 * Math.log10(219 ** 2 * samples / sum)) : null
      if (process.env.BY_FRAME === '1') stage.mse = scores
      delete stage.observations
    }
    console.log(JSON.stringify({ browser: browser.version(), test, ...result }))
    assert.ok(result.stages.every(row => row.frameIds > 0), 'Did not receive marked HD frames')
  }
} finally { await browser.close() }

async function probe({ test, rows }) {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  const stream = await navigator.mediaDevices.getUserMedia({ video: {
    width: { exact: 1920 }, height: { exact: 1080 }, frameRate: { ideal: 30, max: 30 }
  } })
  const sender = new RTCPeerConnection({ iceServers: [] })
  const viewer = new RTCPeerConnection({ iceServers: [] })
  const video = document.body.appendChild(document.createElement('video'))
  video.autoplay = video.playsInline = video.muted = true
  video.width = 640
  const c = document.createElement('canvas')
  c.width = 1920
  c.height = rows.length + 1
  const ctx = c.getContext('2d', { willReadFrequently: true })
  let observations = [], lastFrame, gap = 0, first, callback, count = 0
  function measure(now) {
    callback = video.requestVideoFrameCallback(measure)
    first ??= performance.now()
    if (lastFrame) gap = Math.max(gap, now - lastFrame)
    lastFrame = now
    if (++count % 5 || video.videoWidth !== 1920 || video.videoHeight !== 1080) return
    // Read only eight strips. The first row holds the marker.
    const frame = new VideoFrame(video)
    try {
      for (const [i, y] of [36, ...rows].entries()) ctx.drawImage(frame, 0, y, 1920, 1, 0, i, 1920, 1)
    } finally { frame.close() }
    const rgba = ctx.getImageData(0, 0, c.width, c.height).data
    const cells = Array.from({ length: 15 }, (_, i) => rgba[(128 * i + 64) * 4])
    const bytes = new Uint8Array(480 * rows.length)
    for (let i = 0; i < bytes.length; i++) bytes[i] = rgba[1920 * 4 + i * 16]
    observations.push([cells, btoa(String.fromCharCode(...bytes))])
  }
  callback = video.requestVideoFrameCallback(measure)
  viewer.ontrack = event => { video.srcObject = event.streams[0] }
  sender.onicecandidate = e => { if (e.candidate) void viewer.addIceCandidate(e.candidate) }
  viewer.onicecandidate = e => { if (e.candidate) void sender.addIceCandidate(e.candidate) }
  try {
    const tx = sender.addTrack(stream.getVideoTracks()[0], stream)
    const [transceiver] = sender.getTransceivers()
    const videoCodecs = RTCRtpSender.getCapabilities('video').codecs
    const profile = code => code.sdpFmtpLine?.match(/profile-level-id=(\w+)/)?.[1]
    const initial = code => Number(code.mimeType === 'video/H264' && /^42/.test(profile(code)) &&
      code.sdpFmtpLine.includes('packetization-mode=1'))
    transceiver.setCodecPreferences([...videoCodecs].sort((a, b) => initial(b) - initial(a)))
    const configure = async (cap, alternate = false) => {
      const p = tx.getParameters()
      const e = p.encodings[0]
      p.degradationPreference = 'maintain-resolution'
      e.maxFramerate = 30
      e.maxBitrate = cap * 1000
      if (alternate) {
        const codec = p.codecs.find(c => c.mimeType === 'video/H264' && /^4d/i.test(profile(c)) &&
          c.sdpFmtpLine.includes('packetization-mode=1'))
        if (!codec) throw Error('No alternate profile')
        e.codec = codec
      }
      await tx.setParameters(p)
    }
    await configure(3500)
    const start = performance.now()
    await sender.setLocalDescription()
    await viewer.setRemoteDescription(sender.localDescription)
    await viewer.setLocalDescription()
    // Lab only. Do not send an experimental hint to another participant.
    let answer = viewer.localDescription
    if (test.startsWith('start')) {
      const hint = ';x-google-start-bitrate=' + Number(test.slice(5))
      const sdp = answer.sdp.replace(/^a=fmtp:\d+ .*profile-level-id=.*$/gm, line => line + hint)
      if (sdp === answer.sdp) throw Error('No H.264 parameters')
      answer = { type: answer.type, sdp }
    }
    await sender.setRemoteDescription(answer)
    for (let i = 0; i < 500 && !first; i++) await wait(50)
    if (!first) throw Error('No first frame')
    const snap = async () => {
      const reports = await sender.getStats()
      const r = [...reports.values()].find(r => r.type === 'outbound-rtp' && r.kind === 'video')
      return { ...r, profile: profile(reports.get(r.codecId)) }
    }
    const stages = []
    async function stage(name, duration) {
      const before = await snap()
      observations = []
      gap = 0
      await wait(duration)
      const after = await snap()
      const diff = key => after[key] - before[key]
      const seconds = diff('timestamp') / 1000
      const frames = diff('framesEncoded')
      stages.push({ name, height: after.frameHeight, profile: after.profile, hardware: after.powerEfficientEncoder,
        target: Math.round(after.targetBitrate / 1000), kbps: Math.round(8 * diff('bytesSent') / (1000 * seconds)),
        fps: Math.round(100 * frames / seconds) / 100, qp: Math.round(100 * diff('qpSum') / frames) / 100,
        gap: Math.round(gap), observations })
    }
    await wait(2500)
    await stage('before', 6100)
    gap = 0
    if (test === 'switch' || test === 'cap') await configure(2200)
    await wait(1500)
    if (test === 'switch') await configure(2200, true)
    await wait(1500)
    if (test === 'switch' || test === 'cap') await configure(3500)
    await wait(5500)
    const transitionGap = Math.round(gap)
    await stage('after', 6100)
    return { first: Math.round(first - start), transitionGap, stages }
  } finally {
    video.cancelVideoFrameCallback(callback)
    video.remove()
    sender.close()
    viewer.close()
    stream.getTracks().forEach(track => track.stop())
  }
}
