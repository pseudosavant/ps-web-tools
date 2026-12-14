import assert from 'node:assert/strict'
import { test } from 'node:test'
import { inputChoices, revealInputs } from '../input-picker.js'

const devices = [
  { kind: 'audiooutput', deviceId: 'speakers', label: 'Speakers' },
  { kind: 'audioinput', deviceId: 'default', label: 'Default - Headset' },
  { kind: 'audioinput', deviceId: 'headset', label: 'Headset' },
  { kind: 'audioinput', deviceId: 'built-in', label: 'Integrated mic' },
  { kind: 'videoinput', deviceId: 'front', label: 'Webcam' },
  { kind: 'videoinput', deviceId: 'back', label: 'Webcam' },
]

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
  assert.deepEqual(api.getUserMedia.mock.calls[0].arguments, [{ audio: false, video: true }])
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
