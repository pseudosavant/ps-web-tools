// Synthetic media only. Exercise the effect worker and recorder while
// simulating a visibility transition and seven remote microphone sources.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve, sep } from 'node:path'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const root = resolve(process.env.MEETING_ROOT || fileURLToPath(new URL('../', import.meta.url)))
const baseline = process.argv.includes('--baseline')
const original = new Map()
if (baseline) {
  for (const name of ['media.js', 'background-effects.js']) {
    original.set(name, execFileSync('git', ['show', 'f8f392a:meet/' + name], { cwd: root }))
  }
}
const home = 'http://127.0.0.1:4173/meet/'
const browser = await chromium.launch({
  executablePath: process.env.CHROME_PATH || undefined,
  args: ['--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
})

async function sample() {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
  const counters = { levels: 0, reports: 0, metrics: 0, health: 0, updates: 0, effects: 0, frames: 0 }
  window.Worker = class extends Worker {
    postMessage(data, ...args) {
      if (data.frame && !data.warmup) counters.effects++
      super.postMessage(data, ...args)
    }
  }
  const { MeetingMedia } = await import('./media.js')
  const { createAudioRecording } = await import('./recording-audio.js')
  const canvas = document.createElement('canvas')
  canvas.width = 640
  canvas.height = 360
  const ctx = canvas.getContext('2d')
  const camera = canvas.captureStream(0).getVideoTracks()[0]
  navigator.mediaDevices.getUserMedia = async () => new MediaStream([camera])
  let n = 0
  const drawing = setInterval(() => {
    ctx.fillStyle = n++ % 2 ? '#afa' : '#aaf'
    ctx.fillRect(0, 0, 640, 360)
    camera.requestFrame()
  }, 34)
  const audio = new AudioContext()
  await audio.resume()
  const mic = audio.createMediaStreamDestination()
  const tone = audio.createOscillator()
  tone.connect(mic)
  tone.start()
  const people = Array.from({ length: 7 }, (_, i) => ({ name: 'Guest ' + i, userId: String(i), peerId: String(i) }))
  const peers = {}
  let receive, profile, outgoing
  const room = {
    getPeers: () => peers,
    makeAction: () => ({ onMessage(fn) { profile = fn; return () => {} }, async send() {} }),
    onPeerStream(fn, { replay } = {}) { if (!replay) receive = fn; return () => {} },
    onPeerJoin: () => () => {}, onPeerLeave: () => () => {},
    async addStream(stream) { outgoing = stream },
    removeStream() {},
  }
  for (const { peerId } of people) {
    const voice = new MediaStream([mic.stream.getAudioTracks()[0].clone()])
    const video = new MediaStream([camera.clone()])
    const receivers = [{
      track: voice.getAudioTracks()[0],
      getSynchronizationSources() {
        counters.levels++
        return Number(peerId) % 2 ? [] : [{ timestamp: Date.now(), audioLevel: .06 }]
      },
      async getStats() {
        counters.reports++
        return new Map([['a', { id: 'a', type: 'inbound-rtp', kind: 'audio', audioLevel: .06 }]])
      }
    }, {
      track: video.getVideoTracks()[0],
      async getStats() {
        counters.metrics++
        return new Map([['v', { id: 'v', type: 'inbound-rtp', kind: 'video', frameWidth: 640 }]])
      }
    }]
    const connection = Object.assign(new EventTarget(), {
      connectionState: 'connected', getReceivers: () => receivers,
      getSenders: () => !outgoing || peerId !== '0' ? [] : [{
        track: outgoing.getVideoTracks()[0], getParameters: () => ({ encodings: [{}] }), async setParameters() {}
      }],
      async getStats() { counters.health++; return new Map() }
    })
    peers[peerId] = { connection, voice, video }
  }
  const sessionId = 'fixture'
  const media = new MeetingMedia({ isAdmitted: () => true, getSessionId: () => sessionId })
  media.addEventListener('statschange', () => { counters.updates++; media.getState() })
  media.setVideoMetrics(true)
  media.setRoom(room)
  function request(peerId, camera, sequence) {
    const { voice, video } = peers[peerId]
    profile({ sequence, sessionId, microphoneOn: true, wants: { camera, screen: 'off' },
      sources: { audio: voice.id, camera: video.id, screen: null } }, { peerId })
  }
  for (const { peerId } of people) {
    const { voice, video } = peers[peerId]
    receive(voice, { peerId, metadata: { sessionId, kind: 'audio', source: voice.id } })
    receive(video, { peerId, metadata: { sessionId, kind: 'camera', source: video.id } })
    request(peerId, 'off', 1)
  }
  await media.setBackground({ mode: 'blur', autoContrast: true, whiteBalance: true })
  await media.toggleCamera()
  while (media.getState().background.status === 'loading') await wait(50)
  const state = media.getState()
  if (state.background.status !== 'active') throw Error('The protected camera did not start: ' + state.background.error)
  const player = document.createElement('video')
  player.muted = true
  document.body.append(player)
  player.srcObject = state.local.camera
  await player.play()
  function frame() { counters.frames++; player.requestVideoFrameCallback(frame) }
  player.requestVideoFrameCallback(frame)
  await wait(1200)
  let failed = false
  const recorder = createAudioRecording(() => { failed = true })
  await recorder.ready
  recorder.update(people, media.getState())
  const phases = {}
  async function watch(name) {
    await wait(200)
    const base = { ...counters }
    const start = performance.now()
    await wait(3100)
    const seconds = (performance.now() - start) / 1000
    const delta = Object.fromEntries(Object.entries(counters).map(([k, v]) => [k, v - base[k]]))
    phases[name] = { ...delta, fps: +(delta.frames / seconds).toFixed(1), speaking: media.getState().speaking.size }
  }
  await watch('visible')
  Object.defineProperty(document, 'hidden', { configurable: true, value: true })
  document.dispatchEvent(new Event('visibilitychange'))
  await watch('preview')
  request('0', 'normal', 2)
  await watch('viewer')
  const track = outgoing?.getVideoTracks()[0]
  if (!track?.enabled || track.readyState !== 'live') throw Error('No live camera sender')
  delete document.hidden
  document.dispatchEvent(new Event('visibilitychange'))
  await watch('returned')
  const result = await recorder.finish()
  if (failed || result.failed || result.interrupted) throw Error('Recording interrupted')
  const { mix, microphones } = result.files
  const files = [mix, ...microphones]
  let quiet = 0, windows = 0
  for (const { blob } of files) {
    const recording = await audio.decodeAudioData(await blob.arrayBuffer())
    const samples = recording.getChannelData(0)
    const span = Math.round(recording.sampleRate / 10)
    for (let i = span; i + span * 2 < samples.length; i += span) {
      windows++
      if (!samples.subarray(i, i + span).some(value => Math.abs(value) > .01)) quiet++
    }
  }
  clearInterval(drawing)
  tone.stop()
  await audio.close()
  media.dispose()
  return { renderer: state.background.backend, phases, files: files.length, windows, quiet }
}

try {
  const context = await browser.newContext({ serviceWorkers: 'block' })
  await context.route('**/*', route => {
    const url = route.request().url()
    if (!url.startsWith(home)) return route.abort()
    if (url === home) return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Media test</title>' })
    const name = url.slice(home.length).split(/[?#]/)[0]
    if (original.has(name)) return route.fulfill({ contentType: 'text/javascript', body: original.get(name) })
    const path = resolve(root, name)
    return path.startsWith(root + sep) ? route.fulfill({ path }) : route.abort()
  })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(home)
  const result = await page.evaluate(sample)
  console.log(JSON.stringify({ browser: browser.version(), baseline, ...result }))
  assert.deepEqual(errors, [])
  assert.equal(result.files, 8)
  assert.ok(result.windows > 900)
  assert.equal(result.quiet, 0)
  const { visible, preview, viewer, returned } = result.phases
  for (const row of [visible, preview, viewer, returned]) assert.ok(row.health >= 7)
  for (const row of [visible, returned]) {
    assert.ok(row.reports && row.metrics && row.updates)
    assert.equal(row.speaking, 7)
  }
  if (process.argv.includes('--verify')) {
    for (const row of [preview, viewer]) assert.equal(row.levels + row.reports + row.metrics + row.updates, 0)
    assert.ok(preview.fps > 0 && preview.fps <= 6)
    assert.ok(viewer.fps >= visible.fps * .8 && returned.fps >= visible.fps * .8)
  }
} finally {
  await browser.close()
}
