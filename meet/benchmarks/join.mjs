// Run with a locally available Playwright installation. No public signaling or STUN traffic.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve, sep } from 'node:path'
import { readFile } from 'node:fs/promises'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const root = resolve(process.env.MEETING_ROOT || fileURLToPath(new URL('../', import.meta.url)))
const checks = process.argv.includes('--check-call') ? await import('./check-call.mjs') : null
const recordingSoak = process.argv.includes('--record-call')
const cycle = process.argv.includes('--media-cycle') ? await import('./media-cycle.mjs') : null
const screens = process.argv.includes('--screens')
const portable = process.argv.includes('--portable')
const groupCall = process.argv.includes('--health') ? await import('./check-health.mjs') :
  process.argv.includes('--partial-join') ? await import('./partial-join.mjs') :
  process.argv.includes('--repeat') ? await import('./check-repeat.mjs') :
  process.argv.includes('--endurance') ? await import('./endurance.mjs') :
  process.argv.includes('--outages') ? await import('./check-outages.mjs') :
  process.argv.includes('--impairment') ? await import('./impairment.mjs') :
  portable ? await import('./check-portable.mjs') :
  process.argv.includes('--files') ? await import('./check-transfers.mjs') :
  screens ? await import('./screens.mjs') : process.argv.includes('--group') ? await import('./group-call.mjs') : null
// At eight participants, mirroring seven relays through Playwright's
// control channel can delay the test driver itself. Reuse the same relay
// logic with direct loopback sockets for the larger browser benchmark.
const local = groupCall?.openRelay && process.env.WS_PATH ? await groupCall.openRelay(relay, root) : null
const home = 'http://127.0.0.1:' + (local?.port ?? 4173) + '/meet/'
const rejoin = process.argv.includes('--rejoin')
const removal = process.argv.includes('--check-removal')
assert.ok([checks, recordingSoak, rejoin, removal, cycle, groupCall].filter(Boolean).length <= 1, 'Choose one call scenario')
const count = checks || recordingSoak || removal ? 1 : Number(process.env.RUNS || (groupCall ? 1 : 5))
const delay = Number(process.env.RELAY_MS || 0)
const preview = Number(process.env.PREVIEW_MS ?? 500)
assert.ok(Number.isSafeInteger(count) && count > 0 && delay >= 0 && preview >= 0)
const modes = checks || recordingSoak || removal || groupCall ? ['automatic'] : (process.env.MODES || 'open,automatic').split(',')
assert.ok(modes.every(mode => ['open', 'automatic', 'organizer'].includes(mode)))
const miss = process.env.MISS_CONTROL
if (miss) {
  assert.ok(!checks && !recordingSoak && !rejoin && !removal && !cycle, 'Use MISS_CONTROL on a fresh join')
  assert.ok(/^(?:host:(?:hello|present|admit|lobby)|guest:(?:hello|present|lobby-name))$/.test(miss))
  if (miss.includes('lobby')) assert.deepEqual(modes, ['organizer'])
  if (miss.endsWith('admit')) assert.ok(!modes.includes('open'))
}
assert.ok(!process.env.LOBBY_ONLY || !process.env.RELAY_ONLY, 'Choose one discovery failure to simulate')
const coldGuest = process.env.COLD_GUEST === '1'
const launch = executablePath => chromium.launch({
  executablePath: executablePath || undefined,
  args: [cycle ? '--use-fake-device-for-media-stream=device-count=2' : '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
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

function relay(route, page) {
  const host = new URL(route.url()).host
  if (!relays.has(host)) relays.set(host, new Set())
  const group = relays.get(host)
  const client = { route, page, subscriptions: new Map() }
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
        if (groupCall?.block?.(page, target.page)) continue
        for (const [key, rules] of target.subscriptions) {
          if (matches(id, rules)) send(target, ['EVENT', key, id])
        }
      }
    }
  })
}

async function disconnectRelays() {
  const clients = [...relays.values()].flatMap(group => [...group])
  for (const group of relays.values()) group.clear()
  await Promise.all(clients.map(({ route }) => route.close({ code: 1012, reason: 'Local relay restart' })))
  return clients.length
}

async function makePage(root, client = browser, role = 'guest') {
  const context = await client.newContext({ serviceWorkers: 'block', locale: 'en-US', viewport: { width: 800, height: 660 },
    ...(groupCall && process.env.VIEW_DENSITY ? { deviceScaleFactor: Number(process.env.VIEW_DENSITY) } : {}) })
  const page = await context.newPage()
  page.setDefaultTimeout(15000)
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', async route => {
    const url = route.request().url()
    if (!url.startsWith(home)) return route.abort()
    const path = resolve(root, url.slice(home.length).split(/[?#]/)[0] || 'index.html')
    if (!path.startsWith(root + sep)) return route.abort()
    if (local && url === home) return route.continue()
    if (miss?.startsWith(role + ':') && path === resolve(root, 'session.js')) {
      // Simulate an application message that never arrived. Keep the normal
      // transport, admission, challenge checks and retry timers on both sides.
      const source = await readFile(path, 'utf8')
      const marker = 'await control.send('
      assert.equal(source.split(marker).length, 2)
      const skip = `if (!window.missed && message.type === ${JSON.stringify(miss.split(':')[1])}) {
        window.missed = true
        return true
      }\n      `
      return route.fulfill({ contentType: 'text/javascript', body: source.replace(marker, skip + marker) })
    }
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
  if (local) await page.addInitScript(() => {
    window.WebSocket = class extends WebSocket {
      constructor(url, protocols) {
        if (!window.clickTime) throw Error('Socket before Join')
        super('ws://' + location.host + '/relay/' + encodeURIComponent(new URL(url).host), protocols)
      }
    }
  })
  else await page.routeWebSocket(/.*/, route => {
    assert.ok(joined.has(page), 'A relay opened before Join')
    relay(route, page)
  })
  if (process.env.LOBBY_ONLY) {
    await page.exposeFunction('stopRelayTraffic', () => { offline = true })
  }
  if (process.env.ENTRY_TASKS) await page.addInitScript(() => {
    const tasks = []
    new PerformanceObserver(list => {
      for (const { startTime, duration } of list.getEntries()) tasks.push({ startTime, duration })
    }).observe({ type: 'longtask', buffered: true })
    window.entryTasks = () => {
      const longest = rows => Math.round(Math.max(0, ...rows.map(t => t.duration)))
      return { before: longest(tasks.filter(t => t.startTime < window.clickTime)),
        after: longest(tasks.filter(t => t.startTime >= window.clickTime)), click: Math.round(window.clickTime) }
    }
  })
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async text => { window.copied = text } } })
    window.pcs = []
    window.kdf = []
    window.RTCPeerConnection = class extends RTCPeerConnection {
      constructor(config) {
        super({ ...config, iceServers: [] })
        window.pcs.push(this)
        this.addEventListener('track', ({ track }) => {
          if (track.kind !== 'video') return
          window.firstTrack ??= performance.now() - window.clickTime
          const unmuted = () => { window.firstUnmute ??= performance.now() - window.clickTime }
          if (track.muted) track.addEventListener('unmute', unmuted, { once: true })
          else unmuted()
        })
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
  if (url) await page.goto(url)
  else {
    joined.delete(page)
    offline = false
    await page.reload()
  }
  if (process.env.RELAY_ONLY) {
    // Simulate an unavailable direct signaling route in both clients.
    await page.evaluate(async () => {
      const { CallDiscovery } = await import('./call-discovery.js')
      CallDiscovery.prototype.receive = () => {}
    })
  }
}

async function checkVisibleVideo(page) {
  assert.ok(await page.evaluate(() => [...document.querySelectorAll('.tile:not(.tile-self) video')].some(video => {
    const tile = video.closest('.tile')
    return video.srcObject && video.videoWidth && !video.hidden && tile.querySelector('.avatar')?.hidden &&
      tile.querySelector('.tile-detail')?.textContent !== 'Waiting for video…'
  })), 'Remote video did not replace the waiting avatar')
}

async function measure(guest) {
  // A cold native WebRTC stack and a first hardware encoder can take
  // over 15 s on Windows. Keep measuring from the actual Join click.
  await guest.waitForFunction(() => window.playback &&
    [...document.querySelectorAll('.tile:not(.tile-self) video')].some(el => el.videoWidth > 0), undefined, { timeout: 30000 })
  await checkVisibleVideo(guest)
  await guest.click('#dock-people')
  await guest.click('#people-connections summary')
  await guest.waitForFunction(() => document.querySelector('#startup-timing dl').dataset.timing?.includes('mediaPlaying'))
  const result = await guest.evaluate(() => {
    const timing = Object.fromEntries(JSON.parse(document.querySelector('#startup-timing dl').dataset.timing)[1])
    const lobby = window.kdf.at(0)
    const call = window.kdf.at(-1)
    const [lobbyKdf, callKdf] = [lobby, call].map(([start, end]) => Math.round(end - start))
    return { playback: Math.round(window.playback), ...timing, lobbyKdf, callKdf,
      firstTrack: Math.round(window.firstTrack), firstUnmute: Math.round(window.firstUnmute),
      connected: window.pcs.filter(pc => pc.connectionState === 'connected').length }
  })
  if (process.env.LOBBY_ONLY) assert.ok(offline, 'Lobby relay cutoff did not activate')
  if (process.env.RELAY_ONLY) assert.ok(relays.size > 7, 'The public fallback did not start')
  assert.equal(result.connected, 2)
  assert.ok(result.callVerified >= result.lobbyVerified && result.playback >= result.callVerified)
  return result
}

async function reloadGuest(guest) {
  await load(guest)
  await guest.waitForSelector('#join-button')
  if (preview) await guest.waitForTimeout(preview)
  assert.equal(await guest.evaluate(() => window.pcs.length), 0)
  joined.add(guest)
  await guest.click('#join-button')
}

async function checkRejoin(host, guest, mode) {
  // A fresh identity cannot enter a locked room. Check the lock reached
  // the other side before reloading, without reading any stored credentials.
  if (mode !== 'open') {
    if (mode !== 'organizer') await host.click('#dock-people')
    await host.check('#lock-entry')
    await guest.waitForFunction(() => document.querySelector('#lock-entry').checked)
  }
  await reloadGuest(guest)
  const result = await measure(guest)
  if (mode !== 'open') {
    assert.ok(await guest.isChecked('#lock-entry'))
    assert.equal(await host.locator('#waiting-people li').count(), 0)
  }
  await host.waitForFunction(() => window.pcs.filter(pc => pc.connectionState === 'connected').length === 2)
  return { rejoinPlayback: result.playback, rejoinLobbyVerified: result.lobbyVerified, rejoinCallVerified: result.callVerified }
}

async function checkRemoval(host, guest, joinLate) {
  const retained = [guest, await joinLate('Retained')]
  const removed = await joinLate('Removed')
  const all = [...retained, removed]
  await host.click('#dock-people')
  // Each of four participants needs three lobby and three call connections.
  await Promise.all([host, ...all].map(page => page.waitForFunction(() =>
    window.pcs.filter(pc => pc.connectionState === 'connected').length === 6)))
  await Promise.all(all.map(page => page.waitForFunction(() => {
    const video = [...document.querySelectorAll('.tile:not(.tile-self) video')].find(el =>
      el.videoWidth && el.srcObject && el.currentTime)
    if (!video) return false
    window.beforeRotation = video.srcObject
    return true
  })))
  await host.locator('#people-list li').filter({ hasText: 'Removed' }).locator('[data-action=remove]').click()
  await host.waitForSelector('#remove-dialog')
  assert.equal(await host.textContent('#remove-person'), 'Removed')
  assert.ok(await host.isVisible('#remove-dialog [autofocus]:focus'))
  const start = performance.now()
  await host.click('#confirm-remove')
  await removed.waitForFunction(() => document.querySelector('#entry-feedback').textContent.includes('removed'))
  await Promise.all(retained.map(page => page.waitForFunction(() =>
    [...document.querySelectorAll('.tile:not(.tile-self) video')].some(video =>
      video.srcObject && video.srcObject !== window.beforeRotation && video.videoWidth && video.currentTime > .2))))
  const rotationPlayback = Math.round(performance.now() - start)
  await Promise.all(retained.map(checkVisibleVideo))
  assert.equal(await host.inputValue('#live-admission'), 'organizer')
  await removed.waitForFunction(() => !window.pcs.some(pc => pc.connectionState === 'connected') &&
    ![...document.querySelectorAll('.tile:not(.tile-self) video')].some(video => video.srcObject))

  // Reopen the same invite. The removed guest should stay in the lobby,
  // including while the retained guests exchange messages in both directions.
  await reloadGuest(removed)
  await host.waitForSelector('#waiting-people [data-action=admit]')
  await removed.waitForFunction(() => document.querySelector('#waiting-heading').textContent === 'Waiting for approval')
  await Promise.all(retained.map(page => page.click('#dock-chat')))
  for (const [index, page] of retained.entries()) {
    const message = 'After rotation ' + index
    await page.fill('#chat-input', message)
    await page.press('#chat-input', 'Enter')
    await retained[1 - index].waitForFunction(text => document.querySelector('#chat-log').textContent.includes(text), message)
  }
  assert.equal(await removed.evaluate(() => window.pcs.some(pc => pc.getReceivers().length > 0) ||
    Boolean(window.playback) || document.querySelector('#chat-log').textContent.includes('After rotation')), false)
  await host.click('#leave-button')
  await host.click('#end-meeting')
  await Promise.all(retained.map(page => page.waitForSelector('#post-call')))
  await removed.waitForFunction(() => document.querySelector('#entry-feedback').textContent.includes('ended'))
  return { rotationPlayback }
}

async function run(mode, guestClient) {
  if (groupCall) {
    try {
      await groupCall.run({ browser, makePage: () => makePage(root), home, joined, load, local,
        disconnectRelays, setRelayOutage: value => { offline = value } })
      assert.deepEqual(errors, [])
      return { mode, passed: 1 }
    } finally {
      await Promise.all(browser.contexts().map(context => context.close()))
      relays.clear()
    }
  }
  offline = false
  const extra = []
  const [host, guest] = await Promise.all([makePage(root, browser, 'host'), makePage(resolve(process.env.GUEST_ROOT || root), guestClient)])
  try {
    if (cycle) await cycle.prepare(host, guest)
    if (checks) await checks.prepare(host, guest)
    await load(host, home)
    if (process.env.HOME_MS) await host.waitForTimeout(Number(process.env.HOME_MS))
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
    if (process.env.RECOVERY23 !== '1' && !cycle) await host.evaluate(() => {
      for (const [key, value] of [['height', '360'], ['frameRate', '15']]) {
        const select = document.querySelector('[data-quality="camera"] [data-quality-key="' + key + '"]')
        select.value = value
        select.dispatchEvent(new Event('change'))
      }
    })
    if (cycle) await host.click('#mic-button')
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
    const result = await measure(guest)
    if (process.env.ENTRY_TASKS) {
      const [a, b] = await Promise.all([host, guest].map(page => page.evaluate(() => window.entryTasks())))
      Object.assign(result, { homeStall: a.before, createStall: a.after, createAt: a.click,
        previewStall: b.before, joinStall: b.after, joinAt: b.click })
    }
    if (cycle) Object.assign(result, await cycle.measureMedia(host, guest))
    if (miss) assert.ok(await (miss.startsWith('host:') ? host : guest).evaluate(() => window.missed))
    const joinLate = async (name = 'Late arrival') => {
      const late = await makePage(root)
      extra.push(late)
      await load(late, link)
      await late.fill('#display-name', name)
      joined.add(late)
      await late.click('#join-button')
      return late
    }
    if (checks) await checks.inCall(host, guest, joinLate)
    if (recordingSoak) await (await import('./recording-call.mjs')).checkRecordingCall(host, guest, joinLate)
    if (rejoin) Object.assign(result, await checkRejoin(host, guest, mode))
    if (removal) Object.assign(result, await checkRemoval(host, guest, joinLate))
    assert.deepEqual(errors, [])
    const phases = {}
    if (Number.isFinite(result.lobbyConstructed)) {
      phases.lobbyConstructorMs = result.lobbyConstructed - result.lobbyNegotiation
      if (Number.isFinite(result.lobbyIce)) phases.lobbyToIceMs = result.lobbyIce - result.lobbyConstructed
    }
    return { mode, created, ...result, ...phases, relayHosts: relays.size }
  } finally {
    await Promise.all([host, guest, ...extra].map(page => page.context().close()))
    relays.clear()
  }
}

try {
  console.log(JSON.stringify({ browser: browser.version(), count, delay, preview, coldGuest, miss }))
  for (let n = 0; n < count; n++) {
    for (const mode of modes) {
      let result
      // An isolated context can still reuse the organizer's process-wide
      // encoder capabilities, hiding the first join cost on Windows.
      const guestClient = coldGuest ? await launch(process.env.GUEST_PATH || process.env.CHROME_PATH) : browser
      if (coldGuest && n === 0 && mode === modes[0]) console.log(JSON.stringify({ guestBrowser: guestClient.version() }))
      try { result = await run(mode, guestClient) }
      catch (err) {
        if (checks || recordingSoak || removal || rejoin || cycle || groupCall || err.name !== 'TimeoutError') throw err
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
  local?.close()
}
