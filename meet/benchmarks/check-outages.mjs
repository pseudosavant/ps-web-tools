// Synthetic devices, two isolated profiles, local relays, real WebRTC.
// Measure delivered frames. An offline event alone need not stop a LAN call.
import assert from 'node:assert/strict'

const durations = (process.env.OUTAGES || '2,5,15,30,60').split(',').map(Number)
assert.ok(durations.every(value => Number.isFinite(value) && value > 0 && value <= 120))
const baseline = process.env.BASELINE === '1'
const selector = '.tile:not(.tile-self) video'
async function playing(page) {
  await page.waitForFunction(({ selector }) => {
    const video = document.querySelector(selector)
    return window.pcs.filter(pc => pc.connectionState === 'connected').length === 2 &&
      video?.srcObject?.active && video.videoWidth && !video.paused && document.querySelector('.media-audio')?.srcObject?.active
  }, { selector }, { timeout: 65000 })
  await page.locator(selector).first().evaluate(video => new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(Error('No new video frame')), 10000)
    video.requestVideoFrameCallback(() => { clearTimeout(timeout); resolve() })
  }))
}
export async function run({ makePage, joined, load, home, setRelayOutage }) {
  const host = await makePage()
  const guest = await makePage()
  const network = await guest.context().newCDPSession(guest)
  await network.send('Network.enable')
  const change = loss => network.send('Network.emulateNetworkConditionsByRule', {
    offline: false, matchedNetworkConditions: [{ urlPattern: '', latency: 1, downloadThroughput: -1,
      uploadThroughput: -1, packetLoss: loss, packetQueueLength: 20 }],
  })
  await change(0)
  await load(host, home)
  joined.add(host)
  await host.click('#open-create')
  await host.waitForSelector('#first-invite')
  await host.click('#invite-button')
  await host.click('#copy-guest')
  const url = await host.evaluate(() => window.copied)
  await host.keyboard.press('Escape')
  await host.click('#mic-button')
  await host.click('#camera-button')
  await load(guest, url)
  await guest.fill('#display-name', 'Viewer')
  joined.add(guest)
  await guest.click('#join-button')
  await playing(guest)
  await guest.locator('.tile:not(.tile-self) .tile-pin').click()
  await guest.locator('#focus-tile .tile-fullscreen').click()
  await guest.waitForSelector('body.meeting-fullscreen-active')
  await guest.evaluate(() => {
    window.originalTile = document.querySelector('#focus-tile article')
    window.counters = () => ({
      pin: document.querySelector('#focus-tile .tile-pin')?.getAttribute('aria-pressed') === 'true',
      expanded: document.body.classList.contains('meeting-fullscreen-active'),
      sameTile: document.querySelector('#focus-tile article') === window.originalTile,
      roster: document.querySelectorAll('.tile:not(.tile-screen)').length,
      audio: document.querySelectorAll('.media-audio').length,
      connected: window.pcs.filter(pc => pc.connectionState === 'connected').length,
      created: window.pcs.length,
      frames: document.querySelector('.tile:not(.tile-self) video')?.getVideoPlaybackQuality().totalVideoFrames ?? 0,
    })
  })
  // A spurious online event must not disturb a healthy local connection.
  const initial = await guest.evaluate(() => window.counters())
  await guest.evaluate(() => { window.dispatchEvent(new Event('offline')); window.dispatchEvent(new Event('online')) })
  await playing(guest)
  assert.equal(await guest.evaluate(() => window.counters().created), initial.created)
  let failed = false
  for (const seconds of durations) {
    await change(100)
    setRelayOutage(true)
    await guest.waitForTimeout(Math.min(600, seconds * 250))
    const during = await guest.evaluate(() => window.counters())
    await guest.waitForTimeout(seconds * 1000 - Math.min(600, seconds * 250))
    const end = await guest.evaluate(() => window.counters())
    const start = Date.now()
    setRelayOutage(false)
    await change(0)
    const recovery = process.env.RECOVERY_EVENT || 'online'
    if (recovery === 'resume') await guest.evaluate(() => document.dispatchEvent(new Event('resume')))
    else if (recovery !== 'silent') await guest.evaluate(() => window.dispatchEvent(new Event('online')))
    try { await playing(guest) }
    catch (e) {
      console.error('Timeout after restoring network', { seconds, during, end, final: await guest.evaluate(() => window.counters()) })
      throw e
    }
    const result = await guest.evaluate(() => window.counters())
    const dropped = end.frames <= during.frames
    console.log(JSON.stringify({ seconds, recovery, resumedMs: Date.now() - start, dropped, ...result }))
    if (!dropped || !result.pin || !result.expanded || !result.sameTile || result.roster !== 2 || result.audio !== 1) failed = true
  }
  await network.detach()
  await host.click('#leave-button')
  await host.click('#end-meeting')
  await guest.waitForSelector('#post-call')
  assert.ok(baseline || !failed, 'Check packet loss and retained view for each interruption')
}
