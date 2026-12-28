// An actual synthetic WebRTC call. Exercise the same download a user saves.
// No direct IPs, personal devices, external data or cloud APIs.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

async function save(page, root) {
  const [file] = await Promise.all([page.waitForEvent('download'),
    page.click(root + ' [data-diagnostics]')])
  assert.equal(file.suggestedFilename(), 'meeting-diagnostics.json')
  const contents = await readFile(await file.path(), 'utf8')
  await file.delete()
  assert.ok(contents.length < 100000)
  assert.doesNotMatch(contents, /PrivateTitle|LibraryGuest|uFrag|(?:https?|wss):|#v=|(?:\d+\.){3}\d+|deviceId|candidateId|\.local\b|\b(?:ssrc|sdp|label|mid)\b/i)
  return JSON.parse(contents)
}

export async function run({ makePage, joined, load, home }) {
  const host = await makePage(), guest = await makePage()
  for (const page of [host, guest]) {
    await page.setViewportSize({ width: 1310, height: 860 })
    await page.addInitScript(() => {
      const original = MediaStreamTrack.prototype.getSettings
      window.settingsReads = 0
      MediaStreamTrack.prototype.getSettings = function () {
        window.settingsReads++
        return original.call(this)
      }
    })
  }
  await load(host, home)
  joined.add(host)
  await host.click('#open-create')
  await host.click('#first-copy')
  const link = await host.evaluate(() => window.copied)
  await load(guest, link)
  await guest.fill('#display-name', 'LibraryGuest')
  joined.add(guest)
  await guest.click('#join-button')
  await guest.waitForSelector('.tile:not(.tile-self)')
  await host.evaluate(async () => {
    const { MeetingMedia } = await import('./media.js')
    const state = MeetingMedia.prototype.getState
    MeetingMedia.prototype.getState = function () {
      window.measureMedia = this
      return state.call(this)
    }
  })
  await host.click('#mic-button')
  await host.click('#camera-button')
  await guest.waitForFunction(() => document.querySelector('.tile:not(.tile-self) video')?.videoWidth > 0, null, { timeout: 60000 })
  await guest.click('#mic-button')
  await guest.evaluate(() => {
    window.dispatchEvent(new Event('offline'))
    window.dispatchEvent(new Event('online'))
  })
  for (const p of [host, guest]) {
    await p.click('#header-people')
    await p.click('#people-connections summary')
  }
  await host.waitForTimeout(9000)
  const sent = await save(host, '#people-connections')
  const got = await save(guest, '#people-connections')
  assert.ok(!JSON.stringify(sent).includes(link.split('#')[1]))
  assert.ok(!JSON.stringify(got).includes(link.split('#')[1]))
  assert.equal(sent.schemaVersion, 2)
  assert.ok(sent.recent.samples.some(r => r.encode?.advancing))
  assert.ok(got.recent.samples.some(r => r.decode?.advancing && r.presenting > 0))
  assert.ok(got.recent.events.some(r => r.kind === 'offline'))
  assert.ok(got.recent.events.some(r => r.kind === 'online'))
  console.log('Progress', JSON.stringify([sent.recent.samples.at(-1), got.recent.samples.at(-1)]))
  const measured = await host.evaluate(() => {
    const read = (light, iterations) => {
      window.settingsReads = 0
      const start = performance.now()
      let peers = 0
      for (let i = 0; i < iterations; ++i) {
        const data = light ? window.measureMedia.connectionSnapshot() : window.measureMedia.getState().connections
        peers += data.size
      }
      return { ms: Math.round((performance.now() - start) * 10) / 10, peers, reads: window.settingsReads }
    }
    read(true, 50)
    read(false, 50)
    const result = []
    for (let i = 0; i < 6; i++) {
      const first = read(Boolean(i % 2), 1000)
      const second = read(!(i % 2), 1000)
      result.push(i % 2 ? [second, first] : [first, second])
    }
    return result
  })
  for (const [full, slim] of measured) {
    assert.equal(full.peers, 1000)
    assert.equal(full.peers, slim.peers)
    assert.ok(full.reads >= 2000)
    assert.equal(slim.reads, 0)
  }
  console.log('Snapshot pairs in ms for 1000 reads', measured.map(pair => pair.map(r => r.ms)))
  await host.click('#leave-button')
  await host.click('#end-meeting')
  await guest.waitForSelector('#post-call')
  await guest.click('#post-home')
  await guest.click('#entry-help')
  await guest.locator('#help-dialog details').last().locator('summary').click()
  const ended = await save(guest, '#help-dialog')
  assert.equal(ended.recent, undefined)
  assert.deepEqual(ended.startupMs, {})
  assert.equal(ended.connections.states.connected, 0)
}
