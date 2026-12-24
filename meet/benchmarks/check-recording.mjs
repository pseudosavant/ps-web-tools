// Run inside the existing two-browser call harness. Use only the browser's fake devices.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { crc32 } from 'node:zlib'

function unzip(blob) {
  const files = new Map()
  let i = 0
  while (blob.readUInt32LE(i) === 0x04034b50) {
    assert.equal(blob.readUInt16LE(i + 8), 0)
    const at = i + 30 + blob.readUInt16LE(i + 26)
    const name = blob.toString('utf8', i + 30, at)
    const data = blob.subarray(at, at + blob.readUInt32LE(i + 18))
    assert.equal(crc32(data), blob.readUInt32LE(i + 14))
    files.set(name, data)
    i = at + data.length
  }
  assert.equal(blob.readUInt32LE(i), 0x02014b50)
  assert.equal(blob.readUInt32LE(blob.length - 22), 0x06054b50)
  assert.equal(blob.readUInt32LE(blob.length - 6), i)
  return files
}

async function save(page, kind) {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.locator('[data-record="' + kind + '"]').first().click(),
  ])
  return readFile(await download.path())
}

async function start(host, guest) {
  await host.click('#more-button')
  await host.click('#record-open')
  await host.click('#record-start')
  await guest.waitForSelector('#record-consent')
  await host.waitForSelector('#record-bar[data-phase=waiting]')
}

export async function record(host, guest, joinLate) {
  await host.evaluate(() => {
    window.recorded = []
    window.MediaRecorder = class extends MediaRecorder {
      start(...args) {
        window.recorded.push([this.stream.getTracks().map(track => track.kind), this.audioBitsPerSecond])
        return super.start(...args)
      }
    }
  })
  await guest.click('#more-button')
  assert.equal(await guest.isVisible('#record-open'), false)
  await guest.keyboard.press('Escape')
  await start(host, guest)
  await guest.click('#record-decline')
  await host.waitForSelector('#record-bar', { state: 'hidden' })
  assert.deepEqual(await host.evaluate(() => window.recorded), [])
  await host.waitForTimeout(2700)
  await start(host, guest)
  await guest.click('#record-allow')
  for (const page of [host, guest]) {
    await page.waitForSelector('#record-bar[data-phase=live]')
    assert.ok(await page.locator('#record-bar').evaluate(el => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth))
  }
  assert.equal(await host.getAttribute('#mic-button', 'aria-pressed'), 'false')
  await host.waitForTimeout(2200)
  await guest.click('#mic-button')
  await host.click('#mic-button')
  await host.waitForTimeout(2800)
  await guest.click('#mic-button')
  await host.waitForTimeout(1500)
  await guest.click('#record-stop')
  await host.waitForSelector('#recordings-dialog')
  assert.deepEqual(await host.evaluate(() => window.recorded), [[['audio'],48000],[['audio'],32000],[['audio'],32000]])
  const mix = await save(host, 'mix')
  const files = unzip(await save(host, 'zip'))
  assert.equal(files.size, 4)
  assert.deepEqual(files.get('mix.webm'), mix)
  const timing = JSON.parse(files.get('timing.json'))
  assert.equal(timing.files.length, 3)
  assert.ok(timing.durationMs > 5800)
  const decoded = []
  for (const { name } of timing.files) {
    const data = files.get(name)
    const result = await host.evaluate(async content => {
      const ctx = new OfflineAudioContext(1, 48000, 48000)
      const bytes = Uint8Array.from(atob(content), c => c.charCodeAt(0))
      const player = new Audio()
      const url = URL.createObjectURL(new Blob([bytes], { type: 'audio/webm' }))
      player.src = url
      await new Promise((resolve, reject) => { player.onloadedmetadata = resolve; player.onerror = reject })
      const metadata = player.duration
      URL.revokeObjectURL(url)
      const buffer = await ctx.decodeAudioData(bytes.buffer)
      const pcm = buffer.getChannelData(0)
      const peak = (from, to) => pcm.subarray(48000 * from, 48000 * to).reduce((p, n) => Math.max(p, Math.abs(n)), 0)
      return { metadata, channels:buffer.numberOfChannels, duration:buffer.duration, early:peak(.2, 2), middle:peak(3, 5) }
    }, data.toString('base64'))
    console.log(name, data.length, result)
    assert.equal(result.channels, 1)
    assert.ok(Math.abs(result.metadata - timing.durationMs / 1000) < .45)
    assert.ok(Math.abs(result.duration - timing.durationMs / 1000) < .45)
    decoded.push(result)
  }
  assert.ok(decoded[0].early > .001 && decoded[0].middle > .001)
  assert.ok(decoded[1].early < .001 && decoded[1].middle > .001)
  assert.ok(decoded[2].early > .001 && decoded[2].middle < .001)
  await host.keyboard.press('Escape')
  await host.click('#mic-button')
  await start(host, guest)
  await guest.click('#record-allow')
  await host.waitForSelector('#record-bar[data-phase=live]')
  const remote = guest.locator('.tile:not(.tile-self, .tile-screen)')
  await remote.locator('.tile-fullscreen').click()
  await remote.locator('#record-stop').waitFor()
  await remote.locator('.tile-fullscreen').evaluate(el => el.click())
  await guest.waitForSelector('body.meeting-fullscreen-active', { state: 'detached' })
  const late = await joinLate()
  await late.waitForSelector('#record-consent')
  await host.waitForSelector('#record-bar[data-phase=waiting]')
  await guest.waitForSelector('#record-bar[data-phase=waiting]')
  await late.waitForTimeout(750)
  await late.click('#record-allow')
  for (const page of [host, guest, late]) await page.waitForSelector('#record-bar[data-phase=live]')
  await host.waitForTimeout(1600)
}

export async function afterRecording(host) {
  await host.waitForSelector('#post-call')
  await host.waitForSelector('#entry-recordings')
  if (!await host.isVisible('#recordings-dialog')) await host.click('#entry-recordings')
  await host.waitForSelector('#recordings-list section:nth-child(2)')
  assert.ok((await save(host, 'mix')).length > 1000)
  const files = unzip(await save(host, 'zip'))
  const timing = JSON.parse(files.get('timing.json'))
  assert.equal(files.size, 5)
  assert.equal(timing.gaps.length, 1)
  const [gap] = timing.gaps
  assert.ok(gap.endMs - gap.startMs >= 650)
  assert.ok(timing.files.find(file => file.name.includes('Late arrival')).offsetMs >= gap.endMs)
  console.log('Fullscreen stop, third participant consent, pause and timing passed.')
  for (let n = 2; n; n--) {
    await host.locator('[data-record=delete]').first().click()
    await host.click('[data-record=confirm]')
  }
  await host.waitForSelector('#entry-recordings', { state: 'hidden' })
  console.log('Recording consent, mono tracks, mute, ZIP, meeting end and cleanup passed.')
}
