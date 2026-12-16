// Exercise the real guest preview without opening a camera or joining a call.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInvite } from '../invite.js'

const { chromium, devices } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const root = resolve(process.env.MEETING_ROOT || fileURLToPath(new URL('../', import.meta.url)))
const home = 'http://127.0.0.1:4173/meet/'
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined })

function syntheticCamera(portrait) {
  const canvas = document.createElement('canvas')
  const ctx = canvas.getContext('2d')
  let tick = 0
  function draw() {
    ctx.fillStyle = '#202020'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = '#eee'
    for (let x = tick++ % 40 - 40; x < canvas.width; x += 40) ctx.fillRect(x, 0, 20, canvas.height)
  }
  window.orient = vertical => {
    canvas.width = vertical ? 540 : 960
    canvas.height = vertical ? 960 : 540
    draw()
  }
  window.orient(portrait)
  window.sources = []
  window.unexpectedRequests = 0
  navigator.mediaDevices.enumerateDevices = async () => []
  navigator.mediaDevices.getUserMedia = async constraints => {
    if (constraints.audio || !constraints.video) {
      window.unexpectedRequests++
      throw new Error('Unexpected microphone request')
    }
    const stream = canvas.captureStream(20)
    const [track] = stream.getVideoTracks()
    window.sources.push(track)
    const timer = setInterval(() => track.readyState === 'ended' ? clearInterval(timer) : draw(), 50)
    return stream
  }
  // A Canvas composite with a GPU-generated mask is a different fallback.
  // Require actual finished pictures from the worker after opening the camera.
  window.composedModes = new Set()
  window.Worker = class extends Worker {
    constructor(...args) {
      super(...args)
      this.addEventListener('message', ({ data }) => {
        if (data.output instanceof ImageBitmap && !this.benchmark) window.composedModes.add(this.mode)
      })
    }
    postMessage(message, ...args) {
      if (message.backend) {
        this.mode = message.mode
        this.benchmark = message.benchmark
      }
      super.postMessage(message, ...args)
    }
  }
  // Observe every assignment, including transient leaks during setup and failure.
  const descriptor = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'srcObject')
  window.rawLeaks = 0
  Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
    ...descriptor,
    set(stream) {
      if (this.id === 'preview-video' && document.querySelector('#background-mode').value !== 'off' &&
          window.sources.includes(stream?.getVideoTracks()[0])) window.rawLeaks++
      descriptor.set.call(this, stream)
    }
  })
  // An empty striped scene should get visibly softer as the blur increases.
  const probe = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
  window.contrast = () => {
    const video = document.querySelector('#preview-video')
    if (video.readyState < 2) return null
    probe.drawImage(video, 0, 0, 300, 100)
    const pixels = probe.getImageData(0, 50, 300, 1).data
    let min = 255, max = 0
    for (let i = 0; i < pixels.length; i += 4) {
      min = Math.min(min, pixels[i])
      max = Math.max(max, pixels[i])
    }
    return max - min
  }
}

async function check(mobile) {
  const context = await browser.newContext({
    ...(mobile ? devices['Pixel 7'] : {}), locale: 'en-US', serviceWorkers: 'block'
  })
  const page = await context.newPage()
  const errors = []
  const fallbackAssets = []
  let blockModels = false
  page.on('pageerror', error => errors.push(error.message))
  await context.route('**/*', route => {
    const url = route.request().url()
    if (!url.startsWith(home)) {
      errors.push('Unexpected external request')
      return route.abort()
    }
    const path = resolve(root, url.slice(home.length).split(/[?#]/)[0] || 'index.html')
    if (!path.startsWith(root + sep)) return route.abort()
    if (url.includes('/mediapipe/') || url.endsWith('.wasm')) fallbackAssets.push(url.slice(home.length))
    if (blockModels && /\.(bin|tflite)$/.test(path)) return route.fulfill({ status: 503 })
    return route.fulfill({ path })
  })
  await page.routeWebSocket(/.*/, route => {
    errors.push('Unexpected discovery relay')
    route.close()
  })
  await page.addInitScript(syntheticCamera, mobile)
  const settings = async () => {
    await page.click('#entry-settings')
    await page.click('#camera-settings-tab')
  }
  const done = () => page.click('#settings-dialog .button-primary[data-close]')
  const mode = page.locator('#background-mode')
  const status = page.locator('#background-status')
  async function compare() {
    if (mobile) return
    const available = await page.evaluate(async () => {
      const adapter = await navigator.gpu?.requestAdapter()
      return Boolean(adapter && !adapter.info?.isFallbackAdapter)
    })
    if (!available) return
    await page.click('#compare-renderers')
    await page.waitForSelector('#comparison-status:is([data-state="active"],[data-state="error"])')
    const result = await page.textContent('#comparison-status')
    assert.match(result, /^Selected (WebGL 2|WebGPU) for blur\./)
    console.log(result)
    return result.includes('WebGPU') ? /WebGPU/ : /WebGL 2/
  }
  async function active(portrait, backend = /WebGL 2|WebGPU/) {
    await page.waitForSelector('#background-status:is([data-state="active"],[data-state="error"])', { state: 'attached' })
    const label = await status.textContent()
    assert.equal(await status.getAttribute('data-state'), 'active', label)
    assert.match(label, backend)
    assert.doesNotMatch(label, /Canvas/)
    await page.waitForFunction(vertical => {
      const video = document.querySelector('#preview-video')
      return video.videoWidth && video.currentTime > .15 &&
        (video.videoWidth < video.videoHeight) === vertical && window.contrast() > 5
    }, portrait)
    return label
  }
  async function released() {
    await page.waitForFunction(() => !document.querySelector('#preview-video').srcObject &&
      window.sources.length && window.sources.every(track => track.readyState === 'ended'))
    assert.equal(await page.evaluate(() => window.rawLeaks), 0)
  }
  try {
    const { guestUrl } = await createInvite({}, home)
    await page.goto(guestUrl)
    await settings()
    assert.equal(await mode.inputValue(), 'off')
    await mode.selectOption('blur')
    assert.ok(await page.isChecked('#background-gpu'))
    assert.ok(await page.isChecked('[name="blur-level"][value="low"]'))
    const selected = await compare()
    assert.equal(await page.evaluate(() => window.sources.length), 0)
    await done()
    await page.click('#preview-camera')
    const renderer = await active(mobile, selected)
    const low = await page.evaluate(() => {
      window.firstTrack = document.querySelector('#preview-video').srcObject.getVideoTracks()[0]
      return window.contrast()
    })
    assert.ok(low > 90, 'Low blur should preserve the broad stripes')
    await settings()
    await page.check('[name="blur-level"][value="very-high"]')
    await page.waitForFunction(low => (window.contrast() ?? Infinity) < low * .6, low)
    assert.ok(await page.evaluate(() => window.firstTrack === document.querySelector('#preview-video').srcObject.getVideoTracks()[0]))
    await page.check('[name="blur-level"][value="low"]')
    await page.waitForFunction(low => window.contrast() > low * .75, low)
    await page.evaluate(portrait => window.orient(portrait), !mobile)
    await active(!mobile)
    await mode.selectOption('replace')
    await active(!mobile)
    assert.deepEqual(await page.evaluate(() => [...window.composedModes]), ['blur', 'replace'])
    assert.deepEqual(fallbackAssets, [], 'Full GPU video should not download MediaPipe or WASM')
    assert.equal(await page.evaluate(() => window.firstTrack.readyState), 'ended')
    if (!mobile) {
      await page.uncheck('#background-gpu')
      await active(!mobile, /CPU/)
    }
    await mode.selectOption('off')
    await page.waitForFunction(() => document.querySelector('#preview-video').srcObject?.getVideoTracks()[0] === window.sources[0])
    assert.equal(await page.evaluate(() => window.sources.length), 1)
    await done()
    await page.click('#preview-camera')
    await released()

    // A complete model outage must leave the raw camera off.
    blockModels = true
    await settings()
    await mode.selectOption('blur')
    await page.check('#background-gpu')
    await done()
    await page.click('#preview-camera')
    await page.waitForSelector('#background-status[data-state="error"]', { state: 'attached' })
    await released()
    assert.equal(await page.evaluate(() => window.unexpectedRequests), 0)
    assert.deepEqual(errors, [])
    console.log(JSON.stringify({ device: mobile ? 'Pixel 7 emulation' : 'desktop', renderer, passed: true }))
  } finally {
    await context.close()
  }
}

try {
  await check(false)
  await check(true)
} finally {
  await browser.close()
}
