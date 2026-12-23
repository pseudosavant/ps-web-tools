// Optional checks for the join harness. Exercise the two client UIs with no external services.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
export { checkMeetings } from './check-meetings.mjs'

export async function prepare(host, guest) {
  await guest.setViewportSize({ width: 320, height: 700 })
  await host.addInitScript(() => {
    Object.defineProperties(navigator, {
      canShare: { value: () => true },
      share: { value: async payload => { window.shared = payload } },
      wakeLock: { value: {
        async request(type) {
          if (type !== 'screen') throw Error('Unexpected lock type')
          window.held++
          return Object.assign(new EventTarget(), { async release() { window.held-- } })
        }
      } }
    })
    window.held = 0
    // Supply a video-only test stream. Never invoke the OS screen picker.
    navigator.mediaDevices.getDisplayMedia = async () => {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true })
      window.screenTrack = stream.getVideoTracks()[0]
      return stream
    }
  })
}

export async function invitation(host, guestUrl) {
  assert.equal(await host.getAttribute('#camera-button', 'aria-pressed'), 'false')
  assert.equal(await host.getAttribute('#mic-button', 'aria-pressed'), 'false')
  assert.equal(await host.locator('#links-dialog #copy-private').count(), 0)
  assert.equal(await host.isVisible('#guest-copy-field'), false)
  await host.click('#share-guest')
  assert.deepEqual(await host.evaluate(() => window.shared), { url: guestUrl })
  assert.equal(await host.evaluate(async url => (await import('./invite.js')).readInvite(url).isOrganizer, guestUrl), false)
  await host.click('#guest-qr summary')
  await host.waitForSelector('#guest-qr-image:not([hidden])')
}

export async function preview(guest) {
  await guest.click('#preview-audio-check button')
  await guest.waitForSelector('#preview-audio-check button[aria-disabled=false]')
  assert.ok(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await guest.click('#preview-mic')
  await guest.waitForFunction(() => document.querySelector('#preview-audio-check [role=meter]').ariaValueNow > 0)
}

// Optional hardware lab check. Both endpoints use simulated devices. Record
// actual active RTP counters separately from the browser's capability hints.
async function checkEncoder(host, guest) {
  const read = () => host.evaluate(async () => {
    for (const pc of window.pcs) {
      const sender = pc.getSenders().find(s => s.track?.kind === 'video')
      if (!sender) continue
      const stats = await sender.getStats()
      const out = [...stats.values()].find(r => r.type === 'outbound-rtp' && r.kind === 'video')
      if (!out) continue
      const { encodings } = sender.getParameters()
      const codec = stats.get(out.codecId)
      return {
        reported: out.powerEfficientEncoder, implementation: out.encoderImplementation,
        requested: encodings[0].codec?.mimeType, negotiated: codec?.mimeType, fmtp: codec?.sdpFmtpLine,
        frames: out.framesEncoded, width: out.frameWidth, height: out.frameHeight
      }
    }
  })
  const time = () => guest.evaluate(() => document.querySelector('.tile:not(.tile-self) video').currentTime)
  await host.click('#settings-button')
  if (!await host.isVisible('#hardware-encoding')) await host.click('#outgoing-quality summary')
  for (const hardware of [true, false, true]) {
    const started = await time()
    await host.setChecked('#hardware-encoding', hardware)
    let observed
    for (let n = 0; n < 24; n++) {
      await host.waitForTimeout(250)
      observed = await read()
      if (observed?.reported === hardware && observed?.negotiated === observed?.requested && await time() > started + .5) break
    }
    console.log(JSON.stringify({ hardware, ...observed }))
    assert.equal(observed?.reported, hardware)
    assert.equal(observed?.negotiated, observed?.requested)
    assert.ok(await time() > started + .5)
  }
  await host.keyboard.press('Escape')
}

export async function inCall(host, guest) {
  for (const page of [host, guest]) assert.equal(await page.locator('#entry-footer').isVisible(), false)
  assert.equal(await host.evaluate(() => window.held), 1)
  // Opposite first tracks used to cause a loop of failed call negotiations.
  await host.waitForFunction(() => [...document.querySelectorAll('audio')].some(el => el.srcObject && el.currentTime > 0))
  for (const page of [host, guest]) assert.equal(await page.evaluate(() => window.pcs.length), 2)
  await guest.waitForSelector('#connections-list [data-grade]')
  assert.equal(await guest.locator('#panel-people #hand-button, #panel-people [data-action=playback]').count(), 0)
  await guest.click('#reactions-button')
  await guest.click('#reaction-hand')
  const hand = '.tile:not(.tile-self) .tile-hand'
  await host.waitForSelector(hand)
  await guest.keyboard.press('Shift+h')
  await host.waitForSelector(hand, { state: 'hidden' })

  // Right-click and the touch/keyboard entry point use the same room mute.
  await host.click('.tile:not(.tile-self)', { button: 'right' })
  assert.equal(await host.innerText('#participant-title'), 'Guest')
  await host.click('#participant-mute')
  await guest.waitForSelector('#mic-button[aria-pressed=false]')
  await guest.click('#mic-button')
  await host.waitForSelector('.tile:not(.tile-self) .tile-mic-status[hidden]', { state: 'attached' })
  assert.equal(await guest.innerText('#people-list [data-action=mute]'), 'Mute')

  if (process.env.ENCODER22 === '1') await checkEncoder(host, guest)
  await host.click('#settings-button')
  await host.click('#display-settings-tab')
  await host.check('#hide-self')
  await host.uncheck('#keep-awake')
  await host.keyboard.press('Escape')
  await host.waitForSelector('.tile-self', { state: 'detached' })
  assert.equal(await host.evaluate(() => window.held), 0)
  const videoTime = () => document.querySelector('.tile:not(.tile-self) video').currentTime
  await guest.waitForFunction(time => document.querySelector('.tile:not(.tile-self) video').currentTime > time + .2,
    await guest.evaluate(videoTime))
  for (const page of [host, guest]) {
    assert.ok(await page.evaluate(() => {
      if (!/Windows.*\bEdg\//.test(navigator.userAgent) ||
          !RTCRtpTransceiver.prototype.setHeaderExtensionsToNegotiate) return true
      const video = window.pcs.flatMap(pc => pc.getTransceivers()).filter(t => t.receiver.track.kind === 'video')
      return video.length > 0 && video.every(t => t.getNegotiatedHeaderExtensions().every(
        item => item.uri !== 'urn:3gpp:video-orientation' || item.direction === 'stopped'))
    }), 'Edge should negotiate video without the rotation extension')
  }

  for (const online of [false, true]) {
    await host.evaluate(online => {
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: online })
      window.dispatchEvent(new Event(online ? 'online' : 'offline'))
    }, online)
    await host.waitForSelector(online ? '[data-network=online]' : '[data-network=offline]')
  }

  await host.click('#screen-button')
  await host.click('#start-share')
  await guest.waitForSelector('.tile-screen video')
  assert.equal(await guest.isVisible('#sharing-bar'), false)
  const camera = guest.locator('.tile:not(.tile-self, .tile-screen)')
  await camera.locator('.tile-options').click()
  await guest.click('#participant-camera')
  await camera.locator('video').waitFor({ state: 'hidden' })
  await guest.waitForFunction(() => document.querySelector('.tile-screen video')?.videoWidth > 0)
  await camera.locator('.tile-options').press('Shift+F10')
  assert.equal(await guest.innerText('#participant-camera-label'), 'Turn on incoming video')
  await guest.click('#participant-camera')
  await guest.waitForFunction(() => document.querySelector('.tile:not(.tile-self, .tile-screen) video')?.videoWidth > 0)
  await host.click('#stop-sharing')
  await guest.waitForSelector('.tile-screen', { state: 'detached' })
  assert.equal(await host.evaluate(() => window.screenTrack.readyState), 'ended')

  await Promise.all([host.click('#dock-files'), guest.click('#dock-files')])
  const [picker] = await Promise.all([host.waitForEvent('filechooser'), host.click('#file-submit')])
  await picker.setFiles(['one', 'two'].map(name => ({
    name: name + '.txt', buffer: Buffer.from(name), mimeType: 'text/plain'
  })))
  await host.evaluate(() => {
    const dataTransfer = new DataTransfer()
    dataTransfer.items.add(new File(['three'], 'three.txt'))
    for (const event of ['dragenter', 'dragover', 'drop']) {
      document.querySelector('#file-drop').dispatchEvent(new DragEvent(event, { dataTransfer, bubbles: true, cancelable: true }))
    }
  })
  await guest.waitForSelector('#file-offers li:nth-child(3)')
  const [download] = await Promise.all([guest.waitForEvent('download'), guest.locator('#file-offers [data-action=accept]').first().click()])
  assert.equal(await readFile(await download.path(), 'utf8'), download.suggestedFilename().replace('.txt', ''))

  await Promise.all([host.click('#dock-chat'), guest.click('#dock-chat')])
  await guest.click('#settings-button')
  await host.fill('#chat-input', 'Message while reading settings')
  await host.press('#chat-input', 'Enter')
  await guest.waitForFunction(() => document.querySelector('#dock-unread').textContent === '1')
  await guest.keyboard.press('Escape')
  await guest.click('#chat-jump')
  await guest.waitForSelector('#dock-unread', { state: 'hidden' })
  assert.match(await guest.innerText('#chat-log'), /Message while reading settings/)
  assert.ok(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  assert.match(await guest.textContent('#call-time'), /\d\d:\d\d/)
  await host.click('#reactions-button')
  await host.click('[data-reaction="heart"]')
  await guest.waitForFunction(() => document.querySelector('#notices').textContent.includes('❤️'))
  await guest.click('#reactions-button')
  await guest.click('#reaction-hand')
  await guest.waitForSelector('#dock-hand')
  await host.click('#header-people')
  await host.click('#rename-button')
  await host.fill('#rename-input', 'Alex')
  await host.press('#rename-input', 'Enter')
  await guest.waitForFunction(() => document.querySelector('#tiles').textContent.includes('Alex'))
  await host.click('#view-speaker')
  await host.click('#view-gallery')
  await host.click('#leave-button')
  await host.click('#end-meeting')
  await guest.waitForSelector('#call', { state: 'hidden' })
  assert.equal(await guest.textContent('#call-time'), '')
  await guest.waitForSelector('#entry-footer')
  await guest.waitForSelector('#post-call')
  await guest.click('#post-home')
  await guest.waitForSelector('#open-create')
  assert.equal(await guest.isVisible('#saved-button'), false)
}
