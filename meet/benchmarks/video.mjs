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

async function measure({ viewers, duration, kind, profile, limits }) {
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
  const draw = () => {
    ctx.drawImage(texture, -Math.round(160 + 155 * Math.sin(frame / 43)), 0)
    ctx.fillStyle = 'white'
    ctx.font = '48px sans-serif'
    ctx.fillText('Room to Meet ' + frame++, 60, 100)
  }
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
    if (limits?.saver) media.setDataSaver(true)
    else if (limits) await media.setQuality(kind, limits)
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
    const start = await snapshot()
    await wait(duration)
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
      await page.route('**/*', route => {
        const url = route.request().url()
        if (url === home) return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' })
        const path = resolve(folder, url.slice(home.length))
        if (!url.startsWith(home) || !path.startsWith(folder + sep)) return route.abort()
        return route.fulfill({ path })
      })
      await page.goto(home)
      const result = await page.evaluate(measure, { viewers, duration, profile, kind, limits })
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
    console.log(build, 'median', Object.fromEntries(keys.map(key => [key, median(data.map(row => row[key]))])))
  }
} finally {
  await browser.close()
}
