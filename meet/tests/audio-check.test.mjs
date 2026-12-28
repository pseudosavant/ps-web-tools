import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createAudioCheck } from '../audio-check.js'

class Element extends EventTarget {
  attributes = new Map()
  children = []
  style = {}
  append(...children) { this.children.push(...children) }
  setAttribute(key, value) { this.attributes.set(key, value) }
  getAttribute(key) { return this.attributes.get(key) }
  click() { this.dispatchEvent(new Event('click')) }
}

function setup(t, resume, output) {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
  const elements = new Map()
  const document = Object.assign(new EventTarget(), {
    createElement: () => new Element(),
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, new Element())
      return elements.get(id)
    }
  })
  const contexts = []
  const connections = []
  class AudioContext {
    state = resume ? 'suspended' : 'running'
    currentTime = 0
    destination = {}
    resume = resume
    constructor() { contexts.push(this) }
    async close() { this.state = 'closed' }
    createMediaStreamSource(stream) {
      this.stream = stream
      return { connect: node => connections.push(node), disconnect: () => { this.disconnected = true } }
    }
    createAnalyser() {
      return { getFloatTimeDomainData: samples => samples.fill(this.amplitude ?? 0) }
    }
    createGain() {
      return {
        connect: node => connections.push(node), disconnect() {},
        gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} },
      }
    }
    createOscillator() {
      this.tone = { frequency: { setValueAtTime() {} }, connect() {}, start() {}, stop() {} }
      return this.tone
    }
  }
  const window = new EventTarget()
  for (const [name, value] of Object.entries({ window, document, AudioContext })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original)
      else delete globalThis[name]
    })
  }
  let inCall = false
  const check = createAudioCheck({ isJoiningOrInCall: () => inCall, getAudioOutput: () => output })
  const controls = name => {
    const [input, button, status] = document.getElementById(name + '-audio-check').children
    const [label, meter] = input.children
    return { button, status, label, value: () => Number(meter.getAttribute('aria-valuenow')) }
  }
  return {
    contexts, connections, window,
    preview: controls('preview'), settings: controls('settings'),
    update(audio = null, localMicrophoneOn = !!audio, screenAudio = false) { check.render({ local: { audio }, localMicrophoneOn, screenAudio }) },
    hide(hidden) {
      document.hidden = hidden
      document.dispatchEvent(new Event('visibilitychange'))
    },
    join() {
      inCall = true
      check.render()
    },
    openSettings() {
      document.getElementById('settings-dialog').open = true
      check.render()
    },
  }
}

test('missing input and repeated peaks get distinct hints without reacting to a transient', t => {
  const { update, contexts, preview } = setup(t)
  update({})
  t.mock.timers.tick(5300)
  assert.equal(preview.label.textContent, 'No sound yet. Check your mic.')
  contexts[0].amplitude = 1
  t.mock.timers.tick(65)
  assert.equal(preview.label.textContent, 'Sound detected')
  t.mock.timers.tick(500)
  assert.equal(preview.label.textContent, 'Lower your mic level')
  contexts[0].amplitude = .05
  t.mock.timers.tick(500)
  assert.equal(preview.label.textContent, 'Lower your mic level')
  t.mock.timers.tick(2500)
  assert.equal(preview.label.textContent, 'Sound detected')
  update({})
  assert.equal(preview.label.textContent, 'Speak to test')
})

test('meters only an enabled mic without routing it to output or changing media ownership', t => {
  const { update, contexts, connections, preview, hide, window } = setup(t)
  const first = Object.freeze({})
  update(first, false)
  assert.equal(preview.label.textContent, 'Microphone muted')
  assert.equal(contexts.length, 0)
  update(first)
  update(first)
  assert.equal(contexts.length, 1)
  assert.equal(contexts[0].stream, first)
  assert.equal(connections.includes(contexts[0].destination), false)
  t.mock.timers.tick(200)
  assert.equal(preview.value(), 0)
  assert.equal(preview.label.textContent, 'Speak to test')
  contexts[0].amplitude = .03
  t.mock.timers.tick(200)
  assert.ok(preview.value() > 30 && preview.value() < 75)
  assert.equal(preview.label.textContent, 'Sound detected')
  const next = Object.freeze({})
  update(next)
  assert.equal(contexts[0].disconnected, true)
  assert.equal(contexts[1].stream, next)
  assert.equal(preview.value(), 0)
  assert.equal(preview.label.textContent, 'Speak to test')
  hide(true)
  assert.equal(contexts[1].state, 'closed')
  hide(false)
  assert.equal(contexts[2].stream, next)
  update(null)
  assert.equal(contexts[2].state, 'closed')
  update(first)
  window.dispatchEvent(new Event('pagehide'))
  assert.equal(contexts[3].state, 'closed')
})

test('the chime is opt-in, independent of the mic, and stops before joining', t => {
  const { update, contexts, preview, connections, openSettings, settings, join } = setup(t)
  update()
  preview.button.click()
  preview.button.click()
  assert.equal(contexts.length, 1)
  assert.equal(contexts[0].stream, undefined)
  assert.deepEqual(connections, [contexts[0].destination])
  assert.equal(preview.status.textContent, 'Playing test sound…')
  contexts[0].tone.onended()
  assert.equal(contexts[0].state, 'closed')
  assert.equal(preview.status.textContent, '')
  update({})
  preview.button.click()
  contexts[1].amplitude = .8
  t.mock.timers.tick(300)
  assert.equal(preview.value(), 0)
  assert.equal(preview.label.textContent, 'Speak to test')
  join()
  assert.ok(contexts.every(context => context.state === 'closed'))
  openSettings()
  assert.equal(settings.button.getAttribute('aria-disabled'), 'true')
  settings.button.click()
  assert.equal(contexts.length, 4)
  assert.ok(contexts[3].stream)
  update()
  assert.equal(contexts[3].state, 'closed')
  settings.button.click()
  update()
  assert.equal(contexts.length, 5)
  assert.equal(contexts[4].stream, undefined)
  assert.equal(contexts[4].state, 'running')
  assert.deepEqual(connections.at(-1), contexts[4].destination)
  update(null, false, true)
  assert.equal(contexts[4].state, 'closed')
  settings.button.click()
  assert.equal(contexts.length, 5, 'system audio share cannot capture a test')
})

test('in-call speaker check waits for the selected output and cancels on a route change', async t => {
  const output = { selected: 'headset' }
  const { join, openSettings, settings, contexts, update } = setup(t, null, output)
  const pending = Promise.withResolvers()
  const switches = []
  AudioContext.prototype.setSinkId = async value => {
    switches.push(value)
    await pending.promise
  }
  join()
  openSettings()
  settings.button.click()
  assert.deepEqual(switches, ['headset'])
  assert.equal(contexts[0].tone, undefined)
  output.selected = 'wired'
  update()
  pending.resolve()
  await pending.promise
  await Promise.resolve()
  assert.equal(contexts[0].state, 'closed')
  assert.equal(contexts[0].tone, undefined)
  settings.button.click()
  await Promise.resolve()
  await Promise.resolve()
  assert.ok(contexts[1].tone)
  assert.deepEqual(switches, ['headset', 'wired'])
  update({})
  assert.equal(contexts[1].state, 'closed', 'unmuting stops the tone')
})

test('a delayed autoplay decision cannot start a sound after cancellation', async t => {
  const pending = Promise.withResolvers()
  const { update, contexts, preview, hide } = setup(t, () => pending.promise)
  update()
  preview.button.click()
  hide(true)
  pending.resolve()
  await pending.promise
  assert.equal(contexts[0].state, 'closed')
  assert.equal(contexts[0].tone, undefined)
})

test('a speaker test never runs on a different output after a silent routing failure', async t => {
  const { contexts, update, preview } = setup(t, null, { selected: 'headset' })
  AudioContext.prototype.setSinkId = async function () { this.sinkId = '' }
  update()
  preview.button.click()
  await Promise.resolve()
  assert.equal(contexts[0].tone, undefined)
  assert.equal(contexts[0].state, 'closed')
  assert.equal(preview.status.textContent, 'Could not play the test sound.')
})

test('restoring a page never reconnects an old meter or restarts a speaker test', t => {
  const { contexts, window, preview, update } = setup(t)
  update({})
  preview.button.click()
  window.dispatchEvent(new Event('pagehide'))
  window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted: true }))
  assert.ok(contexts.every(context => context.state === 'closed'))
  assert.equal(preview.label.textContent, 'Microphone muted')
  assert.equal(preview.status.textContent, '')
  update({})
  assert.equal(contexts.length, 3)
  assert.equal(contexts[2].state, 'running')
})

test('blocked Web Audio reports a recoverable failure and releases pending contexts', t => {
  const { update, contexts, preview } = setup(t, () => new Promise(() => {}))
  update({})
  preview.button.click()
  t.mock.timers.tick(3000)
  assert.ok(contexts.every(context => context.state === 'closed'))
  assert.equal(preview.label.textContent, 'Mic level unavailable')
  assert.equal(preview.status.textContent, 'Could not play the test sound.')
  assert.equal(preview.button.getAttribute('aria-disabled'), 'false')
})
