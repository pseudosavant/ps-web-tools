// A real-time soak with disposable profiles, local relay simulation and fake media.
// Retain the same host and guest tabs. A third person repeatedly joins and leaves.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const duration = Number(process.env.SOAK_SECONDS || 120)
const period = Number(process.env.SOAK_PERIOD || 720)
assert.ok(duration >= 60 && duration <= 43200 && period >= 60 && period <= 1800)

const partial = Number(process.env.SOAK_PARTIAL_MS || 0)
assert.ok(partial >= 0 && partial <= 12000)

let isolated
export function block(a, b) {
  return isolated && performance.now() < isolated.until &&
    ((a === isolated.host && b === isolated.late) || (a === isolated.late && b === isolated.host))
}

function instrumentation() {
  const gum = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
  const tracks = new Set()
  window.activeInputs = () => {
    for (const track of tracks) if (track.readyState === 'ended') tracks.delete(track)
    return tracks.size
  }
  navigator.mediaDevices.getUserMedia = async options => {
    const stream = await gum(options)
    for (const track of stream.getTracks()) tracks.add(track)
    return stream
  }
  navigator.mediaDevices.getDisplayMedia = () => navigator.mediaDevices.getUserMedia({ video: true })
  window.worstLag = 0
  let last = performance.now()
  setInterval(() => {
    const now = performance.now()
    window.worstLag = Math.max(window.worstLag, now - last - 1000)
    last = now
  }, 1000)
}
async function counters() {
  // The harness retains peer connections for assertions. Exclude retired
  // ones from future samples so that the harness itself cannot leak them.
  window.pcs = window.pcs.filter(pc => pc.connectionState !== 'closed')
  let inbound = 0, concealed = 0, frames = 0, active = 0
  for (const pc of window.pcs) {
    if (pc.connectionState !== 'connected') continue
    active++
    for (const r of (await pc.getStats()).values()) {
      if (r.type !== 'inbound-rtp') continue
      inbound += r.totalSamplesReceived || 0
      concealed += r.concealedSamples || 0
      frames += r.framesDecoded || 0
    }
  }
  const stats = { active, pcs: window.pcs.length, inputs: window.activeInputs(),
    nodes: document.getElementsByTagName('*').length, tiles: document.querySelectorAll('.tile:not(.tile-screen)').length,
    heap: Math.round(performance.memory?.usedJSHeapSize / 1048576), lag: Math.round(window.worstLag),
    inbound, concealed, frames }
  window.worstLag = 0
  return stats
}
export async function run({ browser, makePage, home, joined, load, setRelayOutage }) {
  const host = await makePage()
  const guest = await makePage()
  const pair = [host, guest]
  const client = await browser.newBrowserCDPSession()
  const cpu = async () => (await client.send('SystemInfo.getProcessInfo')).processInfo
  const network = await guest.context().newCDPSession(guest)
  await network.send('Network.enable')
  const loss = packetLoss => network.send('Network.emulateNetworkConditionsByRule', {
    offline: false, matchedNetworkConditions: [{ urlPattern: '', latency: 1, downloadThroughput: -1,
      uploadThroughput: -1, packetLoss, packetQueueLength: 20 }]
  })
  await loss(0)
  const wait = ms => host.waitForTimeout(Math.max(0, ms))
  const start = Date.now()
  const elapsed = () => Math.round((Date.now() - start) / 1000)
  const log = (stage, data = {}) => console.log(JSON.stringify({ stage, second: elapsed(), ...data }))
  const failures = []
  async function step(name, work) {
    const t = Date.now()
    try {
      await work()
      log(name, { ms: Date.now() - t })
    } catch (error) {
      failures.push(name)
      log('failure', { name, error: error.name, line: error.stack?.match(/endurance\.mjs:(\d+)/)?.[1], ms: Date.now() - t })
      for (const page of pair) await page.keyboard.press('Escape').catch(() => {})
    }
  }
  async function init(page) {
    page.setDefaultTimeout(22000)
    await page.addInitScript(instrumentation)
    await page.setViewportSize({ width: 1220, height: 810 })
  }
  for (const p of pair) await init(p)
  await load(host, home)
  joined.add(host)
  await host.click('#open-create')
  await host.click('#first-copy')
  const link = await host.evaluate(() => window.copied)
  assert.ok(link.startsWith(home + '#'))
  async function join(page, name, partialMs = 0) {
    await load(page, link)
    await page.fill('#display-name', name)
    joined.add(page)
    if (partialMs) isolated = { host, late: page, until: performance.now() + partialMs }
    await page.click('#join-button')
    await page.waitForSelector('.tile:not(.tile-self)', { timeout: 60000 })
  }
  const mic = async page => {
    if (!await page.isVisible('#mic-button[aria-pressed=true]')) await page.click('#mic-button')
    await page.waitForSelector('#mic-button[aria-pressed=true]')
  }
  const camera = async on => {
    if (await host.isVisible('#camera-button[aria-pressed=true]') !== on) await host.click('#camera-button')
    await host.waitForSelector('#camera-button[aria-pressed=' + on + ']')
    if (on) await guest.waitForFunction(() => document.querySelector('.tile:not(.tile-self) video')?.videoWidth > 0)
  }
  const closePanel = async page => {
    if (await page.isVisible('#close-panel')) await page.click('#close-panel')
  }
  const openPanel = async (p, kind) => {
    await closePanel(p)
    await p.click('#dock-' + kind)
  }
  await join(guest, 'Guest')
  for (const p of pair) await mic(p)
  await host.evaluate(() => {
    for (const [key, value] of [['height', '360'], ['frameRate', '15']]) {
      const select = document.querySelector('[data-quality="camera"] [data-quality-key="' + key + '"]')
      select.value = value
      select.dispatchEvent(new Event('change'))
    }
  })
  await camera(true)
  let previous = await cpu()
  let since = Date.now()
  let lastSample = 0
  async function sample(reason) {
    const states = await Promise.all(pair.map(p => p.evaluate(counters)))
    const current = await cpu()
    const cores = current.reduce((s, r) => s + r.cpuTime - (previous.find(p => p.id === r.id)?.cpuTime ?? r.cpuTime), 0) * 1000 / (Date.now() - since)
    log('sample', { reason, cores: Math.round(cores * 100) / 100, states })
    if (reason === 'steady' && period >= 420 && !process.env.BASELINE &&
        states.some(row => row.tiles !== 2 || row.active !== 2 || row.pcs !== 2)) {
      failures.push('roster')
      log('failure', { name: 'roster' })
    }
    previous = current
    since = Date.now()
    lastSample = elapsed()
  }
  const begin = Date.now()
  const end = begin + duration * 1000
  let round = 0
  while (Date.now() < end) {
    const cycle = Date.now()
    const until = async part => {
      const target = Math.min(end, cycle + part * period * 1000)
      while (Date.now() < target) {
        await wait(Math.min(15000, target - Date.now()))
        if (elapsed() - lastSample >= 60) await sample('running')
      }
    }
    round++
    log('cycle', { round })
    await step('media', async () => {
      await camera(true)
      await mic(guest)
      await mic(host)
      const a = await guest.evaluate(counters)
      await wait(1800)
      const b = await guest.evaluate(counters)
      assert.ok(b.inbound > a.inbound && b.frames > a.frames, 'media stalled')
    })
    await step('chat', async () => {
      await openPanel(host, 'chat')
      await openPanel(guest, 'chat')
      const message = 'Iteration ' + round + ' finished'
      await host.fill('#chat-input', message)
      await host.press('#chat-input', 'Enter')
      await guest.getByText(message, { exact: false }).first().waitFor()
    })
    await step('file', async () => {
      await openPanel(host, 'files')
      await openPanel(guest, 'files')
      const buffer = Buffer.alloc(65536, round % 251)
      const [chooser] = await Promise.all([host.waitForEvent('filechooser'), host.click('#file-submit')])
      await chooser.setFiles({ name: 'test-' + round + '.bin', mimeType: 'application/octet-stream', buffer })
      const [dl] = await Promise.all([guest.waitForEvent('download'), guest.locator('#file-offers [data-action=accept]').last().click()])
      assert.ok((await readFile(await dl.path())).equals(buffer))
      await dl.delete()
      await host.locator('.file-detail', { hasText: 'Delivered' }).first().waitFor()
      for (const p of pair) await p.locator('#file-list [data-action=remove]').first().click()
    })
    for (const p of pair) await closePanel(p)
    await step('record', async () => {
      await host.click('#more-button')
      await host.click('#record-open')
      await host.click('#record-start')
      await guest.waitForSelector('#record-bar[data-phase=live]')
    })
    await until(.12)
    const late = await makePage()
    try {
      await step('arrival', async () => {
        await init(late)
        await late.setViewportSize({ width: 390, height: 844 })
        const partialMs = round % 2 === 0 ? partial : 0
        await join(late, 'Third', partialMs)
        const joinedAt = Date.now()
        await late.waitForSelector('#record-bar[data-phase=live]')
        log('notice', { partialMs, ms: Date.now() - joinedAt })
        await mic(late)
      })
      await step('layout', async () => {
        await openPanel(guest, 'people')
        await guest.click('#view-speaker')
        await guest.click('#view-gallery')
        await closePanel(guest)
        const tile = guest.locator('.tile:not(.tile-self)').filter({ has: guest.locator('video:not([hidden])') }).first()
        await tile.locator('.tile-pin').click()
        await tile.locator('.tile-pin').click()
      })
      await step('background', async () => {
        await host.click('#settings-button')
        await host.selectOption('#background-mode', round % 2 ? 'blur' : 'off')
        await host.keyboard.press('Escape')
        await guest.waitForFunction(() => document.querySelector('.tile:not(.tile-self) video')?.videoWidth > 0)
      })
      await until(.24)
      await step('screen', async () => {
        await host.click('#screen-button')
        await host.click('#start-share')
        await guest.waitForFunction(() => document.querySelector('.tile-screen video')?.videoWidth > 0)
        await until(.33)
        await host.click('#stop-sharing')
        await guest.waitForSelector('.tile-screen', { state: 'detached' })
      })
      await until(.4)
    } finally {
      isolated = undefined
      await late.context().close()
    }
    await step('export', async () => {
      await host.click('#record-bar')
      await host.click('#record-stop')
      await host.waitForSelector('#recordings-dialog')
      const tracks = await host.locator('#recordings-list select').first().locator('option').count()
      const [dl] = await Promise.all([host.waitForEvent('download'), host.locator('[data-record=zip]').first().click()])
      assert.equal(await dl.failure(), null)
      await dl.delete()
      await host.locator('[data-record=delete]').first().click()
      await host.click('[data-record=confirm]')
      await host.waitForSelector('#recordings-dialog', { state: 'hidden' })
      assert.equal(tracks, 4)
    })
    await until(.5)
    await step('loss', async () => {
      const n = round % 3 === 0 ? 6500 : 2400
      setRelayOutage(true)
      try { await loss(100); await wait(n) }
      finally { setRelayOutage(false); await loss(0) }
      await guest.evaluate(() => window.dispatchEvent(new Event('online')))
      await guest.waitForFunction(() => window.pcs.filter(pc => pc.connectionState === 'connected').length === 2)
      await guest.waitForFunction(() => {
        const video = document.querySelector('.tile:not(.tile-self) video')
        if (!video) return false
        const frames = video.getVideoPlaybackQuality().totalVideoFrames
        const played = frames > window.beforeFrame
        window.beforeFrame = frames
        if (played) delete window.beforeFrame
        return played
      }, null, { polling: 300 })
    })
    await until(.65)
    await step('mute', async () => {
      await host.click('#mic-button')
      await camera(false)
      await wait(1100)
      await mic(host)
      await camera(true)
    })
    await until(.78)
    if (round % 2 === 0) await step('reload', async () => {
      await guest.reload()
      await guest.click('#join-button')
      await guest.waitForSelector('.tile:not(.tile-self)', { timeout: 60000 })
      await mic(guest)
    })
    await until(.96)
    await sample(elapsed() * 1000 + start >= cycle + period * 900 ? 'steady' : 'partial')
    await until(1)
  }
  await host.click('#leave-button')
  await host.click('#end-meeting')
  for (const p of pair) await p.waitForSelector('#post-call')
  await wait(3000)
  await sample('ended')
  for (const p of pair) {
    const final = await p.evaluate(counters)
    assert.equal(final.inputs, 0)
    assert.equal(final.pcs, 0)
  }
  await network.detach()
  await client.detach()
  log('complete', { round, failures })
  assert.deepEqual(failures, [])
}
