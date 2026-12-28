// Real CallView, CSS layout, pointer handling and fullscreen. No capture devices or signaling.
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

async function check(width, height, touch) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, serviceWorkers: 'block' })
  const page = await context.newPage()
  const errors = []
  page.setDefaultTimeout(10000)
  page.on('pageerror', error => errors.push(error.message))
  await context.route('**/*', route => {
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
    document.querySelector('#entry').hidden = true
    document.querySelector('#call').hidden = false
    document.querySelector('#first-invite').hidden = true
    document.body.classList.add('is-in-call')
    const canvas = document.createElement('canvas')
    canvas.width = 1280
    canvas.height = 720
    const ctx = canvas.getContext('2d')
    function draw() {
      ctx.fillStyle = '#f3f7ff'
      ctx.fillRect(0, 0, 1280, 720)
      ctx.fillStyle = '#13417d'
      ctx.font = 'bold 52px sans-serif'
      ctx.fillText('Studio roadmap', 72, 120)
      for (let i = 0; i < 6; i++) {
        ctx.fillStyle = i % 2 ? '#036883' : '#1958a3'
        ctx.fillRect(72, 168 + i * 74, 160 + i * 175, 45)
      }
    }
    draw()
    const stream = canvas.captureStream(5)
    const timer = setInterval(draw, 250)
    const guest = { peerId: 'a', name: 'Guest', userId: 'presenter' }
    const session = { selfPeerId: 'local', participants: [guest, { peerId: 'local', name: 'Me' }] }
    const remote = { screen: { stream } }
    const data = { local: {}, background: {}, remote: new Map([['a', remote]]) }
    const render = () => view.renderTiles(session, data)
    const view = new CallView({ onPin: render })
    render()
    const video = document.querySelector('.tile-screen video')
    window.fixture = { guest, render, remote, data, canvas, stream, video, stop() {
      clearInterval(timer)
      stream.getTracks()[0].stop()
      view.reset()
    } }
  })
  const tile = page.locator('.tile-screen:not(.tile-self)')
  const more = tile.locator('.share-zoom-in')
  const reset = tile.locator('.share-zoom-reset')
  const less = tile.locator('.share-zoom-out')
  const matrix = () => tile.locator('video').evaluate(video => {
    const m = new DOMMatrixReadOnly(getComputedStyle(video).transform)
    return [m.a, m.e, m.f]
  })
  const fit = async () => assert.deepEqual(await matrix(), [1, 0, 0])
  const controlsFit = () => tile.evaluate(el => {
    const bounds = el.getBoundingClientRect()
    const controls = Array.from(el.querySelectorAll('.tile-controls button')).filter(b => b.offsetWidth)
    return controls.every(button => {
      const b = button.getBoundingClientRect()
      return b.left >= bounds.left && b.top >= bounds.top && b.right <= bounds.right && b.bottom <= bounds.bottom &&
        document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2)?.closest('button') === button
    })
  })
  const screenshot = async name => {
    if (process.env.ZOOM_SCREENS) await page.screenshot({ path: resolve(process.env.ZOOM_SCREENS, width + '-' + name + '.png') })
  }
  await page.waitForFunction(() => fixture.video.videoWidth && !fixture.video.paused && document.querySelector('#stage[data-stage-sized]'))
  await page.waitForFunction(() => {
    const strip = document.querySelector('#tiles')
    return strip.children.length === 2 && strip.scrollWidth <= strip.clientWidth + 1
  })
  await fit()
  assert.equal(await page.locator('.tile:not(.tile-screen) .share-zoom').count(), 0)
  assert.match(await more.getAttribute('aria-label'), /Zoom in.*Guest/)
  await screenshot('fit')
  await more.click()
  assert.equal(await reset.innerText(), '125%')
  assert.ok(await controlsFit())
  await screenshot('zoom')
  await more.press('=')
  assert.equal(await reset.innerText(), '150%')
  await more.press('Shift+ArrowRight')
  const [scale, x] = await matrix()
  assert.equal(scale, 1.5)
  assert.ok(x < 0)
  await more.press('ArrowLeft')
  assert.ok((await matrix())[1] > x)
  await less.click()
  await reset.click()
  await fit()
  assert.equal(await more.evaluate(el => document.activeElement === el), true)
  const b = await tile.boundingBox()
  const cx = b.x + b.width / 2, cy = b.y + b.height / 2
  if (touch) {
    const session = await context.newCDPSession(page)
    const send = (type, points) => session.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((x, i) => ({ id: i + 1, x, y: cy })) })
    await send('touchStart', [cx - 20, cx + 20])
    await send('touchMove', [cx - 60, cx + 60])
    await send('touchEnd', [])
    await page.waitForFunction(() => fixture.video.style.transform)
    assert.ok((await matrix())[0] >= 2.9)
    await send('touchStart', [cx])
    await send('touchMove', [cx + 35])
    await send('touchEnd', [])
    assert.ok((await matrix())[1] > 0)
  } else {
    await page.mouse.dblclick(cx - 50, cy)
    assert.ok((await matrix())[1] > 0)
    await page.mouse.down()
    await page.mouse.move(cx - 180, cy, { steps: 5 })
    await page.mouse.up()
    assert.ok((await matrix())[1] < 0)
    await page.mouse.wheel(0, -100)
    await page.waitForFunction(() => new DOMMatrixReadOnly(getComputedStyle(fixture.video).transform).a > 2)
  }
  const zoomed = (await matrix())[0]
  await tile.locator('.tile-fullscreen').click()
  await page.waitForSelector('body.meeting-fullscreen-active')
  assert.equal((await matrix())[0], zoomed)
  await screenshot('fullscreen')
  if (touch) await page.setViewportSize({ width: height, height: width })
  const notice = tile.locator('#notices[role="status"]')
  await notice.evaluate(region => {
    const message = document.createElement('div')
    message.className = 'notice'
    message.textContent = 'A participant has joined.'
    region.append(message)
  })
  assert.ok(await notice.evaluate(region => {
    const rect = region.getBoundingClientRect()
    return !region.closest('[inert]') && rect.width > 0 && rect.left >= 0 && rect.top >= 0 &&
      rect.right <= innerWidth && rect.bottom <= innerHeight
  }))
  for (let i = 0; i < 7; i++) await more.press('=')
  assert.equal(await more.getAttribute('aria-disabled'), 'true')
  assert.ok(await controlsFit())
  await more.press('0')
  await fit()
  await tile.locator('.tile-fullscreen').click()
  await page.waitForSelector('body.meeting-fullscreen-active', { state: 'detached' })
  assert.equal(await page.locator('body > #notices').count(), 1)
  await more.click()
  await page.evaluate(() => fixture.render())
  assert.equal((await matrix())[0], 1.25)
  assert.equal(await page.evaluate(() => fixture.video.srcObject === fixture.stream && !fixture.video.paused), true)
  await tile.locator('.tile-pin').click()
  await page.waitForFunction(() => document.querySelector('#tiles .tile-screen'))
  assert.equal((await matrix())[0], 1.25)
  await tile.locator('.tile-pin').click()
  await page.waitForFunction(() => document.querySelector('#focus-tile .tile-screen'))
  assert.ok(await controlsFit())
  await page.evaluate(() => { document.documentElement.dir = 'rtl' })
  assert.ok(await controlsFit())
  await page.evaluate(() => { document.documentElement.dir = 'ltr' })
  await page.evaluate(() => { fixture.guest.userId = 'other'; fixture.render() })
  await fit()
  await more.click()
  await page.evaluate(() => { fixture.remote.screen = null; fixture.render() })
  assert.equal(await tile.count(), 0)
  await page.evaluate(() => { fixture.data.local.screen = fixture.stream; fixture.render() })
  assert.equal(await page.locator('.tile-self.tile-screen .share-zoom').count(), 0)
  await page.evaluate(() => fixture.stop())
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ width, height, touch, tile: [b.width, b.height], zoomed, errors }))
  await context.close()
}

try {
  await check(1280, 800, false)
  await check(390, 844, true)
  await check(320, 568, true)
} finally {
  await browser.close()
}
