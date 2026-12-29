// Local invite, permission, recording and settings checks. Never opens a device or joins.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve, sep } from 'node:path'
import { createInvite } from '../invite.js'

const playwright = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const engine = process.env.ENTRY_BROWSER || 'chromium'
assert.ok(['chromium', 'webkit', 'firefox'].includes(engine))
const browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.CHROME_PATH || undefined } : {})
const root = resolve(process.env.MEETING_ROOT || fileURLToPath(new URL('../', import.meta.url)))
const baseline = process.argv.includes('--baseline')
const single = process.env.MEET_FILE
const home = 'https://127.0.0.1:4173/meet/' + (single ? 'standalone.html' : '')
const { guestUrl } = await createInvite({}, home)
const locales = ['en', 'de', 'es', 'fr', 'hi', 'ja', 'ar', 'pt-BR', 'zh-Hans']
const sizes = [[320, 568], [360, 640], [375, 667], [390, 844], [540, 720],
  [667, 375], [768, 448], [844, 390], [1280, 800]]
const report = { engine, version: browser.version(), sizes: {}, overflow: [], dialogs: 0, toolbars: 0, wrapped: {},
  invites: 0, guestBelowFold: 0, scrollableInvites: 0, tallestScroll: 0, invitationHeights: [],
  micFailure: 0, cameraFailure: 0, revealFocus: 0, pickerFocus: 0, errorDescriptions: 0 }

async function checkInvitation(page, fits) {
  await page.click('#open-later')
  await page.fill('#meeting-name', 'Studio check-in')
  await page.click('#create-submit')
  await page.waitForSelector('#ready-saved')
  if (!baseline) {
    assert.equal(await page.evaluate(() => document.activeElement.id), 'copy-guest')
    assert.equal(await page.isVisible('#save-start'), false)
  }
  for (const [width, height] of sizes) {
    await page.setViewportSize({ width, height })
    const result = await page.locator('#ready-dialog').evaluate(dialog => {
      dialog.scrollTop = 0
      const copy = document.getElementById('copy-guest').getBoundingClientRect()
      const bounds = dialog.getBoundingClientRect()
      return { below: copy.bottom > bounds.bottom || copy.top < bounds.top,
        scroll: dialog.scrollHeight - dialog.clientHeight, height: dialog.scrollHeight }
    })
    if (result.below) report.guestBelowFold++
    if (result.scroll > 0) report.scrollableInvites++
    report.tallestScroll = Math.max(report.tallestScroll, result.scroll)
    report.invitationHeights.push(result.height)
    report.invites++
    await fits('invitation ' + width)
  }
  if (!baseline) {
    await page.setViewportSize({ width: 667, height: 320 })
    await page.press('#guest-qr summary', 'Enter')
    await page.waitForSelector('#guest-qr-image')
    assert.ok(await page.locator('#guest-qr-canvas').evaluate(canvas => {
      const box = canvas.getBoundingClientRect()
      const dialog = canvas.closest('dialog').getBoundingClientRect()
      return box.width > 0 && box.top >= dialog.top && box.bottom <= dialog.bottom
    }))
    await page.press('#guest-qr summary', 'Enter')
    await page.press('#meeting-calendar summary', 'Enter')
    await page.keyboard.press('Tab')
    assert.ok(await page.locator('.calendar-date:visible').evaluate(el => el === document.activeElement))
    await page.setViewportSize({ width: 667, height: 240 })
    await page.focus('#meeting-calendar .calendar-minutes')
    await fits('short calendar')
  }
  await page.keyboard.press('Escape')
  await page.waitForSelector('#ready-dialog', { state: 'hidden' })
  await page.setViewportSize({ width: 375, height: 667 })
}

async function check(locale) {
  const context = await browser.newContext({ serviceWorkers: 'block', locale,
    viewport: { width: 375, height: 667 }, hasTouch: engine !== 'firefox' })
  const page = await context.newPage()
  const errors = []
  page.setDefaultTimeout(7000)
  page.on('pageerror', e => errors.push(e.message))
  await context.route('**/*', route => {
    const url = route.request().url()
    if (url.startsWith('blob:' + new URL(home).origin + '/')) return route.continue()
    if (single) {
      if (url.split('#')[0] === home) return route.fulfill({ path: resolve(single), contentType: 'text/html' })
      errors.push('Portable asset request')
      return route.abort()
    }
    const path = resolve(root, url.slice(home.length).split(/[?#]/)[0] || 'index.html')
    if (!url.startsWith(home) || !path.startsWith(root + sep)) {
      errors.push('Unexpected network request')
      return route.abort()
    }
    if (url.endsWith('/longpipe-support.js')) {
      return route.fulfill({ contentType: 'text/javascript', body: 'self.postMessage({ webgl: false, webgpu: false })' })
    }
    return route.fulfill({ path })
  })
  await page.routeWebSocket(/.*/, socket => { errors.push('Unexpected relay connection'); socket.close() })
  await page.addInitScript(() => {
    window.attempts = []
    Object.defineProperty(navigator, 'share', { value: async () => { throw Error('Unexpected share') } })
    Object.defineProperty(navigator, 'canShare', { value: () => true })
    Object.defineProperty(navigator, 'mediaDevices', { value: new EventTarget() })
    navigator.mediaDevices.enumerateDevices = async () => []
    navigator.mediaDevices.getUserMedia = async ({ audio }) => {
      window.attempts.push(audio ? 'audio' : 'camera')
      await new Promise(resolve => setTimeout(resolve, 80))
      throw new DOMException('Fixture', audio ? 'NotAllowedError' : 'NotFoundError')
    }
  })
  const fits = async (stage, selector = 'dialog[open]') => {
    const excess = await page.evaluate(selector => Math.max(...[...document.querySelectorAll(selector)]
      .map(el => el.scrollWidth - el.clientWidth)), selector)
    if (excess > 1) report.overflow.push({ locale, stage, excess })
    if (selector.includes('dialog')) report.dialogs++
  }
  try {
    await page.goto(home)
    await page.waitForSelector('[data-version]:not(:empty)')
    await page.waitForSelector('.topbar #entry-recordings')
    for (const width of [320, 375, 390, 768, 1280]) {
      await page.setViewportSize({ width, height: 667 })
      await fits('home ' + width, '.topbar, .topbar button, html')
    }
    await page.setViewportSize({ width: 375, height: 667 })
    await page.press('#entry-recordings', 'Enter')
    await page.waitForSelector('#record-empty')
    await page.press('#record-ai', 'Enter')
    await page.waitForSelector('#ai-key')
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    assert.equal(await page.evaluate(() => document.activeElement.id), 'entry-recordings')
    await checkInvitation(page, fits)
    await page.click('#open-join')
    const checkCleared = async selector => {
      for (const key of ['Control+z', 'Control+y', 'Control+Shift+z']) {
        await page.press(selector, key)
        assert.ok(!await page.inputValue(selector), 'An old value was restored in ' + selector)
      }
    }
    if (!baseline && locale === 'en') {
      await page.fill('#invite-input', guestUrl)
      await page.click('#back-from-invite')
      await page.click('#open-join')
      await checkCleared('#invite-input')
    }
    await page.fill('#invite-input', 'incomplete')
    await page.press('#invite-input', 'Enter')
    await page.waitForSelector('#invite-input[aria-invalid=true]')
    assert.ok(await page.isVisible('#entry-feedback'))
    await page.fill('#invite-input', guestUrl)
    await page.press('#invite-input', 'Enter')
    await page.waitForSelector('#join-form')
    assert.equal(await page.evaluate(() => document.documentElement.lang), locale)
    assert.equal(await page.evaluate(() => document.activeElement.id), 'join-heading')
    for (const [width, height] of sizes) {
      await page.setViewportSize({ width, height })
      const bottom = await page.locator('#join-button').evaluate(el => {
        window.scrollTo(0, 0)
        return Math.ceil(el.getBoundingClientRect().bottom - innerHeight)
      })
      const size = report.sizes[width] ??= { fits: 0, maxScroll: 0 }
      if (bottom <= 0) size.fits++
      size.maxScroll = Math.max(size.maxScroll, bottom)
      await fits('entry ' + width, 'html')
    }
    await page.setViewportSize({ width: 320, height: 568 })
    assert.deepEqual(await page.evaluate(() => window.attempts), [])
    await page.click('#preview-mic')
    await page.click('#preview-camera')
    await page.waitForSelector('#preview-camera-status:not(:empty)')
    // Ignore all short-lived toast messages. They expire before the user can
    // return from checking browser permissions.
    if (await page.isVisible('#preview-mic-status')) report.micFailure++
    if (await page.textContent('#preview-camera-status')) report.cameraFailure++
    if (await page.evaluate(() => ['preview-camera', 'preview-mic'].every(id => {
      const description = document.getElementById(id).getAttribute('aria-describedby')
      return description && document.getElementById(description)?.innerText.trim()
    }))) report.errorDescriptions++
    await fits('errors', 'html')
    assert.ok(await page.isEnabled('#join-button'))
    await page.click('#preview [data-input-options=audio]')
    await page.waitForSelector('#input-reveal')
    await page.press('#input-reveal', 'Enter')
    await page.waitForSelector('#input-reveal:enabled:not([aria-disabled=true])')
    if (await page.evaluate(() => document.activeElement.id === 'input-reveal')) report.pickerFocus++
    await fits('picker')
    await page.click('#input-settings')
    await page.waitForSelector('#audio-reveal')
    await page.press('#audio-reveal', 'Enter')
    await page.waitForSelector('#audio-reveal:enabled:not([aria-disabled=true])')
    if (await page.evaluate(() => document.activeElement.id === 'audio-reveal')) report.revealFocus++
    await fits('audio', '#settings-body')
    await page.click('#additional-settings-tab')
    await page.click('#settings-recordings')
    await page.waitForSelector('#recordings-dialog')
    await fits('recordings')
    await page.keyboard.press('Escape')
    await page.click('#settings-ai')
    await page.waitForSelector('#services-dialog')
    await page.check('#ai-temporary')
    await page.click('#ai-save')
    await page.waitForSelector('#ai-key-error:not(:empty)')
    assert.equal(await page.evaluate(() => document.activeElement.id), 'ai-key')
    await fits('AI services')
    if (!baseline) {
      assert.equal(await page.getAttribute('#ai-key', 'aria-invalid'), 'true')
      assert.match(await page.getAttribute('#ai-key', 'aria-describedby'), /ai-key-error/)
      await page.fill('#ai-key', 'invalid-fixture')
      assert.equal(await page.getAttribute('#ai-key', 'aria-invalid'), null)
      assert.equal(await page.textContent('#ai-key-error'), '')
      if (locale === 'en') {
        await page.keyboard.press('Escape')
        await page.click('#settings-ai')
        await checkCleared('#ai-key')
      }
    }
    assert.deepEqual(await page.evaluate(() => window.attempts), ['audio', 'camera', 'audio', 'audio'])
    // Layout only. Keep the isolated page offline and never join a room.
    await page.evaluate(() => {
      for (const dialog of document.querySelectorAll('dialog[open]')) dialog.close()
      document.getElementById('entry').hidden = true
      document.getElementById('call').hidden = false
      document.body.classList.add('is-in-call')
    })
    const recordingLabels = await page.evaluate(() => ['record-dock-label', 'record-browse'].map(id =>
      document.getElementById(id).textContent).concat(document.querySelector('.record-label').textContent))
    for (const width of [320, 360, 366, 375, 390, 412, 426, 460, 461, 540, 749, 750, 768, 844, 1081, 1280]) {
      await page.setViewportSize({ width, height: 740 })
      const wrapped = await page.evaluate(states => {
        const labels = [...document.querySelectorAll('.dock-button > span:not([class])')]
        const problems = []
        const dock = document.querySelector('.dock')
        for (const state of states) {
          document.getElementById('record-dock-label').textContent = state
          const rows = new Set([...dock.children].map(b => Math.round((b.offsetTop + b.offsetHeight / 2) / 16)))
          if (rows.size > (innerWidth < 750 ? 2 : 1)) problems.push('extra toolbar row')
          problems.push(...labels.filter(el => el.offsetHeight > parseFloat(getComputedStyle(el).fontSize) * 1.8)
            .map(el => el.parentElement.id))
        }
        return problems
      }, recordingLabels)
      await fits('toolbar ' + width, '.dock, .dock button')
      if (wrapped.length) report.wrapped[locale] = (report.wrapped[locale] ?? 0) + wrapped.length
      if (!baseline) assert.deepEqual(wrapped, [], locale + ' wrapped at ' + width)
      report.toolbars++
    }
    assert.deepEqual(errors, [])
  } catch (error) {
    console.error(locale, errors, await page.evaluate(() => ({
      hidden: document.hidden, attempts: window.attempts, active: document.activeElement.id,
      dialog: document.querySelector('dialog[open]')?.id, media: !!navigator.mediaDevices,
      hint: document.querySelector('#input-hint').textContent
    })))
    throw error
  } finally {
    await context.close()
  }
}

try {
  for (const locale of locales) await check(locale)
  report.medianInvitationHeight = report.invitationHeights.sort((a, b) => a - b)[Math.floor(report.invites / 2)]
  delete report.invitationHeights
  console.log(JSON.stringify(report))
  if (!baseline) {
    assert.deepEqual(report.overflow, [])
    assert.equal(report.guestBelowFold, 0)
    for (const [width, metric] of Object.entries(report.sizes)) {
      assert.equal(metric.fits, locales.length, 'Join is out of view at ' + width)
    }
    for (const metric of ['micFailure', 'cameraFailure', 'revealFocus', 'pickerFocus', 'errorDescriptions']) {
      assert.equal(report[metric], locales.length, metric)
    }
  }
} finally {
  await browser.close()
}
