import test from 'node:test'
import assert from 'node:assert/strict'
import { Fire } from '../simulation.js'
import { defaults } from '../settings.js'

// Capture the processor as a browser worklet host would. No output device
// or real-time clock is required to exercise stereo rendering and silence.
let Processor
globalThis.AudioWorkletProcessor = class { port = {} }
globalThis.registerProcessor = (name, Class) => {
  assert.equal(name,'hearth')
  Processor = Class
}
const { HearthAudio } = await import('../audio.js')

function worklet(rate) {
  globalThis.sampleRate = rate
  const unit = new Processor()
  const stereo = [new Float32Array(128),new Float32Array(128)]
  const send = data => unit.port.onmessage({data})
  function render() {
    assert.equal(unit.process([], [stereo]),true)
    return stereo
  }
  const silent = () => render().every(samples => samples.every(value => value === 0))
  return {send,render,silent}
}

for (const rate of [44100,48000]) {
  test('worklet produces finite stereo and fades to silence at ' + rate + ' Hz', () => {
    const {send,render,silent} = worklet(rate)
    const mix = {fire: .94, coals: .82, air: .55, boost: .26, gain: .8, env: .35, master: 1}
    assert.ok(silent())
    for (const ambience of ['quiet','wind','rain','storm','off']) {
      send({...mix,ambience})
      for (const type of ['pop','stoke','log','collapse','restart']) send({type,strength: .82,pan: .42})
      let peak = 0, side = 0
      for (let block = 0; block < 160; block++) {
        const [l,r] = render()
        for (let i = 0; i < l.length; i++) {
          peak = Math.max(peak,Math.abs(l[i]),Math.abs(r[i]))
          side += Math.abs(l[i] - r[i])
        }
      }
      assert.ok(peak > .001 && peak <= 1)
      assert.ok(side > 0)
    }
    send({...mix,master: 0})
    for (let i = 0; i < 100; i++) render()
    assert.ok(silent())
    send({...mix,ambience:'rain'})
    assert.equal(silent(),false)
  })
}

test('fire volume controls delayed stoke crackles and leaves raindrops alone', t => {
  const original = Math.random
  t.after(() => { Math.random = original })
  function measure(gain, rain = false) {
    let seed = 2
    Math.random = () => {
      seed = (Math.imul(1664525,seed) + 1013904223) >>> 0
      return seed / 4294967296
    }
    const {send,render} = worklet(48000)
    const mix = {fire: rain ? 0 : .95, coals: rain ? 0 : .8, air: .55, boost: 0,
      gain: 1, env: 1, master: 1, ambience: rain ? 'rain' : 'off'}
    send(mix)
    for (let i = 0; i < 188; i++) render()
    if (!rain) send({type: 'stoke', strength: 1, pan: 0})
    send({...mix,gain})
    // Listen from 300 to 600 ms after changing the slider. The fade has
    // settled but the last cracks in the burst are still due.
    for (let i = 0; i < 113; i++) render()
    let peak = 0, energy = 0
    for (let i = 0; i < 113; i++) {
      for (const channel of render()) for (const sample of channel) {
        peak = Math.max(peak,Math.abs(sample))
        energy += sample * sample
      }
    }
    return {peak,energy}
  }
  assert.ok(measure(1).peak > .01)
  assert.ok(measure(0).peak < .001)
  const rain = measure(1,true)
  assert.ok(rain.peak > .01)
  assert.deepEqual(measure(0,true),rain)
})

test('muting clears old rain, crackles and reflections before a changed mix resumes', () => {
  const {send,render,silent} = worklet(48000)
  const rain = {fire: 1, coals: .8, air: .5, boost: 0, gain: 1, env: 1, ambience: 'rain', master: 1}
  for (const changes of [{gain: 0, ambience: 'off'}, {gain: 0, env: 0}, {fire: 0, coals: 0, ambience: 'off'}]) {
    send(rain)
    for (let i = 0; i < 400; i++) render()
    assert.equal(silent(),false)
    send({type: 'stoke', strength: 1, pan: .2})
    send({...rain,master: 0})
    for (let i = 0; i < 100; i++) render()
    assert.ok(silent())
    send({...rain,...changes})
    for (let i = 0; i < 400; i++) assert.ok(silent())
  }
})

function connectedHearth() {
  const {send,render,silent} = worklet(48000)
  const messages = []
  const audio = new HearthAudio()
  audio.node = {}
  audio.ctx = {state: 'running', currentTime: 0}
  audio.send = message => {
    messages.push(message)
    send(message)
  }
  const fire = new Fire((...event) => audio.event(...event))
  fire.paused = false
  return {audio,fire,messages,render,silent}
}

test('a spent quiet fire idles until a log starts falling or the fire restarts', () => {
  const settings = {...defaults, mode: 'wind', duration: 5, ambience: 'off'}
  for (const action of ['addLog','restart']) {
    const {audio,fire,messages,render,silent} = connectedHearth()
    fire.update(300,settings)
    audio.update(fire,settings)
    assert.equal(messages[0].master,0)
    audio.ctx.currentTime = 60
    audio.update(fire,settings)
    assert.equal(messages.length,1)
    assert.ok(silent())
    fire[action]()
    audio.update(fire,settings)
    assert.equal(messages[1].master,1)
    if (action === 'addLog') {
      for (let i = 0; i < 206; i++) render()
      fire.update(.55,settings)
    }
    assert.equal(messages[2].type,action === 'addLog' ? 'log' : 'restart')
    for (let i = 0; i < 6; i++) render()
    assert.equal(silent(),false)
  }
})

test('zero levels idle the mixer and either slider wakes it immediately', () => {
  const {audio,fire,messages,render,silent} = connectedHearth()
  const settings = {...defaults, volume: 0, ambientVolume: 0, ambience: 'rain'}
  audio.update(fire,settings)
  fire.stoke()
  assert.equal(messages.length,1)
  assert.equal(messages[0].master,0)
  settings.ambientVolume = 50
  audio.update(fire,settings)
  assert.equal(messages[1].master,1)
  assert.equal(silent(),false)
  settings.ambience = 'off'
  audio.update(fire,settings)
  assert.equal(messages[2].master,0)
  for (let i = 0; i < 100; i++) render()
  assert.ok(silent())
  settings.volume = 80
  audio.update(fire,settings)
  fire.stoke()
  assert.equal(messages[3].master,1)
  assert.equal(messages[4].type,'stoke')
  assert.equal(silent(),false)
})

function mockContext(t, Context) {
  const previous = globalThis.window
  globalThis.window = {AudioContext: Context}
  t.after(() => {
    if (previous === undefined) delete globalThis.window
    else globalThis.window = previous
  })
  return new HearthAudio()
}

test('a failed graph and a closed context can both be replaced on the next gesture', async t => {
  const contexts = []
  const audio = mockContext(t, class {
    sampleRate = 48000
    constructor() { contexts.push(this) }
    createScriptProcessor() {
      if (contexts.length === 1) throw Error('Audio device unavailable')
      return {connect() {}}
    }
    async resume() { this.state = 'running' }
    async close() { this.state = 'closed' }
  })
  assert.equal(await audio.unlock(),false)
  assert.equal(contexts[0].state,'closed')
  assert.equal(await audio.unlock(),true)
  assert.equal(contexts.length,2)
  await contexts[1].close()
  assert.equal(audio.active,false)
  assert.equal(await audio.unlock(),true)
  assert.equal(contexts.length,3)
})

test('a blocked resume retries the same graph on a trusted gesture', async t => {
  let blocked = true, graphs = 0
  const audio = mockContext(t, class {
    sampleRate = 48000
    createScriptProcessor() {
      graphs++
      return {connect() {}}
    }
    async resume() {
      if (blocked) throw Error('User activation required')
      this.state = 'running'
    }
  })
  assert.equal(await audio.unlock(),false)
  blocked = false
  assert.equal(await audio.unlock(),true)
  assert.equal(graphs,1)
})
