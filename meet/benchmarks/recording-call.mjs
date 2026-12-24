// Use the join harness's local relays, isolated profiles and fake devices.
// The duration is real time. Never start cloud processing from this test.
import assert from 'node:assert/strict'

export async function checkRecordingCall(host, guest, joinLate) {
  const seconds = Number(process.env.RECORDING_SECONDS || 90)
  assert.ok(Number.isInteger(seconds) && seconds >= 45)
  async function unmute(page) {
    if (await page.getAttribute('#mic-button', 'aria-pressed') !== 'true') await page.click('#mic-button')
    await page.waitForSelector('#mic-button[aria-pressed=true]')
  }

  await guest.click('#dock-people')
  await host.click('#camera-button')
  await unmute(guest)
  await host.click('#more-button')
  await host.click('#record-open')
  await host.click('#record-start')
  await guest.waitForSelector('#record-notice')
  const start = Date.now()
  let late, report = -600, micSlot = -1, videoSlot = -1, rejoined = false
  while (Date.now() - start < seconds * 1000) {
    const elapsed = (Date.now() - start) / 1000
    if (!late && elapsed >= Math.min(60, seconds * .12)) {
      late = await joinLate()
      await late.setViewportSize({ width: 375, height: 752 })
      await late.waitForSelector('#record-notice')
      await unmute(late)
      console.log('Late arrival', elapsed)
    }
    if (!rejoined && elapsed >= seconds * .37) {
      await guest.reload()
      await guest.click('#join-button')
      await guest.waitForSelector('#record-notice')
      await unmute(guest)
      rejoined = true
      console.log('Guest rejoined', elapsed)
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

  await host.click('#record-bar')
  await host.click('#record-stop')
  await host.waitForSelector('#recordings-dialog')
  for (const page of [guest, late]) await page.waitForSelector('#record-bar', { state: 'hidden' })
  const before = Date.now()
  assert.equal(await host.locator('#recordings-list select option').count(), 4, 'Mix plus three unique microphone tracks')
  const [download] = await Promise.all([host.waitForEvent('download'), host.click('[data-record=zip]')])
  if (process.env.RECORDING_ARCHIVE) await download.saveAs(process.env.RECORDING_ARCHIVE)
  assert.equal(await download.failure(), null)
  console.log(JSON.stringify({ elapsedMs: before - start, exportMs: Date.now() - before,
    tracks: await host.innerText('#recordings-list select') }))
  await host.keyboard.press('Escape')
  await host.click('#leave-button')
  await host.click('#end-meeting')
  for (const page of [guest, late]) await page.waitForSelector('#call', { state: 'hidden' })
}
