// Optional checks for the join harness. Exercise the two client UIs with no external services.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
export { checkMeetings } from './check-meetings.mjs'

export async function prepare(host, guest) {
  await guest.setViewportSize({ width: 320, height: 700 })
  if (process.env.BLUR23 === '1') await host.addInitScript(() => {
    localStorage.setItem('ps-web-tools-meeting-camera-background', JSON.stringify({
      mode: 'blur', blurLevel: 'low', blurScale: 2, detail: 'xl-webgpu', outputHeight: 1080
    }))
  })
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

// Opt in only with a prerecorded HD source on the affected laptop.
async function checkRecovery(host, guest) {
  let previous, attempts = 0, healthy = 0
  const count = process.env.LONG23 === '1' ? 22 : 10
  for (let n = 0; n < count; n++) {
    await host.waitForTimeout(1500)
    const current = await host.evaluate(async () => {
      for (const pc of window.pcs) {
        const sender = pc.getSenders().find(s => s.track?.kind === 'video')
        if (!sender) continue
        const stats = await pc.getStats()
        const r = [...stats.values()].find(r => r.type === 'outbound-rtp' && r.kind === 'video')
        if (!r) continue
        const codec = stats.get(r.codecId)
        const pair = stats.get(stats.get(r.transportId)?.selectedCandidatePairId)
        const enc = sender.getParameters().encodings[0]
        return { actual: codec?.payloadType, requested: enc.codec?.sdpFmtpLine?.match(/profile-level-id=(\w+)/)?.[1], efficient: r.powerEfficientEncoder,
          fmtp: codec?.sdpFmtpLine, height: r.frameHeight, frames: r.framesEncoded, bytes: r.bytesSent,
          qp: r.qpSum, time: r.timestamp, target: r.targetBitrate, cap: enc.maxBitrate, reason: r.qualityLimitationReason,
          loss: stats.get(r.remoteId)?.fractionLost, available: pair?.availableOutgoingBitrate }
      }
    })
    if (!current) continue
    if (process.env.LONG23 === '1') Object.assign(current, await guest.evaluate(() => {
      const video = document.querySelector('.tile:not(.tile-self) video')
      const q = video.getVideoPlaybackQuality()
      return { shown:q.totalVideoFrames-q.droppedVideoFrames, at:performance.now(), received:video.videoHeight }
    }))
    const delta = k => current[k] - previous?.[k]
    const rate = 8 * delta('bytes') / delta('time')
    if (previous && current.actual !== previous.actual) attempts++
    if (rate > 1100 && current.efficient && current.height >= 720 && current.cap >= 3000000) healthy++
    const displayFps = current.at ? Math.round(10000 * delta('shown') / delta('at')) / 10 : undefined
    console.log(JSON.stringify({ ...current, displayFps, kbps: Math.round(rate),
      meanQp: Math.round(delta('qp')/delta('frames')), fps: Math.round(1000*delta('frames')/delta('time')) }))
    previous = current
  }
  if (process.env.BLUR23 === '1') {
    const settings = await host.evaluate(() => ({
      manualDetail: !!document.querySelector('#background-detail'),
      hd: document.querySelector('#background-hd').value === '1080', changes: window.outputChanges
    }))
    console.log(JSON.stringify(settings))
    assert.ok(settings.hd && !settings.manualDetail && settings.changes.length > 0)
  }
  assert.ok(previous?.efficient && previous.height >= 720 && previous.cap >= 3000000)
  assert.ok(attempts <= 1 && healthy >= 2, 'Expected sustained HD recovery without cycling profiles')
}

async function checkAdjustments(host, guest) {
  await guest.click('#dock-people')
  await guest.setViewportSize({ width: 1440, height: 900 })
  const remote = guest.locator('.tile:not(.tile-self, .tile-screen)')
  await remote.locator('.tile-fullscreen').click()
  await guest.waitForSelector('body.meeting-fullscreen-active')
  await guest.evaluate(() => {
    const video = document.querySelector('.tile:not(.tile-self) video')
    window.originalCamera = { video, stream: video.srcObject, track: video.srcObject.getVideoTracks()[0],
      native: document.fullscreenElement, exits: 0 }
    document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) originalCamera.exits++ })
  })
  const inspect = () => host.evaluate(() => {
    const sender = window.pcs.flatMap(pc => pc.getSenders()).find(s => s.track?.kind === 'video')
    const parameters = sender?.getParameters()
    return { scale: parameters?.encodings[0]?.scaleResolutionDownBy, cap: parameters?.encodings[0]?.maxBitrate }
  })
  await host.waitForFunction(() => window.pcs.flatMap(pc => pc.getSenders()).some(s =>
    s.track?.kind === 'video' && s.getParameters().encodings[0]?.maxBitrate === 4500000))
  if (process.env.SCALE24 === '1') {
    // Simulate a sender that kept a stale thumbnail scale after returning
    // to HD. Do not change the source, loss reporting or available bitrate.
    await host.evaluate(async () => {
      const sender = window.pcs.flatMap(pc => pc.getSenders()).find(s => s.track?.kind === 'video')
      const parameters = sender.getParameters()
      parameters.encodings[0].scaleResolutionDownBy = 4
      await sender.setParameters(parameters)
    })
    await guest.waitForFunction(() => originalCamera.video.videoHeight > 0 && originalCamera.video.videoHeight <= 270)
    const started = Date.now()
    const low = await guest.evaluate(() => originalCamera.video.videoHeight)
    await guest.waitForFunction(() => originalCamera.video.videoHeight >= 720, null, { timeout: 23000 })
    console.log({ low, recovered: await guest.evaluate(() => originalCamera.video.videoHeight),
      recoveryMs: Date.now() - started, ...await inspect() })
    assert.equal((await inspect()).scale, 1)
  }
  await host.click('#settings-button')
  assert.ok(await host.isVisible('#background-denoise'))
  const actions = [
    ['background-denoise', true], ['camera-contrast', false], ['camera-white-balance', false],
    ['background-mode', 'blur'], ['background-denoise', false], ['blur-level', 'medium'],
    ['background-mode', 'replace'], ['camera-white-balance', true], ['background-mode', 'off'],
    ['camera-contrast', true]
  ]
  for (const [id, value] of actions) {
    const start = Date.now()
    if (typeof value === 'boolean') await host.setChecked('#' + id, value)
    else await host.selectOption('#' + id, value)
    await host.waitForFunction(() => ['active', 'idle'].includes(document.querySelector('#background-status').dataset.state))
    await guest.evaluate(async () => {
      const { video, stream, track, native } = originalCamera
      for (let i = 0; i < 4; i++) await Promise.race([
        new Promise(resolve => video.requestVideoFrameCallback(() => resolve())),
        new Promise((_, reject) => setTimeout(() => reject(Error('Playback stalled')), 5000))
      ])
      if (!document.body.classList.contains('meeting-fullscreen-active') || document.fullscreenElement !== native ||
          originalCamera.exits || !video.isConnected || video.srcObject !== stream ||
          stream.getVideoTracks()[0] !== track || track.readyState !== 'live') throw Error('Lost fullscreen or track')
    })
    console.log(JSON.stringify({ id, value, ms: Date.now() - start, ...await inspect() }))
  }
  await host.keyboard.press('Escape')
  await remote.locator('.tile-fullscreen').evaluate(el => el.click())
  await guest.waitForSelector('body.meeting-fullscreen-active', { state: 'detached' })
  await guest.setViewportSize({ width: 320, height: 700 })
  await guest.click('#dock-people')
}

export async function inCall(host, guest, joinLate) {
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

  if (process.env.FILTERS24 === '1') await checkAdjustments(host, guest)
  else if (process.env.RECOVERY23 === '1') await checkRecovery(host, guest)
  await guest.waitForSelector('#connections-list .camera-health svg')
  const info = guest.locator('#connections-list .camera-health').first()
  assert.match(await info.innerText(), /Camera received/)
  assert.ok(await info.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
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
  const formatted = 'Message **two**\nhttps://example.invalid/ <img src=x>'
  await host.fill('#chat-input', formatted)
  await host.press('#chat-input', 'Enter')
  await guest.waitForSelector('#chat-log strong')
  assert.equal(await guest.locator('#chat-log a, #chat-log img').count(), 0)
  await guest.fill('#chat-search', 'message')
  assert.equal(await guest.innerText('#chat-matches'), '2 / 2')
  await guest.press('#chat-search', 'Enter')
  assert.match(await guest.innerText('.chat-match'), /reading settings/)
  await guest.click('#chat-next')
  assert.match(await guest.innerText('.chat-match'), /two/)
  assert.ok(await guest.locator('#chat-tools').evaluate(node => node.scrollWidth <= node.clientWidth))
  await guest.click('.chat-match .chat-copy')
  assert.equal(await guest.evaluate(() => window.copied), formatted)
  await guest.press('#chat-search', 'Escape')
  assert.equal(await guest.isVisible('#chat-save'), true)
  const [chat] = await Promise.all([guest.waitForEvent('download'), guest.click('#chat-save')])
  assert.equal(chat.suggestedFilename(), 'room-to-meet-chat.txt')
  const chatFile = await readFile(await chat.path(), 'utf8')
  assert.ok(chatFile.includes('Message **two**\n  https://example.invalid/ <img src=x>'))
  assert.ok(!chatFile.includes('#v='))
  await guest.locator('#chat-log').focus()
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
  if (process.argv.includes('--record-audio')) await (await import('./check-recording.mjs')).record(host, guest, joinLate)
  await host.click('#leave-button')
  await host.click('#end-meeting')
  await guest.waitForSelector('#call', { state: 'hidden' })
  assert.equal(await guest.textContent('#call-time'), '')
  await guest.waitForSelector('#entry-footer')
  if (process.argv.includes('--record-audio')) await (await import('./check-recording.mjs')).afterRecording(host)
  await guest.waitForSelector('#post-call')
  await host.waitForSelector('#post-call')
  assert.equal(await host.innerText('#rejoin'), 'Restart this meeting')
  assert.equal(await guest.innerText('#rejoin'), 'Use invite again')
  for (const page of [host, guest]) {
    assert.equal(await page.locator('#post-call .button-primary').count(), 1)
    assert.equal(await page.locator('#post-call .button-primary').getAttribute('id'), 'post-home')
  }
  await guest.click('#post-home')
  await guest.waitForSelector('#open-create')
  assert.equal(await guest.isVisible('#saved-button'), false)
}
