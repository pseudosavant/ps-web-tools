// Local fixture for history limits, accessible controls, copy failure and localization.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const root = resolve(fileURLToPath(new URL('../', import.meta.url)))
const home = 'http://127.0.0.1:4173/meet/'
const html = (await readFile(resolve(root, 'index.html'), 'utf8'))
  .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
  .replace(/<link\b[^>]*>/gi, tag => tag.includes('rel="stylesheet"') ? tag : '')
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined })
try {
  const page = await browser.newPage({ viewport: { width: 320, height: 568 }, serviceWorkers: 'block', hasTouch: true })
  const errors = []
  page.setDefaultTimeout(15000)
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => {
    const url = route.request().url()
    if (url === home) return route.fulfill({ contentType: 'text/html', body: html })
    const path = resolve(root, url.slice(home.length))
    if (url.startsWith(home) && path.startsWith(root + sep)) return route.fulfill({ path })
    errors.push('Unexpected request')
    return route.abort()
  })
  await page.goto(home)
  await page.evaluate(async () => {
    const { CallView } = await import('./call-view.js')
    const { initializeLocalization, setLanguage } = await import('./i18n.js')
    await initializeLocalization()
    document.querySelector('#entry').hidden = true
    document.querySelector('#call').hidden = false
    document.querySelector('#first-invite').hidden = true
    document.body.classList.add('is-in-call')
    Object.defineProperty(navigator, 'clipboard', { value: { async writeText() { throw Error('denied') } } })
    window.view = new CallView({ notify: message => { window.notice = message } })
    window.language = async language => { await setLanguage(language); view.refreshLanguage() }
    for (let i = 0; i < 205; i++) {
      view.addChat('Reviewer' + i, i < 5 ? 'previously removed' : 'Status #' + i + ' **ok** ' + 'abc'.repeat(580))
    }
    view.setPanel('chat')
  })
  assert.equal(await page.locator('.chat-entry').count(), 200)
  const results = await page.evaluate(async () => {
    const rows = []
    for (const lang of ['en', 'ar', 'de', 'es', 'fr', 'hi', 'ja', 'pt-BR', 'zh-Hans']) {
      await window.language(lang)
      const field = document.querySelector('#chat-search')
      field.value = 'Status'
      const start = performance.now()
      field.dispatchEvent(new Event('input', { bubbles: true }))
      const ms = performance.now() - start
      const tools = document.querySelector('#chat-tools')
      rows.push({ lang, ms, overflow: Math.max(tools.scrollWidth - tools.clientWidth, document.documentElement.scrollWidth - innerWidth),
        found: document.querySelector('#chat-matches').textContent, width: field.clientWidth })
    }
    return rows
  })
  assert.ok(results.every(row => row.found === '200 / 200' && row.overflow <= 1 && row.width > 68), JSON.stringify(results))
  await page.fill('#chat-search', 'previously removed')
  assert.equal(await page.innerText('#chat-matches'), '0 / 0')
  await page.fill('#chat-search', 'Reviewer117')
  await page.click('.chat-match .chat-copy')
  assert.equal(await page.evaluate(() => window.notice), 'Select the message and copy it manually.')
  await page.evaluate(() => window.view.addChat('Guest', 'Update'))
  assert.equal(await page.locator('.chat-match bdi').textContent(), 'Reviewer117')
  await page.press('#chat-search', 'Escape')
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#chat-save')])
  const text = await readFile(await download.path(), 'utf8')
  assert.ok(!text.includes('previously removed') && !text.includes('] Reviewer5\n') && text.includes('] Guest\n  Update'))
  await page.fill('#chat-input', 'Private unsent message')
  await page.fill('#chat-search', 'Private query')
  await page.evaluate(() => window.view.reset())
  assert.equal(await page.locator('.chat-entry').count(), 0)
  assert.equal(await page.isVisible('#chat-tools'), false)
  await page.evaluate(() => {
    window.view.addChat('Guest', 'In a different meeting')
    window.view.setPanel('chat')
  })
  for (const selector of ['#chat-input', '#chat-search']) {
    for (const key of ['Control+z', 'Control+y']) {
      await page.press(selector, key)
      assert.ok(!await page.inputValue(selector), 'Old chat text restored')
    }
  }
  await page.fill('#chat-search', 'different meeting')
  assert.equal(await page.innerText('#chat-matches'), '1 / 1')
  assert.deepEqual(errors, [])
  console.log({ locales: results.length, messages: 200, searchMs: results.map(item => Math.round(item.ms)) })
} finally { await browser.close() }
