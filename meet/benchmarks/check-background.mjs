// Exercise the real guest preview without opening a camera or joining a call.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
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
  window.orient = (vertical, scale = 1) => {
    canvas.width = (vertical ? 540 : 960) * scale
    canvas.height = (vertical ? 960 : 540) * scale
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
  // Require actual finished pictures from the worker after opening the camera.
  window.composedModes = new Set()
  window.directFrames = 0
  window.Worker = class extends Worker {
    constructor(...args) {
      super(...args)
      this.addEventListener('message', ({ data }) => {
        if (data.output instanceof ImageBitmap && !this.benchmark) window.composedModes.add(this.mode)
      })
    }
    postMessage(message, ...args) {
      if (message.size && message.frame instanceof VideoFrame) window.directFrames++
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

async function check({ mobile = false, unsupported = false } = {}) {
  const context = await browser.newContext({
    ...(mobile ? devices['Pixel 7'] : {}), locale: 'en-US', serviceWorkers: 'block'
  })
  const page = await context.newPage()
  const errors = []
  const models = []
  let blockModels = false
  page.on('pageerror', error => errors.push(error.message))
  await context.route('**/*', async route => {
    const url = route.request().url()
    if (!url.startsWith(home)) {
      errors.push('Unexpected external request')
      return route.abort()
    }
    const path = resolve(root, url.slice(home.length).split(/[?#]/)[0] || 'index.html')
    if (!path.startsWith(root + sep)) return route.abort()
    if (unsupported && url.endsWith('/longpipe-support.js')) {
      const body = 'self.OffscreenCanvas = undefined\n' + await readFile(path, 'utf8')
      return route.fulfill({ contentType: 'text/javascript', body })
    }
    if (url.includes('/vendor/background-effects/')) models.push(url.slice(home.length))
    if (blockModels && path.endsWith('.bin')) return route.fulfill({ status: 503 })
    return route.fulfill({ path })
  })
  await page.routeWebSocket(/.*/, route => {
    errors.push('Unexpected discovery relay')
    route.close()
  })
  await page.addInitScript(syntheticCamera, mobile)
  if (unsupported) await page.addInitScript(() => {
    // Preserve the privacy choice of a user upgrading with a saved effect.
    localStorage.setItem('ps-web-tools-meeting-camera-background', JSON.stringify({ mode: 'blur', gpu: false }))
  })
  const settings = async () => {
    await page.click('#entry-settings')
    await page.click('#camera-settings-tab')
  }
  const done = () => page.click('#settings-dialog .button-primary[data-close]')
  const mode = page.locator('#background-mode')
  const status = page.locator('#background-status')
  async function compare() {
    if (mobile || !await page.isVisible('#compare-renderers')) return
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
    await page.waitForFunction(vertical => {
      const video = document.querySelector('#preview-video')
      return video.videoWidth && video.currentTime > .15 &&
        (video.videoWidth < video.videoHeight) === vertical && window.contrast() > 5
    }, portrait)
    return label
  }
  async function released() {
    await page.waitForFunction(() => !document.querySelector('#preview-video').srcObject &&
      window.sources.every(track => track.readyState === 'ended'))
    assert.equal(await page.evaluate(() => window.rawLeaks), 0)
  }
  async function checkUnsupported() {
    await page.waitForFunction(() => document.querySelector('#background-support').textContent.includes('WebGL 2 or WebGPU'))
    assert.equal(await mode.inputValue(), 'blur')
    for (const option of ['blur', 'replace']) assert.ok(await mode.locator('[value="' + option + '"]').isDisabled())
    assert.ok(await mode.locator('[value="off"]').isEnabled())
    assert.ok(await page.isHidden('#compare-renderers'))
    await done()
    await page.click('#preview-camera')
    await page.waitForSelector('#background-status[data-state="error"]', { state: 'attached' })
    await released()
    assert.equal(await page.evaluate(() => window.sources.length), 0, 'Unavailable effects must not open the camera')
    await settings()
    await mode.selectOption('off')
    await done()
    await page.click('#preview-camera')
    await page.waitForFunction(() => {
      const video = document.querySelector('#preview-video')
      return video.videoWidth && video.srcObject?.getVideoTracks()[0] === window.sources.at(-1)
    })
    await page.click('#preview-camera')
    await released()
    assert.deepEqual(models, [], 'An unsupported worker should not load any model assets')
    assert.equal(await page.evaluate(() => window.unexpectedRequests), 0)
    assert.deepEqual(errors, [])
    console.log('Unsupported worker preserved saved blur and allowed the camera after choosing Off.')
  }
  try {
    const { guestUrl } = await createInvite({}, home)
    await page.goto(guestUrl)
    await settings()
    assert.equal(await page.locator('#background-gpu').count(), 0)
    if (unsupported) return await checkUnsupported()
    await page.waitForSelector('#background-mode option[value="blur"]:enabled', { state: 'attached' })
    assert.equal(await mode.inputValue(), 'off')
    assert.ok(await page.isHidden('#background-resolution'))
    await mode.selectOption('blur')
    assert.equal(await page.inputValue('#background-detail'), 'auto')
    assert.equal(await page.locator('#background-detail option[value="xl"]').isDisabled(), mobile)
    assert.ok(!await page.isChecked('#background-hd'))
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
    await page.evaluate(vertical => window.orient(vertical, 2), mobile)
    async function shortEdge(height) {
      await page.waitForFunction(height => {
        const video = document.querySelector('#preview-video')
        return Math.min(video.videoWidth, video.videoHeight) === height
      }, height)
    }
    await shortEdge(mobile ? 480 : 720)
    await page.check('#background-hd')
    await shortEdge(1080)
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('ps-web-tools-meeting-camera-background'))?.outputHeight === 1080)
    await page.uncheck('#background-hd')
    await shortEdge(mobile ? 480 : 720)
    assert.ok(await page.evaluate(() => window.firstTrack === document.querySelector('#preview-video').srcObject.getVideoTracks()[0]))
    assert.ok(await page.evaluate(() => !window.MediaStreamTrackProcessor || window.directFrames > 1))
    await page.evaluate(portrait => window.orient(portrait), !mobile)
    await active(!mobile)
    await mode.selectOption('replace')
    await active(!mobile)
    assert.deepEqual(await page.evaluate(() => [...window.composedModes]), ['blur', 'replace'])
    const detail = page.locator('#background-detail')
    for (const choice of mobile ? ['light', 'auto'] : ['xl', 'light', 'auto']) {
      await detail.selectOption(choice)
      await page.waitForFunction(expected => {
        const pref = JSON.parse(localStorage.getItem('ps-web-tools-meeting-camera-background'))
        return (pref?.detail ?? 'auto') === expected
      }, choice)
      await active(!mobile)
    }
    assert.ok(models.some(path => path.endsWith('.bin')))
    assert.ok(models.every(path => path.startsWith('vendor/background-effects/longpipe/')))
    assert.equal(await page.evaluate(() => window.firstTrack.readyState), 'ended')
    await mode.selectOption('off')
    assert.ok(await page.isHidden('#background-resolution'))
    await page.waitForFunction(() => document.querySelector('#preview-video').srcObject?.getVideoTracks()[0] === window.sources[0])
    assert.equal(await page.evaluate(() => window.sources.length), 1)
    await done()
    await page.click('#preview-camera')
    await released()

    // A complete model outage must leave the raw camera off.
    blockModels = true
    await settings()
    await mode.selectOption('blur')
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
  await check({ unsupported: true })
  await check()
  await check({ mobile: true })
} finally {
  await browser.close()
}
