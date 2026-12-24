// Use the real meeting shell, worker, detector and CSP. No devices or signaling.
// Optionally point FRAMING_CLIP at the off-center VCD clip 14 from framing21.md.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const root = resolve(process.env.MEETING_ROOT || fileURLToPath(new URL('../', import.meta.url)))
const home = 'http://127.0.0.1:4173/meet/'
const clip = process.env.FRAMING_CLIP
const html = (await readFile(resolve(root, 'index.html'), 'utf8'))
  .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
  .replace(/<link\b[^>]*>/gi, tag => tag.includes('rel="stylesheet"') ? tag : '')
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined, args: ['--disable-gpu'] })

async function check(width, height) {
  const context = await browser.newContext({ viewport: { width, height }, serviceWorkers: 'block' })
  const page = await context.newPage()
  const requests = [], errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  await context.route('**/*', route => {
    const url = route.request().url()
    if (!url.startsWith(home)) {
      errors.push('Unexpected network request')
      return route.abort()
    }
    const key = url.slice(home.length)
    if (!key) return route.fulfill({ contentType: 'text/html', body: html })
    if (clip && key === 'clip.mp4') return route.fulfill({ path: clip, contentType: 'video/mp4' })
    if (key.includes('framing')) requests.push(key)
    const path = resolve(root, key)
    if (!path.startsWith(root + sep)) return route.abort()
    return route.fulfill({ path })
  })
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.goto(home)
  const size = await page.evaluate(async withClip => {
    const { CallView } = await import('./call-view.js')
    document.querySelector('#entry').hidden = true
    document.querySelector('#call').hidden = false
    document.body.classList.add('is-in-call')
    const fixture = window.fixture = { workers: 0, samples: 0, max: 0 }
    window.Worker = class extends Worker {
      constructor(...args) {
        super(...args)
        fixture.max = Math.max(fixture.max, ++fixture.workers)
        this.addEventListener('message', ({ data }) => {
          if (data.type === 'stop') throw Error('Detector failed')
          if (data.type !== 'view') return
          if (Object.keys(data.view).sort().join() !== 'at,motion,next,position') throw Error('Unexpected worker data')
          fixture.samples++
        })
      }
      set onmessage(handler) {
        if (!handler) { super.onmessage = null; return }
        super.onmessage = event => {
          if (event.data.type === 'view' && !fixture.delayed) {
            fixture.delayed = true
            setTimeout(() => handler(event), 320)
          } else handler(event)
        }
      }
      postMessage(data, ...rest) {
        if (data.type === 'sample' && data.reset !== undefined) fixture.restarted = data.reset
        super.postMessage(data, ...rest)
      }
      terminate() {
        fixture.workers--
        super.terminate()
      }
    }
    let stream
    if (withClip) {
      const video = fixture.source = document.createElement('video')
      video.src = URL.createObjectURL(await (await fetch('clip.mp4')).blob())
      video.loop = video.muted = video.playsInline = true
      await video.play()
      // Clip 14's eyes are at roughly 60% of source width, now inside the
      // quiet area. Start centered, then cross the right edge after idle.
      const canvas = document.createElement('canvas')
      canvas.width = 960
      canvas.height = 540
      const ctx = canvas.getContext('2d')
      fixture.shift = -.10
      setInterval(() => {
        ctx.clearRect(0, 0, canvas.width, canvas.height)
        ctx.drawImage(video, fixture.shift * canvas.width, 0, canvas.width, canvas.height)
      }, 65)
      stream = canvas.captureStream(15)
    } else {
      const canvas = document.createElement('canvas')
      canvas.width = 640
      canvas.height = 360
      const ctx = canvas.getContext('2d')
      let i = 0
      setInterval(() => {
        ctx.fillStyle = i++ % 2 ? '#555' : '#666'
        ctx.fillRect(0, 0, canvas.width, canvas.height)
      }, 65)
      stream = canvas.captureStream(15)
    }
    const session = { selfPeerId: 'local', participants: [{ peerId: 'peer', name: 'Guest' }] }
    const media = { remote: new Map([['peer', { camera: { stream } }]]), speaking: new Set() }
    const redraw = fixture.redraw = () => call.renderTiles(session, media)
    const call = fixture.call = new CallView({ onPin: redraw })
    redraw()
    const video = fixture.video = document.querySelector('#stage .tile video')
    fixture.alive = () => video.srcObject === stream && !video.paused && stream.active
    await video.play()
    await new Promise(resolve => video.requestVideoFrameCallback(resolve))
    await new Promise(resolve => requestAnimationFrame(resolve))
    return [video.clientWidth, video.clientHeight]
  }, Boolean(clip))
  assert.deepEqual(requests, [])
  await page.evaluate(() => fixture.call.setAutoFraming(true))
  await page.waitForTimeout(350)
  assert.equal(requests.some(key => /\.(bin|wasm)$/.test(key)), false)
  await page.emulateMedia({ reducedMotion: 'no-preference' })
  await page.waitForFunction(() => fixture.samples >= 2, undefined, { timeout: 7500 })
  assert.equal(await page.evaluate(() => fixture.restarted), .5)
  assert.ok(requests.includes('vendor/framing/yunet.wasm') && requests.includes('vendor/framing/yunet.bin'))
  await page.evaluate(() => fixture.redraw())
  if (clip) {
    await page.waitForFunction(() => fixture.samples >= 11, undefined, { timeout: 12000 })
    assert.equal(await page.evaluate(() => fixture.video.style.objectPosition), '')
    await page.evaluate(() => { fixture.shift = .2; fixture.moved = performance.now() })
    await page.waitForFunction(() => parseFloat(fixture.video.style.objectPosition) > 53,
      undefined, { timeout: 5000 })
    console.log('Time to pan 3% of available travel from idle (ms)', await page.evaluate(() =>
      Math.round(performance.now() - fixture.moved)))
  } else assert.equal(await page.evaluate(() => fixture.video.style.objectPosition), '')
  await page.evaluate(() => document.querySelector('.tile-fit').click())
  assert.equal(await page.evaluate(() => !fixture.workers && fixture.alive() && !fixture.video.style.objectPosition &&
    getComputedStyle(fixture.video).objectFit === 'contain'), true)
  await page.evaluate(() => document.querySelector('.tile-fit').click())
  await page.waitForFunction(() => fixture.workers === 1)
  await page.evaluate(() => fixture.video.pause())
  await page.waitForFunction(() => fixture.workers === 0 && !fixture.video.style.objectPosition)
  await page.evaluate(() => fixture.video.play())
  await page.waitForFunction(() => fixture.workers === 1)
  await page.evaluate(() => fixture.call.setAutoFraming(false))
  assert.equal(await page.evaluate(() => !fixture.workers && fixture.alive() && !fixture.video.style.objectPosition), true)
  await page.evaluate(() => fixture.call.setAutoFraming(true))
  await page.waitForFunction(() => fixture.workers === 1)
  const samples = await page.evaluate(() => {
    fixture.call.reset()
    if (fixture.workers || fixture.max !== 1 || fixture.video.style.objectPosition) throw Error('Leaked viewer')
    return fixture.samples
  })
  assert.deepEqual(errors, [])
  console.log({ viewport: [width, height], tile: size, samples, input: clip ? 'VCD' : 'synthetic' })
  await context.close()
}

try {
  await check(390, 844)
  await check(1280, 900)
} finally {
  await browser.close()
}
