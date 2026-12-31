import test from 'node:test'
import assert from 'node:assert/strict'
import { Fire } from '../simulation.js'
import { defaults } from '../settings.js'

// Capture the processor as a browser worklet host would. No output device
// or real-time clock is required to exercise the mix and silence.
let Processor
globalThis.AudioWorkletProcessor = class { port = {} }
globalThis.registerProcessor = (name, Class) => {
  assert.equal(name,'hearth')
  Processor = Class
}
const { HearthAudio } = await import('../audio.js')

function worklet(rate, channels = 2) {
  globalThis.sampleRate = rate
  const unit = new Processor({outputChannelCount: [channels]})
  const output = Array.from({length: channels}, () => new Float32Array(128))
  const send = data => unit.port.onmessage({data})
  function render() {
    assert.equal(unit.process([], [output]),true)
    return output
  }
  const silent = () => render().every(samples => samples.every(value => value === 0))
  return {send,render,silent,synth:unit.synth}
}

function seeded(seed) {
  return () => {
    seed = (Math.imul(1664525,seed) + 1013904223) >>> 0
    return seed / 4294967296
  }
}

test('5.1 keeps the fire in front, wraps the weather around it and reserves LFE for thunder', t => {
  const original = Math.random
  t.after(() => { Math.random = original })
  Math.random = seeded(10)
  const {send,render,silent} = worklet(48000,6)
  const mix = {fire: .94, coals: .82, air: .55, boost: .26, gain: 1, env: 1, master: 1}
  assert.ok(silent())
  for (const ambience of ['off','quiet','wind','rain','storm']) {
    send({...mix,ambience,gain: ambience === 'off' ? 1 : 0})
    const power = [0,0,0,0,0,0]
    let frontRear = 0, rearSides = 0
    // The first thunderclap can take up to nine seconds.
    const blocks = ambience === 'storm' ? 3750 : 375
    for (let block = 0; block < blocks; block++) {
      const output = render()
      for (let i = 0; i < 128; i++) {
        for (let ch = 0; ch < 6; ch++) power[ch] += output[ch][i] ** 2
        frontRear += output[0][i] * output[4][i]
        rearSides += output[4][i] * output[5][i]
      }
    }
    assert.ok(power.every(n => Number.isFinite(n) && n <= blocks * 128))
    assert.ok(power.slice(0,3).every(n => n > 0))
    assert.equal(power[3] > 0,ambience === 'storm')
    if (ambience === 'off') {
      assert.deepEqual(power.slice(4),[0,0])
    } else {
      // The surrounds should carry distinct weather, even with the fire muted.
      assert.ok(Math.abs(frontRear) < .3 * Math.sqrt(power[0] * power[4]))
      assert.ok(Math.abs(rearSides) < .3 * Math.sqrt(power[4] * power[5]))
      const ratio = Math.sqrt((power[4] + power[5]) / (power[0] + power[1]))
      assert.ok(ratio > .8 && ratio < 1.3,ambience + ' surround level ' + ratio)
    }
    send({...mix,ambience,master: 0})
    for (let i = 0; i < 100; i++) render()
    assert.ok(silent())
  }
})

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
    Math.random = seeded(2)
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

test('a spent quiet fire idles until a log is tossed or the fire restarts', () => {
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
      const flight = fire.logs.find(log => log.drop).flight
      for (let i = 0; i < flight*48000/128; i++) render()
      fire.update(flight,settings)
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

test('output negotiation requests 5.1 only when supported and retries stereo on rejection', async t => {
  const previous = globalThis.AudioWorkletNode
  t.after(() => {
    if (previous === undefined) delete globalThis.AudioWorkletNode
    else globalThis.AudioWorkletNode = previous
  })
  globalThis.AudioWorkletNode = class {
    port = {postMessage: message => this.messages.push(message)}
    messages = []
    constructor(ctx,name,options) {
      assert.equal(name,'hearth')
      this.channels = options.outputChannelCount[0]
      ctx.attempts.push(this.channels)
    }
    connect(dest) {
      if (dest.reject === 'source' && this.channels === 6) throw Error('Stereo source required')
    }
  }
  for (const [max, reject, expected] of [
    [undefined,null,2], [2,null,2], [4,null,2], [6,null,6], [8,null,6],
    [6,'throw',2], [6,'ignore',2], [6,'source',2]
  ]) {
    const audio = new HearthAudio()
    let count = 2, writes = 0
    const destination = {
      maxChannelCount: max, reject,
      get channelCount() { return count },
      set channelCount(value) {
        writes++
        if (reject === 'throw') throw Error('Stereo only')
        if (reject !== 'ignore') count = value
      }
    }
    const ctx = {destination, attempts: [], audioWorklet: {async addModule() {}}}
    audio.ctx = ctx
    assert.equal(audio.channels,0)
    await audio.connect(ctx)
    assert.equal(audio.channels,expected)
    assert.equal(count,expected)
    assert.equal(writes > 0,max >= 6)
    assert.deepEqual(ctx.attempts,reject === 'source' ? [6,2] : [max >= 6 ? 6 : 2])
    if (max >= 6 && reject && reject !== 'source') {
      assert.deepEqual(audio.node.messages,[{type: 'output',channels: 2}])
    }
    ctx.state = 'closed'
    assert.equal(audio.channels,0)
  }
})

test('switching stereo and surround preserves the live storm and retries a refused layout', () => {
  const {send,render,synth} = worklet(48000,6)
  const audio = new HearthAudio()
  const destination = {channelCount: 6, maxChannelCount: 6}
  audio.ctx = {state: 'running',currentTime: 0,destination}
  audio.node = {}
  audio.sourceChannels = audio.outputChannels = 6
  audio.send = send
  const state = {fire: .8, coals: .4, air: .5, boost: 0, remaining: 1}
  const settings = {...defaults, ambience:'storm', output:'auto'}
  audio.update(state,settings)
  for (let i = 0; i < 100; i++) render()
  const nextThunder = synth.thunderIn
  assert.ok(nextThunder > 0)
  settings.output = 'stereo'
  audio.update(state,settings)
  assert.equal(audio.channels,2)
  assert.equal(destination.channelCount,2)
  assert.equal(audio.testSurround(),false)
  for (let i = 0; i < 100; i++) render()
  const stereo = render()
  assert.ok(stereo.slice(0,2).every(channel => channel.some(x => x !== 0)))
  assert.ok(stereo.slice(2).every(channel => channel.every(x => x === 0)))
  destination.maxChannelCount = 2
  settings.output = 'auto'
  audio.update(state,settings)
  assert.equal(audio.channels,2)
  destination.maxChannelCount = 6
  settings.output = 'surround'
  audio.update(state,settings)
  assert.equal(audio.channels,6)
  assert.equal(destination.channelCount,6)
  for (let i = 0; i < 100; i++) render()
  assert.ok(render().slice(4).every(channel => channel.some(x => x !== 0)))
  assert.ok(Math.abs(nextThunder - synth.thunderIn - .54) < .01)
})

test('the speaker check isolates left then right at limited levels and restores the live mix', t => {
  const original = Math.random
  t.after(() => { Math.random = original })
  Math.random = seeded(10)
  const {send,render,synth} = worklet(48000,6)
  send({fire: .8, coals: .4, air: .5, boost: 0, gain: 1, env: 1, master: 1, ambience: 'storm'})
  for (let i = 0; i < 100; i++) render()
  const before = synth.thunderIn
  send({type:'test',level:1})
  // At 48 kHz each 1.6 second interval is exactly 600 render blocks.
  for (const side of [4,5]) {
    let energy = 0, peak = 0
    for (let block = 0; block < 600; block++) {
      const output = render()
      if (block < 40 || block >= 560) continue
      for (const [channel,samples] of output.entries()) {
        if (channel !== side) assert.ok(samples.every(x => x === 0))
        else for (const x of samples) {
          energy += x * x
          peak = Math.max(peak,Math.abs(x))
        }
      }
    }
    assert.ok(peak <= .081 && energy > 1)
  }
  assert.ok(before - synth.thunderIn > 3.19 || synth.thunderIn > 15)
  assert.ok(render().slice(0,3).every(channel => channel.some(x => x !== 0)))
})

test('a requested check in a quiet room can be faded out early or stopped for mute', () => {
  const {send,render,silent} = worklet(44100,6)
  for (const immediate of [false,true]) {
    send({type:'test',level:.6})
    for (let i = 0; i < 80; i++) render()
    assert.equal(silent(),false)
    send({type:'test',level:0,immediate})
    if (!immediate) {
      assert.equal(silent(),false)
      for (let i = 0; i < 28; i++) render()
    }
    assert.ok(silent())
  }
})

test('without a worklet the callback still renders all negotiated channels', async () => {
  for (const channels of [2,6]) {
    const audio = new HearthAudio()
    audio.ctx = {
      sampleRate: 44100, destination: {maxChannelCount: channels, channelCount: 2},
      createScriptProcessor(size,inputs,outputs) {
        assert.equal(outputs,channels)
        return {connect() {}}
      }
    }
    await audio.connect(audio.ctx)
    audio.send({fire: .8, coals: .4, air: .5, boost: 0, gain: 1, env: 1, master: 1, ambience: 'rain'})
    const buffers = Array.from({length: channels}, () => new Float32Array(2048).fill(NaN))
    audio.node.onaudioprocess({outputBuffer: {getChannelData: n => buffers[n]}})
    for (const [n,buffer] of buffers.entries()) {
      assert.ok(buffer.every(Number.isFinite))
      assert.equal(buffer.some(x => x !== 0),n !== 3)
    }
  }
})

test('starting in stereo keeps the same source and only runs a speaker check on request', async () => {
  const audio = new HearthAudio()
  const state = {fire: .8, coals: .4, air: .5, boost: 0, paused: true}
  const settings = {...defaults, output:'stereo'}
  const ctx = {
    state:'running', currentTime:0, sampleRate:44100,
    destination:{maxChannelCount:8,channelCount:2},
    createScriptProcessor() { return {connect() {}} }
  }
  audio.update(state,settings)
  audio.ctx = ctx
  await audio.connect(ctx)
  const source = audio.node
  assert.equal(audio.channels,2)
  assert.equal(audio.testSurround(),false)
  settings.output = 'surround'
  audio.update(state,settings)
  assert.equal(audio.channels,6)
  assert.equal(audio.node,source)
  assert.equal(audio.testing,'')
  assert.equal(audio.testSurround(),true)
  assert.equal(audio.testing,'left')
  ctx.currentTime = 1.7
  assert.equal(audio.testing,'right')
  ctx.currentTime = 3.3
  assert.equal(audio.testing,'')
  assert.equal(audio.testSurround(),true)
  audio.stopTest()
  assert.equal(audio.testing,'')
  assert.equal(audio.testSurround(),true)
  settings.muted = true
  audio.update(state,settings)
  assert.equal(audio.testing,'')
  assert.equal(audio.testSurround(),false)
  settings.muted = false
  settings.volume = settings.ambientVolume = 0
  assert.equal(audio.testSurround(),false)
  settings.ambientVolume = 60
  assert.equal(audio.testSurround(),true)
  settings.output = 'stereo'
  audio.update(state,settings)
  assert.equal(audio.testing,'')
  assert.equal(audio.channels,2)
  settings.output = 'auto'
  audio.update(state,settings)
  assert.equal(audio.testSurround(),true)
  audio.suspend()
  assert.equal(audio.testing,'')
})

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
