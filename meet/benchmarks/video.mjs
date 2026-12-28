// One publisher, multiple real WebRTC encoders and decoders, no external signaling or devices.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve, sep } from 'node:path'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const root = resolve(process.env.MEETING_ROOT || fileURLToPath(new URL('../', import.meta.url)))
const builds = [['current', root]]
if (process.env.BASELINE_ROOT) builds.unshift(['baseline', resolve(process.env.BASELINE_ROOT)])
const runs = Number(process.env.RUNS ?? 3)
const viewers = Number(process.env.VIEWERS ?? 6)
const duration = Number(process.env.DURATION_MS ?? 5000)
const profile = process.env.PROFILE || 'normal'
const kind = process.env.SOURCE || 'camera'
const fidelity = process.env.FIDELITY === '1'
const bitrate = Number(process.env.BITRATE_KBPS || 0)
if (kind === 'screen' && process.env.MOTION_COMPARE === '1') builds.push(['motion', root, { motion: true }])
// Compare the real opt-in path with equal-budget motion and detail
// alternatives, using the same synthetic source for every fresh sender.
if (process.env.SAVER_COMPARE === '1') {
  assert.ok(!process.env.BASELINE_ROOT, 'Run saver comparisons on a single build')
  builds.push(['saver', root, { saver: true }])
  if (kind === 'camera') builds.push(
    ['motion', root, { height: 270, frameRate: 24, bitrate: 500 }],
    ['detail', root, { height: 480, frameRate: 10, bitrate: 500 }])
}
assert.ok([runs, viewers, duration].every(n => Number.isSafeInteger(n) && n > 0))
assert.ok(['normal', 'thumbnail', 'pinned'].includes(profile) && ['camera', 'screen'].includes(kind))
const home = 'http://127.0.0.1:4173/meet/'
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || undefined,
  args: ['--disable-features=WebRtcHideLocalIpsWithMdns', '--use-fake-device-for-media-stream']
})

async function measure({ viewers, duration, kind, profile, limits, fidelity, bitrate }) {
  const { MeetingMedia } = await import('./media.js')
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  const until = async condition => {
    const deadline = performance.now() + 15000
    while (!await condition()) {
      if (performance.now() > deadline) throw new Error('Timed out starting local video')
      await wait(50)
    }
  }

  // Repeat the same moving, textured 720p scene in every trial.
  const canvas = document.createElement('canvas')
  canvas.width = 1280
  canvas.height = 720
  const ctx = canvas.getContext('2d', { alpha: false })
  const texture = document.createElement('canvas')
  texture.width = 1600
  texture.height = 720
  const paint = texture.getContext('2d')
  let seed = 12
  const random = n => ((seed = seed * 16807 % 2147483647) % n)
  for (let i = 0; i < 4500; i++) {
    paint.fillStyle = 'hsl(' + random(360) + ' 50% ' + (random(70) + 15) + '%)'
    paint.fillRect(random(1600), random(720), 8 + random(100), 8 + random(80))
  }
  let frame = 0
  function scene(target, id) {
    target.drawImage(texture, -Math.round(160 + 155 * Math.sin(id / 43)), 0)
    target.fillStyle = 'white'
    target.font = '48px sans-serif'
    target.fillText('Room to Meet ' + id, 60, 100)
    if (!fidelity) return
    // A visual frame number lets us compare the received picture against
    // the right input even when the encoder delays or skips frames.
    for (let i = 0; i < 12; i++) {
      target.fillStyle = id & (1 << i) ? 'white' : 'black'
      target.fillRect(32 * i, 0, 32, 32)
    }
  }
  const draw = () => scene(ctx, frame++)
  draw()
  const timer = setInterval(draw, 1000 / 30)
  const capture = () => Promise.resolve(canvas.captureStream(30))
  navigator.mediaDevices.getUserMedia = capture
  navigator.mediaDevices.getDisplayMedia = capture
  const pairs = Array.from({ length: viewers }, (_, i) => {
    const connection = new RTCPeerConnection({ iceServers: [] })
    const remote = new RTCPeerConnection({ iceServers: [] })
    const video = document.createElement('video')
    video.muted = video.autoplay = true
    if (fidelity && i === 0) document.body.append(video)
    remote.ontrack = ({ streams }) => { video.srcObject = streams[0] }
    return { connection, remote, video, peerId: 'viewer' + i }
  })
  const peers = Object.fromEntries(pairs.map(pair => [pair.peerId, pair]))
  let receive
  const listen = () => () => {}
  const room = {
    getPeers: () => peers,
    makeAction: () => ({
      onMessage(handler) {
        receive = handler
        return () => {}
      },
      send: async () => {}
    }),
    onPeerStream: listen, onPeerJoin: listen, onPeerLeave: listen,
    async addStream(stream, { target }) {
      const pair = peers[target]
      const { connection, remote } = pair
      if (limits?.motion) stream.getVideoTracks()[0].contentHint = 'motion'
      pair.sender = connection.addTrack(stream.getVideoTracks()[0], stream)
      for (const [from, to] of [[connection, remote], [remote, connection]]) {
        await from.setLocalDescription()
        await until(() => from.iceGatheringState === 'complete')
        await to.setRemoteDescription(from.localDescription)
      }
    },
    removeStream() {}
  }
  const sessionId = 'local-benchmark'
  const media = new MeetingMedia({ getSessionId: () => sessionId, isAdmitted: () => true })
  media.setVideoMetrics(false)
  const errors = []
  media.addEventListener('notice', event => errors.push(event.detail))
  media.setRoom(room)
  try {
    if (bitrate) await media.setQuality(kind, { bitrate })
    else if (limits?.saver) media.setDataSaver(true)
    else if (limits && !limits.motion) await media.setQuality(kind, limits)
    for (const { peerId } of pairs) {
      receive({ sessionId, sequence: 1, wants: { camera: 'off', screen: 'off', [kind]: profile },
        sources: { audio: null, camera: null, screen: null } }, { peerId })
    }
    await (kind === 'camera' ? media.toggleCamera() : media.toggleScreen())
    await until(() => {
      if (errors.length) throw new Error(errors.join(', '))
      return pairs.every(pair => pair.video.videoWidth && pair.sender.track.enabled)
    })
    const snapshot = () => Promise.all(pairs.map(async ({ sender, video }) => {
      const rtp = [...(await sender.getStats()).values()].find(report => report.type === 'outbound-rtp')
      return { ...rtp, decoded: video.getVideoPlaybackQuality().totalVideoFrames,
        cap: sender.getParameters().encodings[0].maxBitrate }
    }))
    await wait(3000)
    const samples = []
    let sampler, lastDecoded
    if (fidelity) {
      const context = () => new OffscreenCanvas(1280, 720).getContext('2d', { willReadFrequently: true })
      const input = context(), received = context()
      let last = -1
      sampler = setInterval(() => {
        received.drawImage(pairs[0].video, 0, 0, 1280, 720)
        const tag = received.getImageData(0, 16, 384, 1).data
        let id = 0
        for (let i = 0; i < 12; i++) if (tag[4 * (32 * i + 16)] > 127) id |= 1 << i
        lastDecoded = id
        if (id <= last || id >= frame || id < frame - 60) return
        last = id
        scene(input, id)
        const a = input.getImageData(128, 64, 1024, 576).data
        const b = received.getImageData(128, 64, 1024, 576).data
        let error = 0
        for (let i = 0; i < b.length; i += 4) {
          const d = .2126 * (a[i] - b[i]) + .7152 * (a[i+1] - b[i+1]) + .0722 * (a[i+2] - b[i+2])
          error += d * d
        }
        samples.push(10 * Math.log10(255 * 255 * b.length / (4 * Math.max(error, 1))))
      }, 250)
    }
    const start = await snapshot()
    await wait(duration)
    clearInterval(sampler)
    if (fidelity && samples.length < 4) throw Error('Too few decoded frames ' + JSON.stringify({ frame, lastDecoded, count: samples.length }))
    const end = await snapshot()
    const rate = key => end.reduce((sum, item, i) =>
      sum + (item[key] - start[i][key]) * 1000 / (item.timestamp - start[i].timestamp), 0)
    if (end.some((item, i) => item.decoded <= start[i].decoded || item.ssrc !== start[i].ssrc)) {
      throw new Error('A viewer stopped playing or the sender restarted')
    }
    return {
      payloadKbps: Math.round(rate('bytesSent') * 8 / 1000),
      encodeMsPerSecond: Math.round(rate('totalEncodeTime') * 1000),
      fpsPerViewer: Math.round(rate('framesEncoded') * 10 / viewers) / 10,
      capKbps: end.reduce((sum, item) => sum + item.cap, 0) / 1000,
      ...(fidelity ? { lumaPSNR: Number((samples.reduce((sum, n) => sum + n, 0) / samples.length).toFixed(2)), samples: samples.length } : {}),
      dimensions: [...new Set(end.map(item => item.frameWidth + 'x' + item.frameHeight))].join(', ')
    }
  } finally {
    clearInterval(timer)
    media.dispose()
    for (const { connection, remote } of pairs) {
      connection.close()
      remote.close()
    }
  }
}

try {
  console.log({ browser: browser.version(), viewers, profile, kind, duration, runs })
  const rows = []
  for (let run = 1; run <= runs; run++) {
    for (const [build, folder, limits] of run % 2 ? builds : [...builds].reverse()) {
      const page = await browser.newPage({ serviceWorkers: 'block' })
      page.once('pageerror', error => console.error(error.message))
      await page.route('**/*', route => {
        const url = route.request().url()
        if (url === home) return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' })
        const path = resolve(folder, url.slice(home.length))
        if (!url.startsWith(home) || !path.startsWith(folder + sep)) return route.abort()
        return route.fulfill({ path })
      })
      await page.goto(home)
      const result = await page.evaluate(measure, { viewers, duration, profile, kind, limits, fidelity, bitrate })
      await page.close()
      assert.ok(Object.values(result).every(value => typeof value === 'string' || Number.isFinite(value)))
      rows.push({ build, run, ...result })
      console.log(rows.at(-1))
    }
  }
  const median = values => {
    values.sort((a, b) => a - b)
    const mid = Math.floor(values.length / 2)
    return values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2
  }
  for (const [build] of builds) {
    const data = rows.filter(row => row.build === build)
    const keys = ['payloadKbps', 'encodeMsPerSecond', 'fpsPerViewer', 'capKbps']
    if (fidelity) keys.push('lumaPSNR')
    console.log(build, 'median', Object.fromEntries(keys.map(key => [key, median(data.map(row => row[key]))])))
  }
} finally {
  await browser.close()
}
