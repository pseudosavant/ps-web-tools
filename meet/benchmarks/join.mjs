// Run with a locally available Playwright installation. No public signaling or STUN traffic.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve, sep } from 'node:path'
import { readFile } from 'node:fs/promises'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const root = resolve(process.env.MEETING_ROOT || fileURLToPath(new URL('../', import.meta.url)))
const home = 'http://127.0.0.1:4173/meet/'
const checks = process.argv.includes('--check-call') ? await import('./check-call.mjs') : null
const recordingSoak = process.argv.includes('--record-call')
const count = checks || recordingSoak ? 1 : Number(process.env.RUNS || 5)
const delay = Number(process.env.RELAY_MS || 0)
const preview = Number(process.env.PREVIEW_MS ?? 500)
assert.ok(Number.isSafeInteger(count) && count > 0 && delay >= 0 && preview >= 0)
const modes = checks || recordingSoak ? ['automatic'] : (process.env.MODES || 'open,automatic').split(',')
assert.ok(modes.every(mode => ['open', 'automatic', 'organizer'].includes(mode)))
assert.ok(!process.env.LOBBY_ONLY || !process.env.RELAY_ONLY, 'Choose one discovery failure to simulate')
const coldGuest = process.env.COLD_GUEST === '1'
const launch = executablePath => chromium.launch({
  executablePath: executablePath || undefined,
  args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    ...(process.env.RECOVERY23 === '1' ? ['--use-file-for-fake-video-capture=' + resolve(process.env.TEST_CAMERA)] : []),
    '--disable-features=WebRtcHideLocalIpsWithMdns'],
})
const browser = await launch(process.env.CHROME_PATH)
const joined = new WeakSet()
const rows = []
const errors = []
const relays = new Map()
let offline = false

function matches(event, filters) {
  return filters.some(filter =>
    (!filter.kinds || filter.kinds.includes(event.kind)) &&
    (!filter.since || event.created_at >= filter.since) &&
    Object.entries(filter).filter(([key]) => key.startsWith('#')).every(([key, values]) =>
      event.tags.some(([tag, value]) => tag === key.slice(1) && values.includes(value))))
}

function relay(route) {
  const host = new URL(route.url()).host
  if (!relays.has(host)) relays.set(host, new Set())
  const group = relays.get(host)
  const client = { route, subscriptions: new Map() }
  group.add(client)
  route.onClose(() => group.delete(client))
  const send = (target, data) => {
    const deliver = () => { if (group.has(target)) target.route.send(JSON.stringify(data)) }
    if (delay) setTimeout(deliver, delay)
    else deliver()
  }
  route.onMessage(data => {
    const [type, id, ...filters] = JSON.parse(String(data))
    if (type === 'REQ') {
      client.subscriptions.set(id, filters)
      send(client, ['EOSE', id])
    } else if (type === 'CLOSE') client.subscriptions.delete(id)
    else if (type === 'EVENT') {
      if (offline) return
      send(client, ['OK', id.id, true, ''])
      for (const target of group) {
        for (const [key, rules] of target.subscriptions) {
          if (matches(id, rules)) send(target, ['EVENT', key, id])
        }
      }
    }
  })
}

async function makePage(root, client = browser) {
  const context = await client.newContext({ serviceWorkers: 'block', locale: 'en-US', viewport: { width: 800, height: 660 } })
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', async route => {
    const url = route.request().url()
    if (!url.startsWith(home)) return route.abort()
    const path = resolve(root, url.slice(home.length).split(/[?#]/)[0] || 'index.html')
    if (!path.startsWith(root + sep)) return route.abort()
    if (process.env.BLUR23 === '1' && path === resolve(root, 'background-effects.js')) {
      let source = await readFile(path, 'utf8')
      if (process.env.SETTLE23 === '1') {
        source = source.replace('  let presentedSize = activeSize', '  let settleUntil = 0\n  let presentedSize = activeSize')
          .replace('      presentedSize = activeSize', '      if (packedXL && activeSize.w >= 1024) settleUntil = performance.now() + 2000\n      presentedSize = activeSize')
          .replace('(compiling || portrait !== wasPortrait)', '(compiling || portrait !== wasPortrait || performance.now() < settleUntil)')
      }
      const key = '    frames.present(result)'
      assert.ok(source.includes(key))
      const probe = `
    const log = window.outputChanges ??= []
    const last = log.at(-1)
    if (last?.height !== frames.canvas.height || last?.grid !== activeSize.w) {
      log.push({ ms: Math.round(performance.now()), height: frames.canvas.height, grid: activeSize.w })
    }`
      return route.fulfill({ contentType: 'text/javascript', body: source.replace(key, key + probe) })
    }
    await route.fulfill({ path })
  })
  await page.routeWebSocket(/.*/, route => {
    assert.ok(joined.has(page), 'A relay opened before Join')
    relay(route)
  })
  if (process.env.LOBBY_ONLY) {
    await page.exposeFunction('stopRelayTraffic', () => { offline = true })
  }
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text } } })
    window.pcs = []
    window.kdf = []
    window.RTCPeerConnection = class extends RTCPeerConnection {
      constructor(config) {
        super({ ...config, iceServers: [] })
        window.pcs.push(this)
        if (window.stopRelayTraffic) this.addEventListener('connectionstatechange', () => {
          if (this.connectionState === 'connected') void window.stopRelayTraffic()
        })
      }
    }
    const derive = crypto.subtle.deriveBits.bind(crypto.subtle)
    crypto.subtle.deriveBits = async (...args) => {
      const start = performance.now()
      const result = await derive(...args)
      if (args[0].name === 'PBKDF2') window.kdf.push([start, performance.now()])
      return result
    }
    document.addEventListener('click', e => {
      if (e.target.closest('#join-button, #open-create')) window.clickTime = performance.now()
    }, true)
    document.addEventListener('playing', e => {
      if (e.target.matches('.tile:not(.tile-self) video')) window.playback ??= performance.now() - window.clickTime
    }, true)
    new MutationObserver(() => {
      if (window.clickTime && document.querySelector('#call:not([hidden])')) window.entered ??= performance.now() - window.clickTime
    }).observe(document, { subtree: true, attributes: true, attributeFilter: ['hidden'] })
  })
  return page
}

async function load(page, url) {
  await page.goto(url)
  if (process.env.RELAY_ONLY) {
    // Simulate an unavailable direct signaling route in both clients.
    await page.evaluate(async () => {
      const { CallDiscovery } = await import('./call-discovery.js')
      CallDiscovery.prototype.receive = () => {}
    })
  }
}

async function run(mode, guestClient) {
  offline = false
  let late
  const [host, guest] = await Promise.all([makePage(root), makePage(resolve(process.env.GUEST_ROOT || root), guestClient)])
  try {
    if (checks) await checks.prepare(host, guest)
    await load(host, home)
    if (checks) await checks.checkMeetings(host)
    if (mode !== 'automatic') {
      await host.click('#edit-options')
      if (mode === 'open') await host.selectOption('#room-type', 'open')
      else await host.selectOption('#default-admission', mode)
      await host.click('#create-submit')
    }
    joined.add(host)
    await host.click('#open-create')
    await host.waitForSelector('#first-invite')
    await host.click('#invite-button')
    await host.click('#copy-guest')
    const link = await host.evaluate(() => window.copied)
    if (checks) await checks.invitation(host, link)
    await host.click('#links-dialog [data-close=links-dialog]')
    await host.waitForFunction(() => window.entered)
    const created = await host.evaluate(() => Math.round(window.entered))
    // Limit software video encoding and compositing on headless test machines.
    if (process.env.RECOVERY23 !== '1') await host.evaluate(() => {
      for (const [key, value] of [['height', '360'], ['frameRate', '15']]) {
        const select = document.querySelector('[data-quality="camera"] [data-quality-key="' + key + '"]')
        select.value = value
        select.dispatchEvent(new Event('change'))
      }
    })
    await host.click('#camera-button')
    await host.waitForFunction(() => document.querySelector('.tile-self video')?.videoWidth > 0)
    await load(guest, link)
    await guest.fill('#display-name', 'Guest')
    if (checks) await checks.preview(guest)
    if (preview) await guest.waitForTimeout(preview)
    assert.equal(await guest.evaluate(() => window.pcs.length), 0)
    joined.add(guest)
    await guest.click('#join-button')
    if (mode === 'organizer') {
      await host.click('#dock-people')
      await host.waitForSelector('#waiting-people [data-action=admit]')
      assert.equal(await guest.evaluate(() => window.pcs.some(pc => pc.getReceivers().length > 0)), false)
      await host.click('#waiting-people [data-action=admit]')
    }
    await guest.waitForFunction(() => window.playback && [...document.querySelectorAll('.tile:not(.tile-self) video')].some(el => el.videoWidth > 0))
    await guest.click('#dock-people')
    await guest.click('#people-connections summary')
    await guest.waitForFunction(() => document.querySelector('#startup-timing dl').dataset.timing?.includes('mediaPlaying'))
    const result = await guest.evaluate(() => {
      const timing = Object.fromEntries(JSON.parse(document.querySelector('#startup-timing dl').dataset.timing)[1])
      const lobby = window.kdf.at(0)
      const call = window.kdf.at(-1)
      const [lobbyKdf, callKdf] = [lobby, call].map(([start, end]) => Math.round(end - start))
      return { playback: Math.round(window.playback), ...timing, lobbyKdf, callKdf,
        connected: window.pcs.filter(pc => pc.connectionState === 'connected').length }
    })
    if (process.env.LOBBY_ONLY) assert.ok(offline, 'Lobby relay cutoff did not activate')
    if (process.env.RELAY_ONLY) assert.ok(relays.size > 7, 'The public fallback did not start')
    assert.equal(result.connected, 2)
    assert.ok(result.callVerified >= result.lobbyVerified && result.playback >= result.callVerified)
    const joinLate = async () => {
      late = await makePage(root)
      await load(late, link)
      await late.fill('#display-name', 'Late arrival')
      joined.add(late)
      await late.click('#join-button')
      return late
    }
    if (checks) await checks.inCall(host, guest, joinLate)
    if (recordingSoak) await (await import('./recording-call.mjs')).checkRecordingCall(host, guest, joinLate)
    assert.deepEqual(errors, [])
    const phases = {}
    if (Number.isFinite(result.lobbyConstructed)) {
      phases.lobbyConstructorMs = result.lobbyConstructed - result.lobbyNegotiation
      if (Number.isFinite(result.lobbyIce)) phases.lobbyToIceMs = result.lobbyIce - result.lobbyConstructed
    }
    return { mode, created, ...result, ...phases, relayHosts: relays.size }
  } finally {
    await Promise.all([host.context().close(), guest.context().close(), late?.context().close()])
    relays.clear()
  }
}

try {
  console.log(JSON.stringify({ browser: browser.version(), count, delay, preview, coldGuest }))
  for (let n = 0; n < count; n++) {
    for (const mode of modes) {
      let result
      // An isolated context can still reuse the organizer's process-wide
      // encoder capabilities, hiding the first join cost on Windows.
      const guestClient = coldGuest ? await launch(process.env.GUEST_PATH || process.env.CHROME_PATH) : browser
      if (coldGuest && n === 0 && mode === modes[0]) console.log(JSON.stringify({ guestBrowser: guestClient.version() }))
      try { result = await run(mode, guestClient) }
      catch (err) {
        if (checks || recordingSoak || err.name !== 'TimeoutError') throw err
        process.exitCode = 1
        console.log(JSON.stringify({ mode, timeout: true }))
        continue
      } finally {
        if (coldGuest) await guestClient.close()
      }
      rows.push(result)
      console.log(JSON.stringify(result))
    }
  }
  for (const mode of modes) {
    const sample = rows.filter(row => row.mode === mode)
    if (!sample.length) continue
    const medians = {}
    for (const key of Object.keys(sample[0]).filter(k => k !== 'mode')) {
      const times = sample.map(row => row[key]).sort((a, b) => a - b)
      medians[key] = (times[Math.floor(times.length / 2)] + times[Math.floor((times.length - 1) / 2)]) / 2
    }
    console.log(JSON.stringify({ mode, medians, successful: sample.length }))
  }
} finally {
  await browser.close()
}
