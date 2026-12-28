// Browser-only device controls with fake inputs, simulated output routes and no real audio.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve, sep } from 'node:path'
import { checkDeviceLifecycle } from './device-lifecycle.mjs'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined })
const root = fileURLToPath(new URL('../', import.meta.url))
const home = 'https://127.0.0.1:4173/meet/'
const key = 'ps-web-tools-meeting-devices'
const errors = []
try {
  const page = await browser.newPage({ serviceWorkers: 'block', viewport: { width: 320, height: 568 }, locale: 'en' })
  page.setDefaultTimeout(15000)
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => {
    const url = route.request().url()
    const path = resolve(root, url.slice(home.length).split(/[?#]/)[0] || 'index.html')
    if (!url.startsWith(home) || !path.startsWith(resolve(root) + sep)) {
      errors.push('Unexpected network')
      return route.abort()
    }
    if (url.endsWith('/longpipe-support.js')) return route.fulfill({
      contentType: 'text/javascript', body: 'self.postMessage({ webgl: false, webgpu: false })',
    })
    return route.fulfill({ path })
  })
  await page.routeWebSocket(/.*/, socket => { errors.push('Unexpected relay connection'); socket.close() })
  await page.addInitScript(() => {
    if (location.protocol === 'about:') return
    const items = [
      { kind: 'videoinput', deviceId: 'camera', label: 'USB Webcam' },
      { kind: 'audioinput', deviceId: 'mic', label: 'USB Microphone' },
      { kind: 'audiooutput', deviceId: 'bad', label: 'Disconnected' },
      { kind: 'audiooutput', deviceId: 'wired', label: 'USB Headphones' },
    ]
    const devices = new EventTarget()
    devices.getUserMedia = async () => { console.error('Unexpected capture'); throw new Error('Unexpected capture') }
    devices.enumerateDevices = async () => [...items]
    devices.selectAudioOutput = async () => {
      window.prompts++
      const device = { kind: 'audiooutput', deviceId: 'new', label: 'New Headset' }
      items.push(device)
      devices.dispatchEvent(new Event('devicechange'))
      return device
    }
    window.prompts = 0
    window.unplug = () => { items.pop(); devices.dispatchEvent(new Event('devicechange')) }
    Object.defineProperty(navigator, 'mediaDevices', { value: devices })
    if (sessionStorage.noRouting) delete HTMLMediaElement.prototype.setSinkId
    else HTMLMediaElement.prototype.setSinkId = async function (id) {
      if (id === 'bad') throw new DOMException('Unavailable', 'NotFoundError')
      Object.defineProperty(this, 'sinkId', { configurable: true, value: id })
    }
    window.SilentContext = window.AudioContext
    Object.defineProperty(window, 'AudioContext', { value: class {
      state = 'running'
      currentTime = 0
      async setSinkId(value) { window.testOutput = value }
      async close() {}
      createOscillator() {
        return { frequency: { setValueAtTime() {} }, connect() {}, start() {}, stop() { setTimeout(() => this.onended?.(), 20) } }
      }
      createGain() {
        return { connect() {}, disconnect() {}, gain: {
          setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {},
        } }
      }
    } })
  })
  page.on('console', message => { if (message.text() === 'Unexpected capture') errors.push(message.text()) })
  const stored = () => page.evaluate(name => JSON.parse(localStorage.getItem(name)), key)
  const open = async () => {
    await page.goto(home)
    await page.waitForSelector('[data-version]:not(:empty)')
    await page.click('#entry-settings')
    await page.waitForSelector('#camera-input:enabled')
  }
  await open()
  await page.click('#display-settings-tab')
  assert.equal(await page.isChecked('#data-saver'), false)
  await page.check('#data-saver')
  await open()
  await page.click('#display-settings-tab')
  assert.equal(await page.isChecked('#data-saver'), true)
  await page.uncheck('#data-saver')
  await page.click('#camera-settings-tab')
  await page.selectOption('#camera-input', 'camera')
  await page.click('#audio-settings-tab')
  await page.selectOption('#audio-input', 'mic')
  await page.selectOption('#audio-output', 'wired')
  assert.equal(await stored(), null)
  await page.check('#remember-devices')
  assert.deepEqual(await stored(), { camera: 'camera', audio: 'mic', output: 'wired' })
  await page.click('#settings-audio-check button')
  await page.waitForFunction(() => window.testOutput === 'wired')
  await page.selectOption('#audio-output', 'bad')
  await page.waitForSelector('#audio-output-hint:not(:empty)')
  assert.equal(await page.inputValue('#audio-output'), 'wired')
  assert.equal((await stored()).output, 'wired')
  await page.click('#output-reveal')
  await page.waitForFunction(() => document.querySelector('#audio-output').value === 'new')
  assert.equal((await stored()).output, 'new')
  assert.equal(await page.evaluate(() => window.prompts), 1)
  await page.evaluate(() => window.unplug())
  await page.waitForFunction(() => document.querySelector('#audio-output-hint').textContent.includes('unavailable'))
  assert.equal(await page.getAttribute('#settings-audio-check button', 'aria-disabled'), 'true')
  assert.ok(await page.locator('#settings-body').evaluate(el => el.scrollWidth <= el.clientWidth))
  await page.selectOption('#audio-output', 'wired')
  await page.setViewportSize({ width: 1280, height: 800 })
  await open()
  assert.equal(await page.inputValue('#camera-input'), 'camera')
  await page.click('#audio-settings-tab')
  await page.waitForSelector('#audio-input:enabled')
  assert.equal(await page.inputValue('#audio-input'), 'mic')
  assert.equal(await page.inputValue('#audio-output'), 'wired')
  assert.equal(await page.evaluate(() => window.prompts), 0)
  await page.uncheck('#remember-devices')
  assert.equal(await stored(), null)
  const lifecycle = await checkDeviceLifecycle(page, home)
  await page.evaluate(() => { sessionStorage.noRouting = 'true' })
  await page.goto('about:blank')
  await open()
  assert.equal(await page.inputValue('#camera-input'), '')
  await page.click('#audio-settings-tab')
  assert.equal(await page.isVisible('#output-picker'), false)
  assert.equal(await page.isVisible('#settings-audio-check button'), true)
  await page.evaluate(name => localStorage.setItem(name, JSON.stringify({ camera: '', audio: '', output: 'wired' })), key)
  await open()
  await page.click('#audio-settings-tab')
  await page.waitForSelector('#audio-output:enabled')
  assert.equal(await page.inputValue('#audio-output'), 'wired')
  assert.equal(await page.getAttribute('#settings-audio-check button', 'aria-disabled'), 'true')
  assert.equal(await page.isVisible('#output-reveal'), false)
  await page.selectOption('#audio-output', '')
  assert.equal(await page.getAttribute('#settings-audio-check button', 'aria-disabled'), 'false')
  assert.equal((await stored()).output, '')
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ browser: browser.version(), widths: [320, 1280], remembered: 3, unexpectedCaptures: 0,
    automaticPrompts: 0, disabledOnUnplug: true, disabledOnLostRouting: true, forgottenOnReload: true, lifecycle }))
} finally {
  await browser.close()
}
