// Exercise the actual preview controls without granting camera or mic access.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInvite } from '../invite.js'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const root = resolve(process.env.MEETING_ROOT || fileURLToPath(new URL('../', import.meta.url)))
const version = 'v' + createRequire(import.meta.url)(resolve(root, 'package.json')).version
const home = 'http://127.0.0.1:4173/meet/'
const { guestUrl } = await createInvite({}, home)
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined })

async function check(locale, width, supported = true) {
  const mobile = width < 500
  const context = await browser.newContext({
    locale, viewport: { width, height: mobile ? 640 : 980 }, hasTouch: mobile, serviceWorkers: 'block'
  })
  const page = await context.newPage()
  const errors = []
  const images = []
  let failGarden = false
  let releaseLibrary
  page.on('pageerror', error => errors.push(error.message))
  await context.route('**/*', async route => {
    const url = route.request().url()
    if (!url.startsWith(home) || url.endsWith('.bin')) {
      errors.push('Unexpected network or model request')
      return route.abort()
    }
    if (url.includes('/backgrounds/')) {
      images.push(url.split('/').at(-1))
      if (url.endsWith('/library.webp')) await new Promise(resolve => { releaseLibrary = resolve })
      if (failGarden && url.endsWith('/garden.webp')) return route.fulfill({ status: 503 })
    }
    if (url.endsWith('/longpipe-support.js')) {
      const body = 'self.postMessage(' + JSON.stringify({ webgl: supported, webgpu: false }) + ')'
      return route.fulfill({ contentType: 'text/javascript', body })
    }
    const path = resolve(root, url.slice(home.length).split(/[?#]/)[0] || 'index.html')
    if (!path.startsWith(root + sep)) return route.abort()
    return route.fulfill({ path })
  })
  await page.addInitScript(() => {
    window.captures = 0
    navigator.mediaDevices.getUserMedia = async () => { window.captures++; throw Error('Unexpected capture') }
    navigator.mediaDevices.enumerateDevices = async () => [
      { kind: 'videoinput', deviceId: 'one', label: 'Front camera' },
      { kind: 'videoinput', deviceId: 'two', label: 'Back camera' }
    ]
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('ps-web-tools-meeting-camera-background',
        JSON.stringify({ mode: 'blur', blurLevel: 'very-low', blurScale: 2, detail: 'light', outputHeight: 1080 }))
      sessionStorage.setItem('seeded', '1')
    }
  })
  try {
    await page.goto(guestUrl)
    const camera = page.locator('#preview [data-input-options="camera"]')
    const effects = page.locator('#input-background')
    const option = value => effects.locator('[value="' + value + '"]')
    const open = async mode => {
      if (mobile) await camera.tap()
      else await camera.click()
      await page.waitForSelector('#input-list button[value="two"]')
      await page.waitForFunction(() => document.querySelector('#input-background-hint').textContent ===
        document.querySelector('#background-support').textContent)
      if (supported) await page.waitForSelector('#input-background [value="blur"]:enabled')
      else await page.waitForFunction(() => document.querySelector('#input-background-hint').textContent.includes('WebGL'))
      assert.equal(await effects.locator('[aria-pressed=true]').count(), 1)
      assert.equal(await option(mode).getAttribute('aria-pressed'), 'true')
      assert.equal(await option('blur').isEnabled(), supported)
      assert.equal(await option('replace').isEnabled(), supported)
      assert.ok(await option('off').isEnabled())
      assert.ok(await page.locator('#input-dialog').evaluate(dialog => {
        const box = dialog.getBoundingClientRect()
        return box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight &&
          dialog.scrollWidth <= dialog.clientWidth && [...dialog.querySelectorAll('#input-background button')]
            .every(b => b.offsetHeight >= 44 && b.scrollWidth <= b.clientWidth)
      }))
    }
    async function choose(value) {
      if (mobile) await option(value).tap()
      else await option(value).press('Enter')
      await page.waitForSelector('#input-dialog', { state: 'hidden' })
      assert.ok(await page.isHidden('#settings-dialog'))
      assert.equal(await page.inputValue('#background-mode'), value)
      assert.deepEqual(await page.evaluate(() =>
        JSON.parse(localStorage.getItem('ps-web-tools-meeting-camera-background'))),
        { mode: value, blurLevel: 'very-low', blurScale: 2, outputHeight: 1080,
          autoContrast: true, whiteBalance: true })
      if (!mobile) assert.ok(await camera.evaluate(button => document.activeElement === button))
    }
    await page.click('#entry-settings')
    const sections = page.locator('#settings-tabs [role="tab"]')
    assert.deepEqual(await sections.evaluateAll(tabs => tabs.map(tab => tab.getAttribute('aria-controls'))),
      ['camera-settings', 'audio-settings', 'display-settings', 'additional-settings'])
    assert.ok(await page.isVisible('#camera-settings'))
    await page.keyboard.press(locale === 'ar' ? 'ArrowLeft' : 'ArrowRight')
    assert.ok(await page.isVisible('#audio-settings'))
    await page.keyboard.press('End')
    assert.ok(await page.isVisible('#settings-language'))
    await page.keyboard.press('Escape')
    await page.click('#entry-settings')
    assert.ok(await page.isVisible('#camera-settings'))
    await page.keyboard.press('Escape')
    await open('blur')
    await choose('off')
    if (supported) {
      await open('off')
      await choose('replace')
      await open('replace')
      await choose('blur')
      await open('blur')
      await page.click('#input-settings')
      assert.ok(await page.isVisible('#camera-settings'))
      assert.equal(await page.inputValue('#blur-level'), 'very-low')
      assert.equal(await page.locator('#display-settings [data-quality]').count(), 0)
      assert.equal(await page.locator('#camera-settings [data-quality]').count(), 2)
      assert.equal(await page.locator('#outgoing-quality').evaluate(panel => panel.open), false)
      assert.ok(await page.isVisible('#camera-adjustments #camera-contrast'))
      assert.equal(await page.locator('#camera-settings #keep-people-in-frame').count(), 0)
      assert.ok(await page.isVisible('#camera-background #background-hd'))
      assert.equal(await page.locator('#background-detail').count(), 0)
      if (!mobile) {
        const top = name => page.locator('#' + name).evaluate(el => el.getBoundingClientRect().top)
        assert.equal(await top('background-mode'), await top('blur-level'))
        assert.equal(await top('background-mode'), await top('background-hd'))
      }
      assert.deepEqual(images, [], 'Backgrounds must stay out of startup, blur and quick actions')
      await page.selectOption('#background-mode', 'replace')
      const presets = page.locator('#background-presets')
      const pick = name => presets.locator('[data-preset="' + name + '"]').click()
      const selected = name => presets.locator('[data-preset="' + name + '"][aria-pressed="true"]').waitFor()
      await selected('default')
      await page.waitForLoadState('networkidle')
      assert.deepEqual(images.sort(), ['garden-small.webp', 'library-small.webp', 'office-small.webp', 'studio-small.webp'])
      await pick('studio')
      await selected('studio')
      assert.deepEqual(images.slice(4), ['studio.webp'])
      failGarden = true
      await pick('garden')
      await page.waitForSelector('#background-image-notice:not(:empty)')
      await selected('studio')
      failGarden = false
      await pick('garden')
      await selected('garden')
      assert.equal(await page.textContent('#background-image-notice'), '')
      const count = images.length
      await page.reload()
      await page.waitForSelector('#entry-settings')
      assert.equal(images.length, count, 'A saved background stays out of the entry page')
      await page.click('#entry-settings')
      await selected('garden')
      assert.equal(await page.inputValue('#background-mode'), 'replace')
      assert.ok(await page.isHidden('#blur-level'))
      assert.ok(await page.isVisible('#background-image-choose'))
      if (!mobile) {
        await page.check('#background-denoise')
        assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('ps-web-tools-meeting-camera-background')).denoise), true)
      }
      await page.setInputFiles('#background-image-file', resolve(root, 'icon-192.png'))
      await page.waitForSelector('#background-image-remove')
      assert.equal(await page.textContent('#background-image-name'), 'icon-192.png')
      const saved = page.locator('#background-image-name')
      assert.equal(await saved.getAttribute('aria-pressed'), 'true')
      await Promise.all([page.waitForRequest('**/library.webp'), pick('library')])
      await pick('office')
      await selected('office')
      releaseLibrary()
      await page.waitForLoadState('networkidle')
      await selected('office')
      assert.equal(await presets.getAttribute('aria-busy'), null)
      assert.equal(await saved.getAttribute('aria-pressed'), 'false')
      await saved.click()
      assert.equal(await saved.getAttribute('aria-pressed'), 'true')
      await page.click('#background-image-remove')
      await selected('default')
      assert.ok(await page.isVisible('#background-image-default'))
      assert.ok(await page.isHidden('#background-image-remove'))
      await page.selectOption('#background-mode', 'blur')
      assert.equal(await page.inputValue('#blur-level'), 'very-low')
      assert.ok(await page.isHidden('#background-image-choose'))
      assert.equal(await page.isChecked('#background-denoise'), !mobile)
      assert.ok(await page.locator('#settings-body').evaluate(body => body.scrollHeight <= body.clientHeight))
      await page.click('#outgoing-quality summary')
      const fields = page.locator('#camera-settings [data-quality-key]')
      assert.equal(await fields.count(), 6)
      const rates = await page.locator('[data-quality-key="frameRate"]').evaluateAll(selects =>
        selects.map(select => Array.from(select.options, option => option.value)))
      assert.deepEqual(rates, Array(2).fill(['', '10', '15', '24', '30']))
      assert.ok(await page.locator('#settings-body').evaluate(body => body.scrollWidth <= body.clientWidth))
      if (locale === 'en') {
        assert.deepEqual(await fields.evaluateAll(nodes => nodes.map(field => field.parentElement.firstChild.textContent)),
          Array(2).fill(['Maximum resolution', 'Maximum frame rate', 'Maximum bit rate']).flat())
      }
      const cameraLimit = page.locator('[data-quality=camera] [data-quality-key=height]')
      const screenLimit = page.locator('[data-quality=screen] [data-quality-key=height]')
      await cameraLimit.selectOption('540')
      assert.ok(await page.isVisible('#background-denoise'))
      assert.equal(await page.isDisabled('#background-denoise'), mobile)
      await cameraLimit.selectOption('720')
      if (!mobile) {
        await page.waitForSelector('#background-denoise')
        assert.ok(await page.isChecked('#background-denoise'))
      }
      await screenLimit.selectOption('1440')
      await page.click('#settings-dialog .button-primary[data-close]')
      await open('blur')
      await page.click('#input-settings')
      assert.ok(!await cameraLimit.isVisible())
      await page.click('#outgoing-quality summary')
      assert.equal(await cameraLimit.inputValue(), '720')
      assert.equal(await screenLimit.inputValue(), '1440')
      await cameraLimit.selectOption('')
      await page.selectOption('#background-hd', '720')
      await page.selectOption('#background-mode', 'off')
      assert.equal(await page.inputValue('#background-hd'), mobile ? '720' : '1080')
      await page.selectOption('#background-hd', '720')
      assert.ok(await page.isEnabled('#background-denoise'))
      await page.check('#background-denoise')
      assert.ok(await page.isChecked('#camera-contrast'))
      assert.ok(await page.isChecked('#camera-white-balance'))
      await page.uncheck('#camera-contrast')
      assert.equal(await page.inputValue('#background-hd'), '720')
      assert.ok(await page.isVisible('#camera-adjustments #background-hd'))
      await page.click('#settings-dialog .button-primary[data-close]')
    }
    await page.click('#preview [data-input-options="audio"]')
    assert.ok(await effects.isHidden())
    await page.click('#input-settings')
    assert.ok(await page.isVisible('#audio-settings'))
    await page.keyboard.press('Escape')
    assert.equal(await page.evaluate(() => window.captures), 0)
    const footer = page.locator('#entry-footer [data-version]')
    assert.ok(await footer.isVisible())
    assert.equal(await footer.textContent(), version)
    const hardware = page.locator('#camera-settings #hardware-encoding')
    const framing = page.locator('#display-settings #keep-people-in-frame')
    async function checkPreferences(preferHardware, keepInFrame) {
      await page.click('#entry-settings')
      assert.ok(await framing.isHidden())
      assert.ok(await hardware.isHidden())
      await page.click('#outgoing-quality summary')
      assert.ok(await hardware.isEnabled() && await framing.isEnabled())
      assert.equal(await hardware.isChecked(), preferHardware)
      await page.click('#display-settings-tab')
      assert.ok(await framing.isVisible())
      assert.equal(await framing.isChecked(), keepInFrame)
      await page.click('#camera-settings-tab')
      assert.equal(await page.textContent('#settings-dialog [data-version]'), version)
      assert.ok(await page.locator('#settings-body').evaluate(body => body.scrollWidth <= body.clientWidth))
    }
    // These choices should work independently of support for background effects.
    await checkPreferences(true, false)
    await hardware.uncheck()
    await page.click('#display-settings-tab')
    await framing.check()
    await page.reload()
    await page.waitForSelector('#preview')
    await checkPreferences(false, true)
    if (supported) {
      assert.equal(await page.inputValue('#background-mode'), 'off')
      assert.ok(!await page.isChecked('#camera-contrast'))
      assert.equal(await page.inputValue('#background-hd'), '720')
      for (const control of ['#background-denoise', '#camera-white-balance']) {
        assert.ok(await page.isChecked(control))
      }
    }
    assert.equal(await page.evaluate(() => window.captures), 0)
    await page.click('#additional-settings-tab')
    await page.click('#settings-help')
    await page.click('#help-dialog details:has(#clear-data) summary')
    await page.click('#clear-data')
    await Promise.all([page.waitForEvent('load'), page.click('#confirm-clear')])
    await page.waitForSelector('#entry-actions')
    assert.ok(await footer.isVisible())
    assert.equal(await footer.textContent(), version)
    await checkPreferences(true, false)
    assert.equal(await page.evaluate(() => window.captures), 0)
    assert.deepEqual(errors, [])
    console.log('Camera menu, preferences, outgoing limits and version passed', { locale, width, supported })
  } finally {
    await context.close()
  }
}

try {
  await check('en', 1280)
  await check('de', 320)
  await check('ar', 375)
  await check('en', 360, false)
} finally {
  await browser.close()
}
