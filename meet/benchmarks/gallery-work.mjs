// Measure the view in isolation. No WebRTC, discovery, devices or model downloads.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const root = resolve(process.env.MEETING_ROOT || fileURLToPath(new URL('../', import.meta.url)))
const home = 'http://127.0.0.1:4173/meet/'
const html = (await readFile(resolve(root, 'index.html'), 'utf8'))
  .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
  .replace(/<link\b[^>]*>/gi, tag => tag.includes('rel="stylesheet"') ? tag : '')
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined })
const verify = process.argv.includes('--verify')

async function check(size) {
  const context = await browser.newContext({ viewport: { width: 1400, height: 1000 }, serviceWorkers: 'block' })
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await context.route('**/*', route => {
    const url = route.request().url()
    if (!url.startsWith(home)) return route.abort()
    const key = url.slice(home.length)
    if (!key) return route.fulfill({ contentType: 'text/html', body: html })
    const path = resolve(root, key.split(/[?#]/)[0])
    if (!path.startsWith(root + sep)) return route.abort()
    return route.fulfill({ path })
  })
  await page.goto(home)
  const result = await page.evaluate(async count => {
    const byId = id => document.getElementById(id)
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
    const { CallView } = await import('./call-view.js')
    const { createFraming } = await import('./framing.js')
    byId('entry').hidden = true
    byId('call').hidden = false
    document.body.classList.add('is-in-call')
    const canvas = document.createElement('canvas')
    canvas.width = 640
    canvas.height = 360
    const stream = canvas.captureStream(0)
    const participants = Array.from({ length: count }, (_, i) => ({ peerId: String(i), name: 'Person ' + i }))
    const session = { selfPeerId: '0', participants, waiting: [] }
    const quality = { width: 640, height: 360, fps: 29.9, kbps: 840 }
    const remote = new Map(participants.slice(1).map(p => [p.peerId, { camera: { stream, quality: { ...quality } }, microphoneOn: true }]))
    const media = { remote, local: { camera: stream }, localVideoQuality: { camera: quality }, background: {} }
    let redraws = 0
    const redraw = () => { redraws++; view.renderTiles(session, media) }
    const view = new CallView({ onPin: redraw })
    view.showVideoMetrics(true)
    view.renderPeople(session)
    const videos = [...byId('tiles').querySelectorAll('video')]
    const playing = Promise.all(videos.map(video => video.play()))
    canvas.getContext('2d').fillRect(0, 0, 640, 360)
    stream.getVideoTracks()[0].requestFrame()
    await playing
    for (let i = 0; i < 4; i++) await frame()
    const result = { count }
    const observer = new MutationObserver(() => {})
    observer.observe(byId('stage'), { attributes: true, childList: true, subtree: true })
    const pin = byId('tiles').querySelector('.tile-pin')
    pin.focus()
    pin.click()
    result.pinMoves = observer.takeRecords().filter(record =>
      [...record.removedNodes].some(node => node.classList?.contains('tile'))).length
    if (document.activeElement !== pin || !byId('focus-tile').contains(pin)) throw Error('Pin lost focus')
    pin.click()
    if (videos.some((video, i) => byId('tiles').children[i].firstElementChild !== video ||
        video.srcObject !== stream || video.paused)) throw Error('Unexpected playback or tile order')
    for (let i = 0; i < 3; i++) await frame()
    redraws = 0
    for (const video of videos) video.dispatchEvent(new Event('resize'))
    result.resizeRedraws = redraws

    // Synchronous work only. Excludes layout, painting, capture and network.
    const run = fn => {
      for (let i = 0; i < 10; i++) fn(i)
      const times = []
      for (let batch = 0; batch < 5; batch++) {
        const start = performance.now()
        for (let i = 0; i < 100; i++) fn(i)
        times.push(performance.now() - start)
      }
      return +times.sort((a, b) => a - b)[2].toFixed(2)
    }
    observer.disconnect()
    result.metricsMs = run(() => view.renderMetrics(media))
    const first = remote.get('1').camera.quality
    result.oneRateMs = run(i => {
      first.kbps = 850 + i
      view.renderMetrics(media)
    })
    if (!videos[1].parentElement.querySelector('.tile-detail').textContent.includes('949 kbps')) throw Error('Stale bitrate')
    result.tileMs = run(redraw)
    session.canApprove = session.isOrganizer = true
    session.waiting = [{ name: 'Guest', peerId: 'waiting' }]
    view.renderPeople(session)
    result.peopleStableMs = run(() => view.renderPeople(session))
    result.peopleMuteMs = run(i => {
      participants[1].muted = Boolean(i % 2)
      view.renderPeople(session)
    })
    view.setPanel('people')
    const panel = byId('panel-people')
    const admit = panel.querySelector('[data-action=admit]')
    admit.focus()
    observer.observe(panel, { childList: true, subtree: true })
    participants[1].muted = false
    view.renderPeople(session)
    result.peopleWrites = observer.takeRecords().length
    observer.disconnect()
    result.keptAdmit = document.activeElement === admit
    if (!panel.querySelector('[data-id="1"][data-action=mute]')) throw Error('Stale mute action')
    session.waiting = []
    view.renderPeople(session)
    if (!byId('waiting-list').hidden || panel.querySelector('[data-action=admit]')) throw Error('Stale waiting list')
    participants.reverse()
    participants[0].name = 'New name'
    view.renderPeople(session)
    if (byId('people-list').firstChild.querySelector('strong').textContent !== 'New name') throw Error('Stale order')
    participants.reverse()
    session.isOrganizer = false
    view.renderPeople(session)
    if (panel.querySelector('[data-action=remove]')) throw Error('Stale organizer controls')
    view.setPanel(null)
    // Count localized number formatting separately from the timing runs.
    const number = Intl.NumberFormat.prototype
    const format = Object.getOwnPropertyDescriptor(number, 'format')
    let formats = 0
    Object.defineProperty(number, 'format', { ...format, get() { formats++; return format.get.call(this) } })
    view.renderMetrics(media)
    result.unchangedFormats = formats
    formats = 0
    first.kbps++
    view.renderMetrics(media)
    result.oneRateFormats = formats
    Object.defineProperty(number, 'format', format)
    observer.observe(byId('stage'), { attributes: true, childList: true, subtree: true })
    Object.defineProperty(document, 'hidden', { configurable: true, value: true })
    document.dispatchEvent(new Event('visibilitychange'))
    first.kbps++
    view.renderMetrics(media)
    view.renderSpeaking(new Set(['1']))
    result.hiddenWrites = observer.takeRecords().length
    observer.disconnect()
    delete document.hidden
    document.dispatchEvent(new Event('visibilitychange'))
    redraw()
    const rows = participants.slice(1).map(({ peerId }, i) => ({
      id: peerId, peerId, direction: 'send', name: 'slides.pdf', size: 100,
      status: i ? 'completed' : 'transferring', bytes: i ? 100 : 0,
    }))
    const progress = bytes => {
      rows[0].bytes = bytes
      view.renderFiles(rows.map(row => ({ ...row })))
    }
    result.progressMs = run(progress)
    observer.observe(byId('panel-files'), { attributes: true, childList: true, subtree: true })
    progress(25)
    result.progressWrites = observer.takeRecords().length
    if (!byId('file-list').querySelector('.file-detail').textContent.includes('25%')) throw Error('Stale progress')
    observer.disconnect()

    // Count geometry reads on speaking changes without running inference.
    window.Worker = class { postMessage() {} terminate() {} }
    let reads = 0, widths = 0
    const style = window.getComputedStyle
    const clientWidth = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth').get
    for (const video of videos) Object.defineProperty(video, 'clientWidth', {
      get() { widths++; return clientWidth.call(this) }
    })
    window.getComputedStyle = (...args) => {
      if (args[0] instanceof HTMLVideoElement) reads++
      return style(...args)
    }
    const viewer = createFraming()
    const tiles = new Map(videos.slice(1).map((video, i) => [i, {
      kind: 'camera', self: false, connected: true, video, element: video.parentElement, pendingStream: stream,
    }]))
    viewer.update(tiles)
    for (let i = 0; i < 4; i++) await frame()
    if (!widths) throw Error('The viewer never measured any tiles')
    reads = widths = 0
    for (let i = 0; i < 12; i++) {
      tiles.get(0).speakingActive = Boolean(i % 2)
      viewer.refresh()
      await frame()
    }
    result.speakerStyleReads = reads
    result.speakerWidthReads = widths
    viewer.close()
    view.reset()
    stream.getTracks().forEach(track => track.stop())
    return result
  }, size)
  console.log(JSON.stringify(result))
  assert.deepEqual(errors, [])
  if (verify) {
    assert.equal(result.pinMoves, 1)
    assert.equal(result.resizeRedraws, 0)
    assert.equal(result.unchangedFormats, 0)
    assert.equal(result.oneRateFormats, 4)
    assert.equal(result.hiddenWrites, 0)
    assert.ok(result.keptAdmit)
    assert.ok(result.peopleWrites <= 2)
    assert.equal(result.speakerStyleReads, 0)
    assert.equal(result.speakerWidthReads, 0)
    assert.ok(result.progressWrites <= 2)
  }
  await context.close()
}

try {
  console.log(browser.version())
  for (const size of [2, 4, 6, 8]) await check(size)
} finally {
  await browser.close()
}
