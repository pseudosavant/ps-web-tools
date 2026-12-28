import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createAudioOutput, createInputPicker, inputChoices, revealInputs } from '../input-picker.js'

const devices = [
  { kind: 'audiooutput', deviceId: 'speakers', label: 'Speakers' },
  { kind: 'audioinput', deviceId: 'default', label: 'Default - Headset' },
  { kind: 'audioinput', deviceId: 'headset', label: 'Headset' },
  { kind: 'audioinput', deviceId: 'built-in', label: 'Integrated mic' },
  { kind: 'videoinput', deviceId: 'front', label: 'Webcam' },
  { kind: 'videoinput', deviceId: 'back', label: 'Webcam' },
]

test('routing waits for the current choice and serializes changes on each remote stream', async () => {
  const output = createAudioOutput('a', () => {}, assert.fail)
  const waits = []
  const remote = { isConnected: true, sinkId: '', async setSinkId(value) {
    const wait = Promise.withResolvers()
    waits.push(wait)
    await wait.promise
    this.sinkId = value
  } }
  assert.equal(output.ready(remote), false)
  output.select('b')
  assert.equal(output.ready(remote), false)
  assert.equal(waits.length, 1)
  waits[0].resolve()
  await waits[0].promise
  await Promise.resolve()
  assert.equal(output.ready(remote), false)
  assert.equal(waits.length, 2)
  waits[1].resolve()
  await waits[1].promise
  await Promise.resolve()
  assert.equal(output.ready(remote), true)
  assert.equal(remote.sinkId, 'b')
})

test('unavailable headphones keep all streams muted until an explicit fallback', async t => {
  const notify = t.mock.fn()
  const output = createAudioOutput('headphones', () => {}, notify)
  const audio = { isConnected: true, async setSinkId() { throw new Error('unplugged') } }
  assert.equal(output.ready(audio), false)
  await Promise.resolve()
  assert.equal(output.paused, true)
  assert.equal(output.ready({ sinkId: '' }), false)
  assert.equal(output.ready({ sinkId: 'headphones' }), false)
  assert.equal(notify.mock.callCount(), 1)
  output.resume()
  assert.equal(output.ready(audio), true)
  assert.equal(output.selected, '')
})

test('losing support for a remembered output does not automatically enable speakers', () => {
  const remote = { isConnected: true, sinkId: '' }
  const output = createAudioOutput('headset', () => {}, assert.fail, false)
  assert.equal(output.paused, true)
  assert.equal(output.selected, 'headset')
  assert.equal(output.ready(remote), false)
  output.resume()
  assert.equal(output.selected, '')
  assert.equal(output.ready(remote), true)
  assert.equal(createAudioOutput('', () => {}, assert.fail, false).ready(remote), true)
})

test('a late route failure cannot mark a deliberately reselected headset unavailable', async t => {
  const stale = Promise.withResolvers()
  const notify = t.mock.fn()
  const output = createAudioOutput('headset', () => {}, notify)
  let calls = 0
  const remote = { isConnected: true, sinkId: '', setSinkId(id) {
    if (!calls++) return stale.promise
    this.sinkId = id
    return Promise.resolve()
  } }
  assert.equal(output.ready(remote), false)
  output.select('')
  output.select('headset')
  stale.reject(new Error('Previous route was unplugged'))
  await Promise.resolve()
  assert.equal(output.paused, false)
  assert.equal(notify.mock.callCount(), 0)
  assert.equal(output.ready(remote), false)
  await Promise.resolve()
  assert.equal(output.ready(remote), true)
  assert.equal(remote.sinkId, 'headset')
})

test('lists only the requested input kind, distinguishes identical models and identifies the active default', () => {
  const mic = inputChoices(devices, 'audio', '', 'default')
  assert.deepEqual([...mic.choices.keys()], ['', 'headset', 'built-in'])
  assert.equal(mic.using, 'Using Default - Headset')
  assert.equal(mic.needsAccess, false)
  const camera = inputChoices(devices, 'camera', '', 'back')
  assert.deepEqual([...camera.choices.values()], ['Default device', 'Webcam', 'Webcam (2)'])
  assert.equal(camera.using, 'Using Webcam (2)')
  assert.equal(inputChoices(devices, 'camera', 'back', 'back').using, '')
})

test('does not quietly switch a disconnected input to default or expose IDs as labels', () => {
  const result = inputChoices(devices, 'camera', 'missing')
  assert.equal(result.missing, true)
  assert.equal(result.choices.get('missing'), 'Unavailable device')
  const anonymous = inputChoices([
    { kind: 'audioinput', deviceId: '', label: '' },
    { kind: 'audioinput', deviceId: 'sensitive-id', label: '' },
  ], 'audio')
  assert.equal(anonymous.needsAccess, true)
  assert.deepEqual([...anonymous.choices.values()], ['Default device', 'Microphone 1'])
})

function permissionRequest(t) {
  const stop = t.mock.fn()
  const stream = { getTracks: () => [{ stop }] }
  return {
    stop, stream,
    api: {
      getUserMedia: t.mock.fn(async () => stream),
      enumerateDevices: t.mock.fn(async () => devices),
    },
  }
}

test('show devices only opens the chosen kind and releases it even if listing fails', async t => {
  const { api, stop } = permissionRequest(t)
  const { signal } = new AbortController()
  assert.equal(await revealInputs(api, 'camera', signal), devices)
  assert.deepEqual(api.getUserMedia.mock.calls[0].arguments, [{ audio: false, video: { frameRate: { max: 30 } } }])
  assert.equal(stop.mock.callCount(), 1)
  api.enumerateDevices = async () => { throw new Error('Access denied') }
  await assert.rejects(revealInputs(api, 'audio', signal), /Access denied/)
  assert.deepEqual(api.getUserMedia.mock.calls[1].arguments, [{ audio: true, video: false }])
  assert.equal(stop.mock.callCount(), 2)
})

test('closing the selector while the browser prompts releases any late stream without listing devices', async t => {
  const { api, stream, stop } = permissionRequest(t)
  const controller = new AbortController()
  const permission = Promise.withResolvers()
  api.getUserMedia = () => permission.promise
  const request = revealInputs(api, 'camera', controller.signal)
  controller.abort()
  permission.resolve(stream)
  assert.deepEqual(await request, [])
  assert.equal(stop.mock.callCount(), 1)
  assert.equal(api.enumerateDevices.mock.callCount(), 0)
})

test('a stuck device list releases the temporary camera and returns control to the picker', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { api, stop } = permissionRequest(t)
  api.enumerateDevices = () => new Promise(() => {})
  const request = revealInputs(api, 'camera', new AbortController().signal)
  await Promise.resolve()
  t.mock.timers.tick(2501)
  await assert.rejects(request, /did not respond/)
  assert.equal(stop.mock.callCount(), 1)
})

test('aborting a pending device list releases the temporary microphone synchronously', async t => {
  const { api, stop } = permissionRequest(t)
  const controller = new AbortController()
  api.enumerateDevices = () => new Promise(() => {})
  const request = revealInputs(api, 'audio', controller.signal)
  await Promise.resolve()
  controller.abort()
  assert.equal(stop.mock.callCount(), 1)
  assert.deepEqual(await request, [])
  assert.equal(stop.mock.callCount(), 1)
})

test('quick background actions keep a saved effect selected during a failed support check', t => {
  const buttons = ['off', 'blur', 'replace'].map(value => Object.assign(new EventTarget(), {
    value, setAttribute(key, text) { this[key] = text }
  }))
  const hint = { textContent: '' }
  const elements = {
    'input-background': { querySelectorAll: () => buttons },
    'input-background-hint': hint
  }
  const document = Object.assign(new EventTarget(), {
    getElementById: key => elements[key] ??= new EventTarget(), querySelectorAll: () => []
  })
  for (const [name, value] of Object.entries({ document, window: new EventTarget(), navigator: {} })) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => {
      if (before) Object.defineProperty(globalThis, name, before)
      else delete globalThis[name]
    })
  }
  const selectBackground = t.mock.fn()
  const picker = createInputPicker({ selectBackground })
  const pressed = () => buttons.filter(b => b['aria-pressed'] === 'true').map(b => b.value)
  picker.renderBackground('blur', false, 'Unavailable')
  assert.deepEqual(pressed(), ['blur'])
  assert.deepEqual(buttons.map(b => b.disabled), [false, true, true])
  assert.equal(hint.textContent, 'Unavailable')
  picker.renderBackground('replace', true, '')
  assert.deepEqual(pressed(), ['replace'])
  assert.ok(buttons.every(b => !b.disabled))
  assert.equal(hint.textContent, '')
  buttons[0].dispatchEvent(new Event('click'))
  assert.equal(selectBackground.mock.callCount(), 0, 'a closed menu cannot turn off protection')
})
