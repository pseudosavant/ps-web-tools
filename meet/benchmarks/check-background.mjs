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
  window.xlFrames = []
  window.workerLog = []
  window.directFrames = 0
  window.Worker = class extends Worker {
    constructor(...args) {
      super(...args)
      this.addEventListener('message', ({ data }) => {
        if (data.ready && !this.benchmark) window.workerLog.push(['ready', this.xl, Math.round(performance.now())])
        if (data.error) window.workerLog.push(['error', data.error])
        if (data.output instanceof ImageBitmap && !this.benchmark) {
          const label = [this.xl, data.output.width, data.output.height, this.warmup].join()
          if (this.lastSize !== label) window.workerLog.push([label, Math.round(performance.now())])
          this.lastSize = label
          window.composedModes.add(this.mode)
          if (this.xl && !this.warmup) window.xlFrames.push([this.mode, this.xl, data.output.width, data.output.height])
        }
      })
    }
    terminate() {
      if (this.xl) window.workerLog.push(['terminated', this.xl, Math.round(performance.now())])
      super.terminate()
    }
    postMessage(message, ...args) {
      if (message.size && message.frame instanceof VideoFrame) window.directFrames++
      this.warmup = message.warmup
      if (message.backend) {
        if (!message.benchmark) window.workerLog.push([message.mode, message.backend, message.width, message.height, Math.round(performance.now())])
        const width = Math.max(message.width, message.height)
        if (message.backend === 'webgpu' && width >= 1024) this.xl = width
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
  let rejected = false
  page.on('console', msg => { if (msg.text() === 'Test GPU rejected optional grain shader') rejected = true })
  let blockModels = false, blockXL = false, xlFailures = 0, failNoise = false, injected = 0
  page.on('pageerror', error => errors.push(error.message))
  await context.route('**/*', async route => {
    const url = route.request().url()
    if (!url.startsWith(home)) {
      errors.push('Unexpected external request')
      return route.abort()
    }
    const path = resolve(root, url.slice(home.length).split(/[?#]/)[0] || 'index.html')
    if (!path.startsWith(root + sep)) return route.abort()
    // Keep explicit model selection strictly in this isolated test origin.
    if (url.endsWith('/app.js')) {
      const source = await readFile(path, 'utf8')
      const body = source.replace("whiteBalance, detail: 'auto',", "whiteBalance, detail: window.testDetail ?? 'auto',") +
        "\nwindow.selectDetail = detail => { window.testDetail = detail; applyBackground() }"
      return route.fulfill({ contentType: 'text/javascript', body })
    }
    if (unsupported && url.endsWith('/longpipe-support.js')) {
      const body = 'self.OffscreenCanvas = undefined\n' + await readFile(path, 'utf8')
      return route.fulfill({ contentType: 'text/javascript', body })
    }
    if (failNoise && /\/longpipe-web(gl|gpu)\.js$/.test(url)) {
      // Simulate rejection of the optional shader after its first dispatch.
      // Keep the real camera pipeline, including ownership of the frame.
      const code = await readFile(path, 'utf8')
      const body = code.replace('function createGpuEffect(', 'function originalEffect(') + `
        export async function createGpuEffect(settings) {
          const result = await originalEffect(settings)
          if (settings.noise) {
            const sync = result.sync.bind(result)
            result.sync = async () => {
              await sync()
              console.log('Test GPU rejected optional grain shader')
              throw Error('Rejected the optional filter')
            }
          }
          return result
        }`
      injected++
      return route.fulfill({ contentType: 'text/javascript', body })
    }
    if (url.includes('/vendor/background-effects/')) models.push(url.slice(home.length))
    if (blockXL && path.endsWith('model_xl.packed.bin')) {
      xlFailures++
      return route.fulfill({ status: 503 })
    }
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
    assert.ok(await page.isVisible('#camera-settings'))
  }
  const done = () => page.click('#settings-dialog .button-primary[data-close]')
  const mode = page.locator('#background-mode')
  const status = page.locator('#background-status')
  async function active(portrait, backend = /WebGL 2|WebGPU/) {
    await page.waitForSelector('#background-status:is([data-state="active"],[data-state="error"])', { state: 'attached' })
    const label = await status.textContent()
    assert.equal(await status.getAttribute('data-state'), 'active', label)
    assert.equal(label, '')
    const renderer = await status.getAttribute('data-renderer')
    assert.match(renderer, backend)
    await page.waitForFunction(vertical => {
      const video = document.querySelector('#preview-video')
      return video.videoWidth && video.currentTime > .15 &&
        (video.videoWidth < video.videoHeight) === vertical && window.contrast() > 5
    }, portrait)
    return renderer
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
    assert.equal(await page.locator('#background-gpu, #compare-renderers').count(), 0)
    if (unsupported) return await checkUnsupported()
    await page.waitForSelector('#background-mode option[value="blur"]:enabled', { state: 'attached' })
    assert.equal(await mode.inputValue(), 'off')
    assert.ok(await page.isVisible('#background-resolution'))
    assert.ok(await page.isChecked('#camera-contrast'))
    assert.ok(await page.isChecked('#camera-white-balance'))
    assert.equal(await page.inputValue('#background-hd'), mobile ? '720' : '1080')
    await mode.selectOption('blur')
    assert.equal(await page.locator('#background-detail').count(), 0)
    const packed = !mobile && await page.evaluate(async () => {
      const { detectBackgroundSupport } = await import('./longpipe-selection.js')
      return !!(await detectBackgroundSupport()).packedXL
    })
    const selectDetail = choice => page.evaluate(value => window.selectDetail(value), choice)
    assert.equal(await page.inputValue('#background-hd'), '720')
    assert.ok(!await page.isChecked('#background-denoise'))
    assert.ok(await page.isVisible('#background-denoise'))
    assert.equal(await page.isDisabled('#background-denoise'), mobile)
    assert.equal(await page.inputValue('#blur-level'), 'low')
    assert.equal(await page.evaluate(() => window.sources.length), 0)
    await done()
    await page.click('#preview-camera')
    const renderer = await active(mobile)
    if (packed) assert.equal(await page.evaluate(() => window.workerLog[0]?.[1]), 'webgpu')
    const low = await page.evaluate(() => {
      window.firstTrack = document.querySelector('#preview-video').srcObject.getVideoTracks()[0]
      return window.contrast()
    })
    assert.ok(low > 90, 'Low blur should preserve the broad stripes')
    await settings()
    await page.selectOption('#blur-level', 'very-high')
    await page.waitForFunction(low => (window.contrast() ?? Infinity) < low * .6, low)
    assert.ok(await page.evaluate(() => window.firstTrack === document.querySelector('#preview-video').srcObject.getVideoTracks()[0]))
    await page.selectOption('#blur-level', 'low')
    await page.waitForFunction(low => window.contrast() > low * .75, low)
    await page.evaluate(vertical => window.orient(vertical, 2), mobile)
    async function shortEdge(height) {
      await page.waitForFunction(height => {
        const video = document.querySelector('#preview-video')
        return Math.min(video.videoWidth, video.videoHeight) === height
      }, height)
    }
    await shortEdge(mobile ? 480 : 720)
    await page.selectOption('#background-hd', '1080')
    await shortEdge(1080)
    await page.waitForFunction(() => JSON.parse(localStorage.getItem('ps-web-tools-meeting-camera-background'))?.outputHeight === 1080)
    await page.selectOption('#background-hd', '720')
    await shortEdge(mobile ? 480 : 720)
    assert.ok(await page.evaluate(() => window.firstTrack === document.querySelector('#preview-video').srcObject.getVideoTracks()[0]))
    assert.ok(await page.evaluate(() => !window.MediaStreamTrackProcessor || window.directFrames > 1))
    if (mobile) await page.selectOption('#background-hd', '1080')
    await page.check('#background-denoise')
    await active(mobile)
    await page.waitForFunction(() => window.firstTrack.readyState === 'ended')
    assert.equal(await page.evaluate(() => window.rawLeaks), 0)
    assert.equal(await page.evaluate(() => window.sources.length), 1)
    if (mobile) await page.selectOption('#background-hd', '720')
    if (packed) {
      const xlFrame = async (mode, width, w, h) => {
        await page.waitForFunction(expected => window.xlFrames.filter(frame =>
          frame[0] === expected[0] && frame[1] >= expected[1] && frame[2] === expected[2] &&
          frame[3] === expected[3]).length >= 3, [mode, width, w, h], { timeout: 24000 })
          .catch(async error => {
            console.error(JSON.stringify(await page.evaluate(() => ({
              workers: window.workerLog, seen: [...new Set(window.xlFrames.map(f => f.join()))],
              status: document.querySelector('#background-status').textContent,
              rate: window.sources[0].getSettings().frameRate,
            }))))
            throw error
          })
      }
      assert.ok(!models.some(path => path.endsWith('model_xl.packed.bin')))
      await selectDetail('xl-webgpu')
      await active(false, /WebGPU/)
      await xlFrame('blur', 1024, 1280, 720)
      assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('ps-web-tools-meeting-camera-background')).detail), undefined)
      await page.selectOption('#background-hd', '1080')
      await xlFrame('blur', 1024, 1920, 1080)
      await page.evaluate(() => window.orient(true, 2))
      await xlFrame('blur', 1024, 1080, 1920)
      await mode.selectOption('replace')
      await xlFrame('replace', 1024, 1080, 1920)
      await page.selectOption('#background-hd', '720')
      await xlFrame('replace', 1024, 720, 1280)
      blockXL = true
      const failed = page.waitForResponse(response => response.url().endsWith('model_xl.packed.bin') && response.status() === 503)
      await mode.selectOption('blur')
      await active(true, /WebGPU/)
      await failed
      await page.waitForFunction(() => document.querySelector('#preview-video').currentTime > 1)
      assert.equal(xlFailures, 1)
      assert.equal(await page.evaluate(() => window.rawLeaks), 0)
      await active(true, /WebGPU/)
      blockXL = false
      await selectDetail('auto')
      console.log('Verified WebGPU XL blur, replacement, rotation, resolution change and missing model fallback.')
    }
    await page.evaluate(portrait => window.orient(portrait), !mobile)
    await active(!mobile)
    await mode.selectOption('replace')
    await active(!mobile)
    const library = page.locator('[data-preset="library"]')
    await library.click()
    await page.waitForSelector('[data-preset="library"][aria-pressed="true"]')
    await active(!mobile)
    assert.equal(await page.evaluate(() => window.rawLeaks), 0)
    await page.click('#background-image-default')
    await active(!mobile)
    assert.deepEqual(await page.evaluate(() => [...window.composedModes]), ['blur', 'replace'])
    for (const choice of mobile ? ['light', 'auto'] : ['xl', 'light', 'auto']) {
      await selectDetail(choice)
      assert.equal(await page.evaluate(() => window.testDetail), choice)
      await active(!mobile)
    }
    if (mobile) await page.selectOption('#background-hd', '1080')
    await page.uncheck('#background-denoise')
    await active(!mobile)
    if (!mobile) {
      failNoise = true
      await page.check('#background-denoise')
      await active(!mobile)
      assert.ok(injected > 0)
      assert.ok(rejected)
      failNoise = false
      await page.uncheck('#background-denoise')
      await active(!mobile)
    }
    assert.equal(await page.evaluate(() => window.rawLeaks), 0)
    if (mobile) await page.selectOption('#background-hd', '720')
    assert.ok(models.some(path => path.endsWith('.bin')))
    assert.ok(models.every(path => path.startsWith('vendor/background-effects/longpipe/')))
    assert.equal(await page.evaluate(() => window.firstTrack.readyState), 'ended')
    await done()
    // A live quick action must reuse the open camera. Only explicit Off
    // may put the unprocessed track in the preview.
    async function quick(value) {
      await page.click('#preview [data-input-options="camera"]')
      await page.click('#input-background [value="' + value + '"]')
      await page.waitForSelector('#input-dialog', { state: 'hidden' })
      assert.equal(await mode.inputValue(), value)
      assert.ok(await page.isHidden('#settings-dialog'))
    }
    await quick('blur')
    await active(!mobile)
    await quick('replace')
    await active(!mobile)
    await quick('off')
    await page.waitForFunction(() => document.querySelector('#background-status').dataset.state === 'active')
    assert.ok(await page.evaluate(() => document.querySelector('#preview-video').srcObject?.getVideoTracks()[0] !== window.sources[0]))
    await settings()
    assert.ok(await page.isVisible('#camera-contrast'))
    await page.uncheck('#camera-contrast')
    await page.uncheck('#camera-white-balance')
    assert.ok(await page.isHidden('#background-resolution'))
    await done()
    await page.waitForFunction(() => document.querySelector('#preview-video').srcObject?.getVideoTracks()[0] === window.sources[0])
    assert.equal(await page.evaluate(() => window.sources.length), 1)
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
