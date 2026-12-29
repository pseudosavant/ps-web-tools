// Explicit public beta smoke test. Only use synthetic devices, disposable
// meetings, temporary profiles and nonidentifying names. Never print links.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFile } from 'node:fs/promises'
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const home = 'https://pseudosavant.github.io/ps-web-tools/meet/'
const version = process.env.EXPECT_VERSION || JSON.parse(await readFile(new URL('../package.json', import.meta.url))).version
const count = Number(process.env.RUNS || 2)
const record = process.env.PUBLISHED_RECORDING === '1'
assert.ok(Number.isSafeInteger(count) && count >= 1 && count <= 12)
const launch = executablePath => chromium.launch({ executablePath,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--mute-audio'] })
const hostBrowser = await launch(process.env.CHROME_PATH)
let guestBrowser
async function setup(browser) {
  const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1200, height: 780 } })
  const page = await context.newPage()
  page.setDefaultTimeout(45000)
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text } } })
    window.counts = { relay: 0, early: 0 }
    document.addEventListener('click', event => {
      if (event.target.closest('#join-button, #open-create')) window.start = performance.now()
    }, true)
    document.addEventListener('playing', event => {
      if (event.target.matches('.media-audio')) window.audioMs ??= Math.round(performance.now() - window.start)
      if (event.target.matches('.tile:not(.tile-self) video')) {
        const count = () => {
          window.frameMs ??= Math.round(performance.now() - window.start)
          window.displayedFrames = (window.displayedFrames || 0) + 1
          if (window.displayedFrames < 12) event.target.requestVideoFrameCallback(count)
        }
        event.target.requestVideoFrameCallback(count)
      }
    }, true)
    const Native = WebSocket
    window.WebSocket = class extends Native {
      constructor(...args) {
        super(...args)
        if (!window.start) window.counts.early++
        this.addEventListener('open', () => { window.counts.relay++ })
      }
    }
  })
  return page
}
async function check(page) {
  assert.equal(await page.getAttribute('meta[name="room-to-meet-version"]', 'content'), version)
  await page.waitForFunction(v => document.querySelector('[data-version]')?.textContent.includes(v), version)
}
let passed = 0
try {
  guestBrowser = await launch(process.env.GUEST_PATH || process.env.CHROME_PATH)
  console.log(JSON.stringify({ version, host: hostBrowser.version(), guest: guestBrowser.version() }))
  for (let i = 0; i < count; i++) {
    const [a, b] = await Promise.all([setup(hostBrowser), setup(guestBrowser)])
    const [host, guest] = i % 2 ? [b, a] : [a, b]
    let stage = 'load'
    try {
      await host.goto(home)
      await check(host)
      if (record) await host.waitForSelector('.topbar #entry-recordings')
      stage = 'create'
      await host.click('#open-create')
      await host.waitForSelector('#first-invite')
      await host.click('#invite-button')
      await host.click('#copy-guest')
      const link = await host.evaluate(() => window.copied)
      assert.ok(link?.startsWith(home + '#'))
      await host.click('#links-dialog [data-close=links-dialog]')
      stage = 'capture'
      await host.click('#mic-button')
      await host.click('#camera-button')
      await host.waitForFunction(() => document.querySelector('.tile-self video')?.videoWidth)
      stage = 'invite'
      await guest.goto(link)
      await check(guest)
      await guest.fill('#display-name', 'Guest')
      stage = 'join'
      await guest.click('#join-button')
      await guest.waitForFunction(() => window.displayedFrames >= 10 && window.audioMs)
      const sample = await guest.evaluate(() => ({ audio: window.audioMs, video: window.frameMs, ...window.counts }))
      assert.ok(sample.relay > 0 && sample.early === 0)
      if (record) {
        stage = 'record'
        await host.click('.dock #record-open')
        assert.ok(await host.isHidden('#record-bar'))
        await host.click('#record-start')
        await guest.waitForSelector('#record-notice')
        await host.waitForSelector('#record-open[data-recording]')
        await guest.click('#record-dismiss')
        await guest.waitForSelector('#record-bar[data-phase=live]')
        await guest.click('#record-open')
        await guest.waitForSelector('#record-stop')
        await host.waitForTimeout(2400)
        await guest.click('#record-stop')
        stage = 'review'
        await host.waitForSelector('#recordings-list .recording-player')
        const [download] = await Promise.all([host.waitForEvent('download'), host.click('[data-record=zip]')])
        sample.zipBytes = (await readFile(await download.path())).length
        assert.ok(sample.zipBytes > 1000)
        await host.click('[data-record=notes]')
        await host.waitForSelector('#transcript-settings')
        assert.ok(await host.isHidden('#transcribe'))
        await host.keyboard.press('Escape')
        await host.keyboard.press('Escape')
      }
      stage = 'end'
      await host.click('#leave-button')
      await host.click('#end-meeting')
      await guest.waitForSelector('#post-call')
      if (record) await host.waitForSelector('#post-call #entry-recordings')
      console.log(JSON.stringify({ trial: i + 1, host: i % 2 ? 'second' : 'first', ...sample }))
      passed++
    } catch (error) {
      // Playwright call logs can contain full navigation URLs.
      const sample = await guest.evaluate(() => ({ audio: window.audioMs, video: window.frameMs, ...window.counts })).catch(() => ({}))
      console.log(JSON.stringify({ trial: i + 1, stage, error: error.name, ...sample }))
      process.exitCode = 1
    } finally { await Promise.all([a.context().close(), b.context().close()]) }
  }
  console.log(JSON.stringify({ passed, count }))
} finally {
  await guestBrowser?.close()
  await hostBrowser.close()
}
