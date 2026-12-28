// Exercise the real controls in a synthetic call. No signaling, devices or remote assets.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const root = resolve(process.env.MEETING_ROOT || fileURLToPath(new URL('../', import.meta.url)))
const home = 'https://127.0.0.1:4173/meet/'
const app = await readFile(resolve(root, 'app.js'), 'utf8')
const baseline = process.argv.includes('--baseline')
const locales = ['en', 'de', 'es', 'fr', 'hi', 'ja', 'ar', 'pt-BR', 'zh-Hans']
const report = { errors: [], failures: [], transitions: {}, cases: 0, clipped: 0, narrow: 0, minLog: Infinity,
  coveredComposer: 0, coveredToolbar: 0, coveredNotice: 0, staleLog: 0, panelChecks: 0, reducedMotion: true }
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined })
const frame = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))

// Only the fixture response can create this in-memory session.
const fixture = `
window.fixture = {
  view, notify,
  async start() {
    const participants = [
      { peerId: 'host', userId: 'host', isSelf: true, connected: true, name: 'Host' },
      { peerId: 'visitor', userId: 'visitor', connected: true, name: 'Reviewer with a long display name' },
    ]
    const state = { phase: 'active', participants, selfPeerId: 'host', isOrganizer: true, waiting: [], admission: 'automatic' }
    this.state = state
    active = {
      health: typeof CallHealth === 'function' ? new CallHealth() : null,
      invite: { title: 'Project updates and next steps' }, allowed: new Set(['visitor']), sessionId: 'fixture',
      chat: { async send({ text }) { window.sent = text } },
      session: { state, activeCall: { targets: () => ['visitor'], displayPeers: () => new Map([['visitor', 'visitor']]), peerIdFor: id => id, selfPeerId: 'host' } },
    }
    showCall(true)
    renderMedia()
    for (let i = 0; i < 200; i++) view.addChat('Guest ' + i, 'Project update ' + i)
  },
  finish() {
    active = null
    view.reset()
    showCall(false)
  },
  transfer(status) {
    view.renderFiles(status ? [{ id: 'report', name: 'Quarterly-report-with-a-long-name.pdf', size: 4096, bytes: 0,
      direction: 'receive', peerId: 'visitor', status }] : [])
  },
  async language(lang) {
    const { setLanguage } = await import('./i18n.js')
    await setLanguage(lang)
  },
}
`

async function setup(touch) {
  const page = await browser.newPage({ serviceWorkers: 'block', locale: 'en', hasTouch: touch, reducedMotion: 'reduce',
    viewport: touch ? { width: 390, height: 844 } : { width: 1280, height: 800 } })
  page.setDefaultTimeout(10000)
  page.on('pageerror', error => report.errors.push(error.message))
  await page.route('**/*', route => {
    const url = route.request().url()
    if (url === home + 'app.js') return route.fulfill({ contentType: 'text/javascript', body: app + fixture })
    if (url.endsWith('/longpipe-support.js')) return route.fulfill({
      contentType: 'text/javascript', body: 'self.postMessage({ webgl: false, webgpu: false })',
    })
    const path = resolve(root, url.slice(home.length).split(/[?#]/)[0] || 'index.html')
    if (url.startsWith(home) && path.startsWith(root + sep)) return route.fulfill({ path })
    report.errors.push('Unexpected network request')
    return route.abort()
  })
  await page.routeWebSocket(/.*/, socket => { report.errors.push('Unexpected relay'); socket.close() })
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'mediaDevices', { value: new EventTarget() })
    navigator.mediaDevices.enumerateDevices = async () => []
    Object.defineProperty(navigator, 'wakeLock', { value: undefined })
    const viewport = Object.assign(new EventTarget(), { scale: 1, offsetTop: 0, height: innerHeight })
    Object.defineProperty(window, 'visualViewport', { value: viewport })
    window.keyboard = (height, offset = 0) => {
      viewport.height = height
      viewport.offsetTop = offset
      viewport.dispatchEvent(new Event('resize'))
    }
    window.addEventListener('resize', () => window.keyboard(innerHeight))
  })
  await page.goto(home)
  await page.waitForFunction(() => window.fixture)
  await page.evaluate(() => fixture.start())
  return page
}

async function screenshot(page, name) {
  if (process.env.A11Y_SCREENS) await page.screenshot({
    path: resolve(process.env.A11Y_SCREENS, (baseline ? 'before-' : 'after-') + name + '.png'),
  })
}

async function keyboardChecks(page) {
  const focused = () => page.evaluate(() => document.activeElement.id || document.activeElement.dataset.panel || document.activeElement.className)
  const results = report.transitions
  await page.press('#header-people', 'Enter')
  results.headerOpen = await focused()
  await page.keyboard.press('Escape')
  results.headerClose = await focused()
  await page.press('#dock-chat', 'Enter')
  results.chatOpen = await focused()
  if (await page.isVisible('#chat-jump')) await page.click('#chat-jump')
  await page.focus('#chat-log')
  results.copyStops = await page.locator('.chat-copy').evaluateAll(buttons => buttons.filter(button => button.tabIndex >= 0).length)
  await page.keyboard.press('Tab')
  await page.keyboard.press('Tab')
  results.afterHistory = await focused()
  if (!baseline) {
    const current = () => page.evaluate(() => {
      const copy = document.activeElement
      const text = document.getElementById(copy.getAttribute('aria-describedby'))
      return copy.matches('.chat-copy[tabindex="0"]') &&
        copy.getAttribute('aria-label').includes(copy.parentElement.querySelector('bdi').textContent) && text?.textContent
    })
    await page.keyboard.press('Shift+Tab')
    assert.equal(await current(), 'Project update 199')
    await page.keyboard.press('ArrowUp')
    assert.equal(await current(), 'Project update 198')
    await page.evaluate(() => fixture.view.addChat('Guest', 'Next update'))
    assert.equal(await current(), 'Project update 198')
    await page.keyboard.press('Home')
    assert.equal(await current(), 'Project update 1')
    await page.evaluate(() => fixture.view.addChat('Guest', 'Last update'))
    assert.equal(await current(), 'Project update 2')
    await page.keyboard.press('End')
    assert.equal(await current(), 'Last update')
  }
  await page.fill('#chat-search', 'Project update 16')
  await page.press('#chat-search', 'Escape')
  results.searchCleared = await page.isVisible('#side-panel') && !await page.inputValue('#chat-search')
  await page.press('[data-panel=chat]', 'ArrowRight')
  results.arrow = await focused()
  if (!baseline) {
    assert.equal(await page.getByRole('tab', { selected: true }).getAttribute('aria-controls'), 'panel-people')
    assert.equal(await page.getByRole('tabpanel').getAttribute('aria-labelledby'), results.arrow)
    await page.keyboard.press('End')
    assert.equal(await focused(), 'tab-files')
    await page.keyboard.press('Home')
    assert.equal(await focused(), 'tab-chat')
    await page.evaluate(() => fixture.language('ar'))
    await page.keyboard.press('ArrowLeft')
    results.rtl = await focused()
    assert.equal(results.rtl, 'tab-people')
    await page.evaluate(() => fixture.language('en'))
    await page.focus('#people-list [data-action=mute]')
    await page.evaluate(() => {
      fixture.state.participants[1].muted = true
      fixture.view.renderPeople(fixture.state)
    })
    assert.equal(await focused(), 'people-list-heading')
    await page.evaluate(() => fixture.transfer('offered'))
    await page.press('#tab-files', 'Enter')
    await page.focus('#file-offers [data-action=accept]')
    await page.evaluate(() => fixture.transfer('transferring'))
    assert.equal(await focused(), 'file-row')
    await page.focus('#file-list [data-action=cancel]')
    await page.evaluate(() => fixture.transfer('failed'))
    assert.equal(await focused(), 'file-row')
    await page.evaluate(() => fixture.transfer(null))
    assert.equal(await focused(), 'file-share-heading')
  }
  await page.keyboard.press('Escape')
  results.closeAfterSwitch = await focused()
  await page.press('#settings-button', 'Enter')
  await page.press('#camera-settings-tab', 'End')
  await page.press('#keyboard-shortcuts-button', 'Enter')
  await page.keyboard.press('Escape')
  results.nested = await focused()
  await page.keyboard.press('Escape')
  results.settings = await focused()
  await page.evaluate(() => fixture.view.showReaction('visitor', '👍'))
  report.reducedMotion = await page.evaluate(() => !document.getAnimations().length)
  if (!baseline) {
    assert.equal(results.headerOpen, 'panel-people')
    assert.equal(results.headerClose, 'header-people')
    assert.equal(results.chatOpen, 'chat-log')
    assert.equal(results.copyStops, 1)
    assert.equal(results.afterHistory, 'chat-input')
    assert.ok(results.searchCleared)
    assert.equal(results.arrow, 'tab-people')
    assert.equal(results.closeAfterSwitch, 'dock-chat')
    assert.equal(results.nested, 'keyboard-shortcuts-button')
    assert.equal(results.settings, 'settings-button')
    assert.ok(report.reducedMotion)
  }
}

async function geometry(page, name, keyboard = false) {
  await frame(page)
  const row = await page.evaluate(() => {
    const bounds = selector => document.querySelector(selector).getBoundingClientRect()
    const viewport = window.visualViewport
    const top = viewport.offsetTop, bottom = viewport.offsetTop + viewport.height
    const fits = selector => {
      const element = document.querySelector(selector)
      const rect = bounds(selector)
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
      return rect.width > 0 && rect.top >= top - 1 && rect.bottom <= bottom + 1 && !!hit && element.contains(hit)
    }
    const panel = document.querySelector('#side-panel')
    const log = document.getElementById('chat-log')
    const notice = bounds('#notices .notice:last-child')
    const overlap = ['#chat-input', '#chat-search', '.panel-header', '.dock'].some(selector => {
      const rect = bounds(selector)
      return rect.width && notice.top < rect.bottom && notice.bottom > rect.top &&
        notice.left < rect.right && notice.right > rect.left
    })
    const buttons = Array.from(panel.querySelectorAll('.panel-header button, #chat-tools button, .chat-form button')).filter(e => e.offsetHeight)
    return {
      height: Math.round(bounds('#chat-log').height),
      stale: log.scrollHeight - log.scrollTop - log.clientHeight > 2,
      composer: fits('#chat-input') && fits('#chat-form button'),
      toolbar: fits('#close-panel') && fits('[data-panel=people]') && fits('#dock-chat') &&
        fits('#camera-button') && fits('#leave-button'),
      notice: !overlap && notice.top >= top - 1 && notice.bottom <= bottom + 1,
      narrow: buttons.filter(b => b.offsetWidth < 40 || b.offsetHeight < 40).map(b => b.id || b.dataset.panel),
      overflow: Math.max(panel.scrollWidth - panel.clientWidth, document.documentElement.scrollWidth - innerWidth, log.scrollWidth - log.clientWidth),
    }
  })
  report.cases++
  report.minLog = Math.min(report.minLog, row.height)
  if (row.overflow > 1) report.clipped++
  if (row.stale) report.staleLog++
  if (row.narrow.length) report.narrow++
  if (!row.composer) report.coveredComposer++
  if (!keyboard && !row.toolbar) report.coveredToolbar++
  if (!row.notice) report.coveredNotice++
  if (row.overflow > 1 || row.stale || row.narrow.length || !row.composer || (!keyboard && !row.toolbar) || !row.notice || row.height < 44) {
    if (report.failures.length < 10) report.failures.push({ name, ...row })
  }
}

async function panelChecks(page) {
  await page.setViewportSize({ width: 320, height: 568 })
  await page.evaluate(() => {
    document.getElementById('notices').replaceChildren()
    fixture.state.canApprove = true
    fixture.state.waiting = [{ peerId: 'next', name: 'Guest with an unusually long name' }]
    fixture.view.renderPeople(fixture.state)
    fixture.transfer('offered')
  })
  for (const lang of locales) {
    await page.evaluate(lang => fixture.language(lang), lang)
    for (const panel of ['people', 'files']) {
      await page.tap('[data-panel=' + panel + ']')
      await frame(page)
      const issues = await page.evaluate(panel => {
        const current = document.getElementById('panel-' + panel)
        const actions = [...current.querySelectorAll('button:not(:disabled)')].filter(button => button.offsetHeight)
        const small = actions.filter(button => button.offsetWidth < 40 || button.offsetHeight < 40)
        return { hidden: current.hidden, overflow: current.scrollWidth - current.clientWidth,
          small: small.map(button => button.id || button.dataset.action) }
      }, panel)
      if (issues.hidden || issues.overflow > 1 || issues.small.length) report.failures.push({ lang, panel, ...issues })
      report.panelChecks++
    }
    if (lang === 'de') await screenshot(page, 'files')
  }
}

async function layoutChecks(page) {
  await page.click('#dock-chat')
  await page.evaluate(() => {
    document.getElementById('chat-jump').click()
    fixture.notify('A participant joined the meeting.', 180000)
  })
  for (const lang of locales) {
    await page.evaluate(lang => fixture.language(lang), lang)
    for (const [width, height] of [[320, 568], [360, 640], [390, 844], [568, 320], [600, 344],
      [667, 375], [844, 390], [768, 448], [1024, 480], [1024, 768]]) {
      await page.setViewportSize({ width, height })
      await page.evaluate(() => {
        const panel = document.getElementById('side-panel')
        panel.scrollIntoView({ block: 'nearest' })
        document.getElementById('chat-input').focus()
      })
      await geometry(page, lang + '-' + width + '-' + height)
      if (lang === 'de' && [320, 568, 600, 667, 844, 1024].includes(width)) await screenshot(page, lang + '-' + width + '-' + height)
    }
    await page.setViewportSize({ width: 390, height: 844 })
    await page.focus('#chat-input')
    await page.evaluate(() => keyboard(364, 94))
    await geometry(page, lang + '-keyboard', true)
    if (lang === 'fr') await screenshot(page, 'keyboard')
    await page.evaluate(() => keyboard(innerHeight))
    await page.setViewportSize({ width: 667, height: 375 })
    await frame(page)
    await page.focus('#chat-input')
    await page.evaluate(() => keyboard(205, 48))
    await geometry(page, lang + '-short-keyboard', true)
    if (lang === 'ar') await screenshot(page, 'short-keyboard')
    await page.evaluate(() => keyboard(innerHeight))
  }
  if (!baseline) {
    await page.fill('#chat-input', 'A short note')
    await page.evaluate(() => keyboard(205, 48))
    await page.tap('#chat-form button')
    assert.equal(await page.evaluate(() => window.sent), 'A short note')
    assert.equal(await page.inputValue('#chat-input'), '')
    await page.evaluate(() => keyboard(innerHeight))
    await page.fill('#chat-search', 'Project update 143')
    await page.evaluate(() => keyboard(205, 48))
    await frame(page)
    assert.equal(await page.innerText('#chat-matches'), '1 / 1')
    assert.ok(await page.isVisible('#chat-search'))
    assert.equal(await page.locator('.chat-match bdi').textContent(), 'Guest 143')
    await page.press('#chat-search', 'Escape')
    await page.evaluate(() => keyboard(innerHeight))
    assert.equal(await page.getAttribute('#side-panel', 'data-keyboard'), null)
    assert.equal(await page.locator('body > #notices').count(), 1)
  }
  await panelChecks(page)
  if (!baseline) assert.deepEqual(report.failures, [])
}

try {
  const desktop = await setup(false)
  await keyboardChecks(desktop)
  await desktop.evaluate(() => fixture.finish())
  await desktop.close()
  const phone = await setup(true)
  await layoutChecks(phone)
  await phone.evaluate(() => fixture.finish())
  assert.deepEqual(report.errors, [])
} finally {
  console.log(JSON.stringify(report))
  await browser.close()
}
