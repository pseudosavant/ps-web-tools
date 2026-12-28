// All requests stay in this page. Permission prompts are deferred promises,
// camera frames come from a canvas and no sound is sent to a speaker.
import assert from 'node:assert/strict'
import { createInvite } from '../invite.js'

async function installFixture() {
  const context = new window.SilentContext({ sinkId: { type: 'none' } })
  const devices = navigator.mediaDevices
  const inputs = await devices.enumerateDevices()
  const extra = { kind: 'videoinput', deviceId: 'extra', label: 'Another camera' }
  const silent = { kind: 'audiooutput', deviceId: 'silent', label: 'Unresponsive output' }
  const all = [...inputs, extra, silent]
  const requests = []
  const tracks = []
  const output = Promise.withResolvers()
  output.prompts = 0
  devices.selectAudioOutput = () => {
    output.prompts++
    return output.promise
  }
  devices.getUserMedia = constraints => {
    const gate = Promise.withResolvers()
    requests.push({ constraints, ...gate })
    return gate.promise
  }
  const setSink = HTMLMediaElement.prototype.setSinkId
  HTMLMediaElement.prototype.setSinkId = async function (value) {
    if (value !== 'silent') return setSink.call(this, value)
  }
  function inventory(mode) {
    devices.enumerateDevices = async () => mode === 'unplug' ? inputs : mode === 'locked'
      ? [...inputs.filter(d => d.kind !== 'videoinput'), { kind: 'videoinput', deviceId: '', label: '' }] : all
    devices.dispatchEvent(new Event('devicechange'))
  }
  function hide(value) {
    Object.defineProperty(document, 'hidden', { configurable: true, value })
    document.dispatchEvent(new Event('visibilitychange'))
  }
  function grant(index) {
    const { constraints: { audio, video }, resolve } = requests[index]
    if (!!audio === !!video) throw new Error('Only one input should be requested')
    const stream = audio ? context.createMediaStreamDestination().stream : document.createElement('canvas').captureStream(0)
    const track = stream.getTracks()[0]
    const deviceId = (audio || video).deviceId?.exact || (audio ? 'mic' : 'camera')
    Object.defineProperty(track, 'getSettings', { value: () => ({ deviceId }) })
    tracks.push(track)
    resolve(stream)
  }
  window.fixture = { requests, tracks, inventory, hide, grant, output, context }
  inventory()
}

export async function checkDeviceLifecycle(page, home) {
  const { guestUrl } = await createInvite({}, home)
  await page.evaluate(() => localStorage.setItem('ps-web-tools-meeting-camera-background', JSON.stringify({
    mode: 'off', autoContrast: false, whiteBalance: false,
  })))
  await page.goto('about:blank')
  await page.goto(guestUrl)
  await page.waitForSelector('#preview-camera')
  await page.evaluate(installFixture)
  const pending = count => page.waitForFunction(n => fixture.requests.length === n, count)
  const grant = index => page.evaluate(n => fixture.grant(n), index)
  const ended = count => page.waitForFunction(n => fixture.tracks.length === n &&
    fixture.tracks.every(track => track.readyState === 'ended'), count)
  const focus = selector => page.waitForFunction(css => document.activeElement.matches(css), selector)
  const arrow = '#preview [data-input-options=camera]'
  const extra = '#input-list button[value=extra]'
  const mic = '#preview-mic'
  const camera = '#preview-camera'

  await page.setViewportSize({ width: 320, height: 568 })
  for (const [index, id, name] of [[0, mic, 'Microphone'], [1, camera, 'Camera']]) {
    const cancel = 'Cancel ' + name.toLowerCase() + ' request'
    await page.press(id, 'Enter')
    await pending(index + 1)
    assert.equal(await page.getAttribute(id, 'aria-label'), cancel)
    assert.equal(await page.getAttribute(id, 'title'), cancel)
    await focus(id)
    await page.keyboard.press('Enter')
    assert.equal(await page.getAttribute(id, 'aria-label'), name)
    assert.equal(await page.getAttribute(id, 'aria-pressed'), 'false')
    await grant(index)
    await ended(index + 1)
  }

  // The browser can still grant a request after the page has been hidden.
  await page.evaluate(() => fixture.inventory('locked'))
  await page.click(arrow)
  await page.click('#input-reveal')
  await pending(3)
  await page.evaluate(() => { fixture.hide(true); fixture.grant(2); fixture.hide(false) })
  await ended(3)
  await page.evaluate(() => fixture.inventory())
  await page.focus(extra)
  await page.evaluate(() => fixture.inventory('unplug'))
  await focus('#input-list button[aria-pressed=true]')
  await page.keyboard.press('Escape')
  await page.evaluate(() => fixture.inventory())

  await page.setViewportSize({ width: 1280, height: 800 })
  await page.click(camera)
  await pending(4)
  await grant(3)
  await page.waitForSelector('#preview-video')
  await page.click(arrow)
  await page.press(extra, 'Enter')
  await pending(5)
  await page.keyboard.press('Escape')
  await page.click(arrow)
  await grant(4)
  await page.waitForSelector(extra + '[aria-pressed=true]:enabled')
  assert.equal(await page.evaluate(() => fixture.tracks.at(-2).readyState), 'ended')
  await page.keyboard.press('Escape')
  await page.click('#entry-settings')
  await page.focus('#camera-input')
  await page.selectOption('#camera-input', 'camera')
  await pending(6)
  await page.evaluate(() => fixture.requests[5].reject(new DOMException('Denied', 'NotAllowedError')))
  await focus('#camera-input:enabled')
  assert.equal(await page.inputValue('#camera-input'), 'extra')
  assert.equal(await page.evaluate(() => fixture.tracks.at(-1).readyState), 'live')

  await page.click('#audio-settings-tab')
  assert.equal(await page.evaluate(() => fixture.output.prompts), 0)
  await page.click('#output-reveal')
  assert.equal(await page.evaluate(() => fixture.output.prompts), 1)
  await page.click('#camera-settings-tab')
  await page.click('#audio-settings-tab')
  await page.selectOption('#audio-output', 'wired')
  await page.waitForFunction(() => document.querySelector('#audio-output:enabled')?.value === 'wired')
  await page.evaluate(() => fixture.output.resolve({ deviceId: 'bad' }))
  assert.equal(await page.inputValue('#audio-output'), 'wired')
  assert.equal(await page.textContent('#audio-output-hint'), '')
  await page.focus('#audio-output')
  await page.selectOption('#audio-output', 'silent')
  await focus('#audio-output:enabled')
  assert.equal(await page.inputValue('#audio-output'), 'wired')
  assert.ok(await page.textContent('#audio-output-hint'))
  await page.keyboard.press('Escape')

  // Delayed devicechange data must not disable a newer speaker selection.
  await page.evaluate(() => {
    const gate = Promise.withResolvers()
    navigator.mediaDevices.enumerateDevices = () => gate.promise
    navigator.mediaDevices.dispatchEvent(new Event('devicechange'))
    fixture.inventory()
    gate.resolve([])
  })
  assert.notEqual(await page.getAttribute('#preview-audio-check button', 'aria-disabled'), 'true')
  await page.evaluate(() => {
    fixture.hide(true)
    fixture.tracks.at(-1).stop()
    fixture.hide(false)
  })
  await page.waitForSelector('#preview-camera[aria-pressed=false]')
  await ended(5)
  await page.click('#entry-settings')
  await page.evaluate(() => {
    for (const type of ['pagehide', 'pageshow']) window.dispatchEvent(new PageTransitionEvent(type, { persisted: true }))
  })
  await page.waitForSelector('#camera-input:enabled')
  assert.equal(await page.evaluate(() => fixture.requests.length), 6)

  // A successful permission dialog must not move focus if the user has
  // already navigated to another control while waiting.
  await page.evaluate(() => fixture.inventory('locked'))
  await page.press('#camera-reveal', 'Enter')
  await pending(7)
  await page.focus('#camera-settings-tab')
  await page.evaluate(() => { fixture.inventory(); fixture.grant(6) })
  await ended(6)
  await page.waitForSelector('#camera-input:enabled')
  assert.equal(await page.evaluate(() => document.activeElement.id), 'camera-settings-tab')
  await page.keyboard.press('Escape')

  // Navigating back must also retire an outstanding camera request.
  await page.click(camera)
  await pending(8)
  await page.click('#preview-home')
  await grant(7)
  await ended(7)
  await page.goto(guestUrl)
  await page.waitForSelector('#preview-camera')

  // Cancel in the same turn, before discovery is started. Both outstanding
  // grants must be discarded even if they arrive after leaving the lobby.
  await page.click(mic)
  await page.click(camera)
  await pending(10)
  await page.evaluate(() => {
    document.querySelector('#join-button').click()
    if (document.querySelector('#waiting').hidden) throw new Error('Did not start joining')
    document.querySelector('#exit-waiting').click()
    fixture.grant(9)
    fixture.grant(8)
  })
  await ended(9)
  const result = await page.evaluate(async () => {
    await fixture.context.close()
    return { explicitRequests: fixture.requests.length, tracksReleased: fixture.tracks.length,
      live: fixture.tracks.filter(track => track.readyState === 'live').length, outputPrompts: fixture.output.prompts }
  })
  assert.deepEqual(result, { explicitRequests: 10, tracksReleased: 9, live: 0, outputPrompts: 1 })
  return result
}
