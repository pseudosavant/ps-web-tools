// Optional checks for the join harness. Exercise the two client UIs with no external services.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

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

export async function invitation(host) {
  await host.click('#share-guest')
  assert.ok(await host.evaluate(() => Object.keys(window.shared).length === 1 &&
    window.shared.url === document.querySelector('#guest-link').value))
}

export async function preview(guest) {
  await guest.click('#preview-audio-check button')
  await guest.waitForSelector('#preview-audio-check button[aria-disabled=false]')
  assert.ok(await guest.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  await guest.click('#preview-mic')
  await guest.waitForFunction(() => document.querySelector('#preview-audio-check [role=meter]').ariaValueNow > 0)
}

export async function inCall(host, guest) {
  assert.equal(await host.evaluate(() => window.held), 1)
  // Opposite first tracks used to cause a loop of failed call negotiations.
  await host.waitForFunction(() => [...document.querySelectorAll('audio')].some(el => el.srcObject && el.currentTime > 0))
  for (const page of [host, guest]) assert.equal(await page.evaluate(() => window.pcs.length), 2)
  await guest.waitForSelector('#connections-list [data-grade]')
  await guest.click('#hand-button')
  const hand = '.tile:not(.tile-self) .tile-hand'
  await host.waitForSelector(hand)
  await guest.keyboard.press('Shift+h')
  await host.waitForSelector(hand, { state: 'hidden' })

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
  await host.click('#leave-button')
  await host.click('#end-meeting')
  await guest.waitForSelector('#call', { state: 'hidden' })
  assert.equal(await guest.textContent('#call-time'), '')
}
