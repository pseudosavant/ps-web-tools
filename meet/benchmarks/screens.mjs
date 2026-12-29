// Synthetic calls only. Keep all captures outside the deployment tree.
import { mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { prepare } from './check-call.mjs'

const output = process.env.SCREEN_DIR || join(tmpdir(), 'room-to-meet-screens')
const desktop = { width: 1440, height: 900 }
const phone = { width: 390, height: 844 }

export async function run({ makePage, joined, load, home }) {
  const host = await makePage()
  const guest = await makePage()
  await prepare(host, guest)
  await mkdir(output, { recursive: true })
  const report = []
  for (const p of [host, guest]) {
    await p.emulateMedia({ reducedMotion: 'reduce', colorScheme: 'light' })
    await p.setViewportSize(desktop)
    p.setDefaultTimeout(7000)
  }
  async function shoot(name, page = host) {
    console.log(name)
    if (name === 'Camera' || name === 'Camera-picker') {
      // The first local GPU probe may take several seconds on a cold machine.
      await page.waitForFunction(() =>
        !document.querySelector('#background-support').textContent.includes('Checking background effects'))
    }
    for (const [device, size] of Object.entries({ desktop, phone })) {
      await page.setViewportSize(size)
      if (name === 'Calendar-services') await page.locator('#ready-dialog').evaluate(el => { el.scrollTop = el.scrollHeight })
      if (name === 'Meeting-archive') await page.locator('#transcript-dialog').evaluate(el => { el.scrollTop = el.scrollHeight })
      if (name === 'Transcript') await page.locator('#transcript-output')
        .evaluate(el => { el.closest('dialog').scrollTop += el.getBoundingClientRect().top - el.closest('dialog').getBoundingClientRect().top - 16 })
      await page.mouse.move(1, 1)
      await page.waitForTimeout(140)
      const metrics = await page.evaluate(() => {
        const area = document.querySelector('dialog:modal') || document.documentElement
        const overflow = Math.max(area.scrollWidth - area.clientWidth, document.documentElement.scrollWidth - innerWidth)
        const clipped = [...area.querySelectorAll('button, .button')].filter(el =>
          el.offsetWidth > 1 && el.scrollWidth > el.clientWidth + 2).map(el => el.id || el.className)
        return { overflow, clipped, scroll: area.scrollHeight - area.clientHeight }
      })
      const file = name + '-' + device + '.jpg'
      await page.screenshot({ path: join(output, file), type: 'jpeg', quality: 91, animations: 'disabled' })
      report.push({ name, device, file, ...metrics })
    }
    await page.setViewportSize(desktop)
    await writeFile(join(output, 'screens.json'), JSON.stringify(report, null, 2))
  }
  const click = selector => host.click(selector)
  const back = () => host.keyboard.press('Escape')
  const open = async (selector, name) => { await click(selector); await shoot(name) }
  await load(host, home)
  await host.waitForSelector('#open-create')
  const audit = await host.evaluate(() => {
    const scripts = performance.getEntriesByType('resource').filter(r => r.name.endsWith('.js'))
    return { scripts: scripts.length, qrScripts: scripts.filter(r => /\/(?:invite-qr|qrcode-generator)/.test(r.name)).length }
  })
  console.log({ startup: audit })
  await shoot('Home')
  await open('#entry-recordings', 'Home-recordings')
  await back()
  await host.emulateMedia({ colorScheme: 'dark' })
  await shoot('Home-dark')
  await host.emulateMedia({ colorScheme: 'light' })
  await open('#open-join', 'Join')
  await host.fill('#invite-input', 'incomplete')
  await host.press('#invite-input', 'Enter')
  await host.waitForSelector('#invite-input[aria-invalid=true]')
  await shoot('Invalid-link')
  await click('#back-from-invite')
  await open('#edit-options', 'Meeting-options')
  await host.fill('#creator-name', 'Alex')
  await host.fill('#meeting-name', 'Studio check-in')
  await host.selectOption('#default-admission', 'organizer')
  await shoot('Approval')
  await click('#create-submit')
  await open('#open-later', 'Create-link')
  await host.fill('#meeting-name', 'Design review')
  await click('#create-submit')
  await host.waitForSelector('#ready-saved')
  await shoot('Invite-ready')
  await open('#private-details summary', 'Organizer-link')
  await click('#private-details summary')
  await click('#guest-qr summary')
  await host.waitForSelector('#guest-qr-image')
  await shoot('Invite-QR')
  await click('#guest-qr summary')
  await click('#meeting-calendar summary')
  await host.fill('#meeting-calendar .calendar-date', '2032-06-14')
  await host.fill('#meeting-calendar .calendar-time', '10:15')
  await shoot('Calendar')
  await shoot('Calendar-services')
  await open('#revise-invite', 'Edit-meeting')
  await back()
  await open('#saved-button', 'Saved-meetings')
  await host.locator('#saved-content').getByRole('button', { name: 'Forget', exact: true }).first().click()
  await shoot('Forget')
  await back()
  await open('#entry-settings', 'Camera')
  if (await host.isEnabled('#background-mode option[value=blur]')) {
    for (const value of ['blur', 'replace', 'off']) {
      await host.selectOption('#background-mode', value)
      if (value !== 'off') await shoot(value === 'blur' ? 'Blur' : 'Background-images')
    }
  }
  await click('#outgoing-quality summary')
  await host.locator('#outgoing-quality').scrollIntoViewIfNeeded()
  await shoot('Video-quality')
  await open('#audio-settings-tab', 'Audio')
  await open('#display-settings-tab', 'Display')
  await open('#additional-settings-tab', 'More-settings')
  for (const [id, name] of [['settings-ai', 'AI-services'], ['settings-recordings', 'Recordings-empty'],
    ['keyboard-shortcuts-button', 'Shortcuts'], ['settings-help', 'Privacy']]) {
    if (!await host.isVisible('#settings-dialog')) {
      await click('#entry-settings')
      await click('#additional-settings-tab')
    }
    await open('#' + id, name)
    if (id === 'settings-help') {
      await click('#help-dialog details:has(#clear-data) summary')
      await open('#clear-data', 'Clear-data')
      await back()
    }
    if (await host.isVisible('dialog[open]:not(#settings-dialog)')) await back()
  }
  if (await host.isVisible('#settings-dialog')) await back()
  await click('#edit-options')
  await host.selectOption('#default-admission', 'organizer')
  await click('#create-submit')
  joined.add(host)
  await click('#open-create')
  await host.waitForSelector('#first-invite')
  await shoot('First-invite')
  await open('#invite-button', 'Invite')
  await click('#copy-guest')
  const url = await host.evaluate(() => window.copied)
  await host.evaluate(() => {
    const write = navigator.clipboard.writeText
    navigator.clipboard.writeText = async () => {
      navigator.clipboard.writeText = write
      throw new Error('Clipboard disabled')
    }
  })
  await click('#copy-guest')
  await host.waitForSelector('#guest-link')
  await shoot('Copy-manually')
  await back()
  await load(guest, url)
  await guest.fill('#display-name', 'Jordan')
  await shoot('Preview', guest)
  const denied = await makePage()
  await denied.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Camera unavailable', 'NotAllowedError') }
  })
  await load(denied, url)
  await denied.click('#preview-camera')
  await denied.waitForSelector('#preview-camera-status:not(:empty)')
  await shoot('Camera-permission', denied)
  await denied.context().close()
  for (const source of ['camera', 'audio']) {
    await guest.click('#preview [data-input-options=' + source + ']')
    await shoot(source === 'camera' ? 'Camera-picker' : 'Microphone-picker', guest)
    await guest.keyboard.press('Escape')
  }
  await guest.click('#preview-mic')
  await guest.click('#preview-camera')
  await guest.waitForSelector('#preview-video')
  await shoot('Video-preview', guest)
  if (await guest.locator('#preview-home').count()) {
    await guest.evaluate(() => {
      window.previewTracks = document.querySelector('#preview-video').srcObject.getTracks()
    })
    await guest.click('#preview-home')
    await guest.waitForSelector('#open-join')
    assert.equal(await guest.evaluate(() => !location.hash &&
      window.previewTracks.length > 0 && window.previewTracks.every(track => track.readyState === 'ended')), true)
    await guest.click('#open-join')
    await guest.fill('#invite-input', url)
    await guest.press('#invite-input', 'Enter')
    await guest.fill('#display-name', 'Jordan')
    await guest.click('#preview-mic')
    await guest.click('#preview-camera')
    await guest.waitForSelector('#preview-video')
  }
  joined.add(guest)
  await guest.click('#join-button')
  await click('#dock-people')
  await host.waitForSelector('#waiting-people [data-action=admit]')
  await shoot('Waiting-room', guest)
  await shoot('Admit')
  await click('#waiting-people [data-action=admit]')
  await host.waitForSelector('.tile:not(.tile-self)')
  await shoot('People')
  if (await host.locator('#remove-dialog').count()) {
    await open('#people-list [data-action=remove]', 'Confirm-removal')
    await click('#remove-dialog [autofocus]')
    assert.equal(await host.locator('#people-list li').count(), 2)
  }
  await open('#rename-button', 'Rename')
  await back()
  await click('#people-connections summary')
  await host.locator('#people-connections').evaluate(el => el.scrollIntoView({ block: 'start' }))
  await shoot('Connections')
  await click('#close-panel')
  await host.waitForFunction(() => document.querySelector('.tile:not(.tile-self) video')?.videoWidth > 0)
  await shoot('Gallery')
  await open('.tile:not(.tile-self) [data-pin]', 'Pinned')
  await click('.tile:not(.tile-self) [data-pin]')
  await open('.tile:not(.tile-self) .tile-fullscreen', 'Video-fullscreen')
  await click('.tile:not(.tile-self) .tile-fullscreen')
  await open('#fullscreen-call', 'Meeting-fullscreen')
  await click('#fullscreen-call')
  await host.click('.tile:not(.tile-self)', { button: 'right' })
  await shoot('Participant')
  await back()
  await open('#reactions-button', 'Reactions')
  await click('#reaction-hand')
  await open('#screen-button', 'Share-screen')
  await host.check('#share-audio')
  await shoot('Share-with-audio')
  await back()
  await click('#screen-button')
  assert.equal(await host.isChecked('#share-audio'), false)
  await click('#start-share')
  await host.waitForSelector('#stop-sharing')
  await shoot('Sharing')
  await guest.waitForFunction(() => document.querySelector('.tile-screen video')?.videoWidth > 0)
  await shoot('Shared-screen', guest)
  await guest.click('.share-zoom-in')
  await guest.waitForSelector('.tile-screen.share-zoomed')
  await shoot('Zoomed-screen', guest)
  await guest.click('.share-zoom-reset')
  await click('#stop-sharing')
  await open('#dock-chat', 'Chat-empty')
  await guest.click('#dock-chat')
  await guest.fill('#chat-input', 'I have the **updated agenda** for today.')
  await guest.press('#chat-input', 'Enter')
  await host.fill('#chat-input', 'Great, let’s start with the timeline.')
  await host.press('#chat-input', 'Enter')
  await shoot('Chat')
  await host.fill('#chat-search', 'agenda')
  await host.waitForSelector('.chat-match')
  await shoot('Chat-search')
  await host.fill('#chat-search', '')
  await open('.chat-format-help summary', 'Formatting')
  await open('#dock-files', 'Files')
  await guest.click('#dock-files')
  const [picker] = await Promise.all([host.waitForEvent('filechooser'), click('#file-submit')])
  await picker.setFiles({ name: 'Design review.txt', mimeType: 'text/plain', buffer: Buffer.from('Agenda') })
  await guest.waitForSelector('[data-action=accept]')
  await shoot('File-offer', guest)
  await shoot('Offered-file')
  await click('#close-panel')
  await open('#more-button', 'More')
  await back()
  await open('#record-open', 'Recording-setup')
  await click('#record-start')
  await guest.waitForSelector('#record-notice')
  await shoot('Recording-notice', guest)
  await shoot('Recording-live')
  await open('#record-bar', 'Recording-details')
  await click('#record-stop')
  await host.waitForSelector('#recordings-dialog')
  await shoot('Recordings')
  await host.emulateMedia({ colorScheme: 'dark' })
  await shoot('Recordings-dark')
  await host.emulateMedia({ colorScheme: 'light' })
  await open('[data-record=delete]', 'Delete-recording')
  await click('[data-record=cancel]')
  await open('[data-record=notes]', 'Transcription')
  await open('#transcript-options summary', 'Transcription-hints')
  await click('#transcript-options summary')
  await click('#transcript-settings')
  await host.check('#ai-temporary')
  await host.fill('#ai-key', 'sk-not-a-real-demo-key')
  await click('#ai-save')
  await host.waitForSelector('#transcribe:enabled')
  await shoot('AI-ready')
  if (await host.isVisible('#transcript-inputs summary')) await open('#transcript-inputs summary', 'Track-selection')
  await back()
  if (await host.isVisible('#recordings-dialog')) await back()
  await open('#leave-button', 'Leave')
  await click('#end-meeting')
  await host.waitForSelector('#post-call')
  await shoot('After-meeting')
  await guest.waitForSelector('#post-call')
  await shoot('Guest-after-meeting', guest)
  assert.equal(await guest.innerText('#rejoin'), 'Use invite again')
  const connections = await guest.evaluate(() => window.pcs.length)
  await guest.click('#rejoin')
  await guest.waitForSelector('#join-form')
  assert.equal(await guest.evaluate(() => document.activeElement.id), 'join-heading')
  assert.equal(await guest.evaluate(() => window.pcs.length), connections)
  assert.equal(await guest.isVisible('#preview-video'), false)
  if (audit.qrScripts === 0) {
    // Keep the library request pending while the owner opens a different
    // invite. A delayed completion must never draw the previous invite.
    const qr = await makePage()
    const asset = '**/vendor/qrcode-generator-*.js'
    let held
    await qr.route(asset, route => { held = route })
    await load(qr, home)
    const create = async title => {
      await qr.click('#open-later')
      await qr.fill('#meeting-name', title)
      await qr.click('#create-submit')
      await qr.waitForSelector('#ready-saved')
    }
    await create('First')
    await Promise.all([qr.waitForRequest(asset), qr.click('#guest-qr summary')])
    await qr.click('#ready-done')
    await create('Second')
    await held.fallback()
    await qr.evaluate(() => import('./invite-qr.js').then(() => true))
    assert.equal(await qr.locator('#guest-qr-canvas').evaluate(el => el.width), 1)
    await qr.click('#guest-qr summary')
    await qr.waitForSelector('#guest-qr-image')
    await qr.unroute(asset)
    await qr.route(asset, route => route.abort())
    await qr.reload()
    await create('Unavailable')
    await qr.click('#guest-qr summary')
    await qr.waitForSelector('#guest-qr-error')
    await qr.click('#copy-guest')
    assert.ok(await qr.evaluate(() => window.copied?.includes('#')))
    await qr.context().close()
  }
  // Reuse the actual viewer with sample notes. No key, provider or audio upload.
  const viewer = await makePage()
  await viewer.route(home + 'app.js', route => route.fulfill({ body: '', contentType: 'text/javascript' }))
  await load(viewer, home)
  await viewer.evaluate(async () => {
    const { setupTranscripts } = await import('./transcript-view.js')
    const { initializeLocalization } = await import('./i18n.js')
    await initializeLocalization()
    // This fixture bypasses app.js. Use the ready home page behind the
    // dialog, just as when the user opens a saved recording from Home.
    for (const id of ['entry-loading', 'entry-actions', 'entry-help']) {
      const el = document.getElementById(id)
      if (el) el.hidden = id === 'entry-loading'
    }
    const ui = setupTranscripts({
      showDialogue: name => document.getElementById(name).showModal(),
      download() {}, protect() {}, notify() {}, onProgress() {}, saveArchive() {},
    })
    const microphones = ['Alex', 'Jordan'].map(label => ({ label, offsetMs: 0, blob: new Blob() }))
    const cues = ['Can we review the timeline?', 'I’ll send our draft on Monday.', 'Thanks. Let’s check in on Tuesday.']
      .map((text, i) => ({ speaker: microphones[i % 2].label, start: 3000 * i, end: 3000 * i + 2900, text }))
    const summary = '## Overview\nThe team agreed on a timeline.\n\n## Action items\n- Jordan will send the draft on Monday. [00:00:03]'
    // Give the native player a real duration without requiring an audio file.
    const bytes = new Uint8Array(44 + 76000).fill(128, 44)
    const view = new DataView(bytes.buffer)
    bytes.set(new TextEncoder().encode('RIFF    WAVEfmt '))
    bytes.set(new TextEncoder().encode('data'), 36)
    for (const [at, value] of [[4, bytes.length - 8], [16, 16], [20, 65537], [24, 8000], [28, 8000],
      [32, 524289], [40, bytes.length - 44]]) view.setUint32(at, value, true)
    const blob = new Blob([bytes], { type: 'audio/wav' })
    for (const mic of microphones) mic.blob = blob
    ui.open({ date: new Date(), files: { durationMs: 9500, mix: { blob }, microphones },
      notes: { complete: true, cues, summary, track: microphones.length, receipts: new Map() } })
  })
  await viewer.waitForFunction(() => document.querySelector('#transcript-audio').readyState >= 1)
  await shoot('Summary', viewer)
  await viewer.click('#summary-again')
  await viewer.locator('#transcript-dialog').evaluate(el => { el.scrollTop = 0 })
  await shoot('Regenerate-summary', viewer)
  await viewer.click('#summary-again')
  await viewer.click('#transcript-review')
  await shoot('Transcript', viewer)
  await viewer.click('#transcript-save summary')
  await viewer.waitForSelector('#meeting-archive')
  await shoot('Meeting-archive', viewer)
  await viewer.click('#transcript-edit')
  await viewer.locator('#transcript-cues .edit-line').first().click()
  await viewer.waitForSelector('#edit-line-dialog')
  await shoot('Edit-transcript', viewer)
  await viewer.fill('#edit-line-speaker', 'Jordan')
  await viewer.waitForSelector('#edit-line-conflict')
  await shoot('Duplicate-speaker', viewer)
  const problems = report.filter(row => row.overflow > 1 || row.clipped.length)
  console.log({ captures: report.length, output, problems })
  assert.equal(problems.length, 0)
}
