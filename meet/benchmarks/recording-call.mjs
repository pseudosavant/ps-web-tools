// Use the join harness's local relays, isolated profiles and fake devices.
// The duration is real time. Never start cloud processing from this test.
import assert from 'node:assert/strict'
import { checkOutput, saveOutput } from './archive-output.mjs'

export async function checkRecordingCall(host, guest, joinLate) {
  const archive = process.env.RECORDING_ARCHIVE
  await checkOutput(archive)
  if (archive && process.env.RECORDING_RECOVERY === '1') await checkOutput(archive + '.recovered.zip')
  const seconds = Number(process.env.RECORDING_SECONDS || 90)
  assert.ok(Number.isInteger(seconds) && seconds >= 45)
  const rejoins = Number(process.env.RECORDING_REJOINS || 1)
  assert.ok(Number.isInteger(rejoins) && rejoins >= 1 && rejoins * 25 <= seconds)
  async function unmute(page) {
    if (await page.getAttribute('#mic-button', 'aria-pressed') !== 'true') await page.click('#mic-button')
    await page.waitForSelector('#mic-button[aria-pressed=true]')
  }

  await guest.click('#dock-people')
  await host.click('#camera-button')
  await unmute(guest)
  await host.click('#more-button')
  await host.click('#record-open')
  const recover = process.env.RECORDING_RECOVERY === '1'
  if (recover) await host.check('#record-recovery')
  const interval = Number(process.env.RECORDING_INTERRUPT_INTERVAL || 0)
  assert.ok(!interval || Number.isInteger(interval) && interval >= 15)
  if (interval) await host.evaluate(() => {
    const Original = window.AudioContext
    window.AudioContext = class extends Original {
      constructor(...opts) {
        super(...opts)
        window.captureAudio = this
        window.AudioContext = Original
      }
    }
  })
  await host.click('#record-start')
  await guest.waitForSelector('#record-notice')
  const start = Date.now()
  let pauses = 0
  let late, report = -600, micSlot = -1, videoSlot = -1, rejoined = 0
  while (Date.now() - start < seconds * 1000) {
    const elapsed = (Date.now() - start) / 1000
    if (!late && elapsed >= Math.min(60, seconds * .12)) {
      late = await joinLate()
      await late.setViewportSize({ width: 375, height: 752 })
      // Joining and delivery are separate. Report which one failed even
      // on busy machines where a new connection takes longer than usual.
      await late.waitForSelector('#call:not([hidden])', { timeout: 45000 })
      try {
        await late.waitForSelector('#record-notice', { timeout: 30000 })
      } catch (error) {
        for (const page of [host, late]) console.log('Notice timing', await page.evaluate(() => ({
          hidden: document.hidden, tiles: document.querySelectorAll('.tile').length,
          recording: !document.querySelector('#record-bar').hidden,
          excluded: !document.querySelector('#record-warning').hidden,
        })))
        throw error
      }
      await unmute(late)
      console.log('Late arrival', elapsed)
    }
    const due = seconds * (rejoins === 1 ? .37 : (rejoined + 1) / (rejoins + 1))
    if (rejoined < rejoins && elapsed >= due) {
      const beforeRejoin = Date.now()
      await guest.reload()
      await guest.click('#join-button')
      await guest.waitForSelector('#record-notice')
      await unmute(guest)
      await guest.waitForSelector('#record-bar[data-phase=live]')
      rejoined++
      console.log(JSON.stringify({ rejoined, elapsed, toLiveMs: Date.now() - beforeRejoin }))
    }
    if (interval && elapsed >= interval * (pauses + 1) && elapsed + 4 < seconds) {
      await host.evaluate(() => window.captureAudio.suspend())
      await host.waitForSelector('#record-bar[data-phase=paused]')
      await host.waitForSelector('#record-bar[data-phase=live]')
      for (const page of [guest, late].filter(Boolean)) {
        await page.waitForSelector('#record-notice')
      }
      pauses++
      console.log('Recording resumed', pauses, elapsed)
    }
    if (Math.floor(elapsed / 95) !== micSlot) {
      micSlot = Math.floor(elapsed / 95)
      await host.click('#mic-button')
    }
    if (Math.floor(elapsed / 450) !== videoSlot) {
      videoSlot = Math.floor(elapsed / 450)
      await host.click('#camera-button')
    }
    for (const page of [host, guest, late].filter(Boolean)) {
      assert.ok(await page.isVisible('#record-bar'), 'Recording notice disappeared at ' + elapsed)
    }
    if (elapsed - report >= 300 || report < 1 && elapsed >= 15) {
      report = elapsed
      console.log(JSON.stringify({ elapsed, time: await host.innerText('#record-time'),
        tiles: await host.locator('.tile').count(), excluded: await host.isVisible('#record-warning') }))
    }
    await host.waitForTimeout(2250)
  }

  assert.equal(rejoined, rejoins)
  await host.click('#record-bar')
  await host.click('#record-stop')
  await host.waitForSelector('#recordings-dialog')
  for (const page of [guest, late]) await page.waitForSelector('#record-bar', { state: 'hidden' })
  if (pauses) await host.waitForSelector('#recordings-list .take-warning:visible')
  const before = Date.now()
  assert.equal(await host.locator('#recordings-list select option').count(), 4, 'Mix plus three unique microphone tracks')
  const [download] = await Promise.all([host.waitForEvent('download', { timeout: 120000 }), host.click('[data-record=zip]')])
  if (archive) await saveOutput(download, archive)
  assert.equal(await download.failure(), null)
  console.log(JSON.stringify({ elapsedMs: before - start, exportMs: Date.now() - before,
    tracks: await host.innerText('#recordings-list select') }))
  // A download can move focus outside the page. Close the specific dialog
  // and confirm that the toolbar is available before ending the call.
  await host.bringToFront()
  await host.click('#recordings-dialog .button[data-close="recordings-dialog"]', { timeout: 60000 })
  await host.waitForSelector('#recordings-dialog', { state: 'hidden' })
  await host.waitForSelector('#leave-button:enabled')
  await host.click('#leave-button', { timeout: 60000 })
  await host.click('#end-meeting')
  for (const page of [guest, late]) await page.waitForSelector('#call', { state: 'hidden' })
  if (recover) {
    await host.reload()
    await host.click('#entry-recordings')
    await host.waitForSelector('[data-record=restore]')
    assert.equal(await host.locator('#recordings-list audio').count(), 0)
    const startRestore = Date.now()
    await host.click('[data-record=restore]')
    await host.waitForSelector('#recordings-list audio', { timeout: 60000 })
    const restoreMs = Date.now() - startRestore
    const [recovered] = await Promise.all([host.waitForEvent('download', { timeout: 60000 }), host.click('[data-record=zip]')])
    assert.equal(await recovered.failure(), null)
    if (archive) await saveOutput(recovered, archive + '.recovered.zip')
    await host.click('[data-record=delete]')
    await host.click('[data-record=confirm]')
    await host.waitForSelector('#recordings-dialog', { state: 'hidden' })
    await host.reload()
    await host.waitForSelector('[data-version]:not(:empty)')
    assert.equal(await host.evaluate(async () => (await (await import('./recording-recovery.js')).listRecoveries()).length), 0)
    console.log(JSON.stringify({ restoreMs, cleanup: true }))
  }
}
