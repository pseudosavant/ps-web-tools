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

test('switching from an initial stereo mix to 5.1 and back keeps the same source', async () => {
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
  settings.output = 'surround'
  audio.update(state,settings)
  assert.equal(audio.channels,6)
  assert.equal(audio.node,source)
  settings.output = 'stereo'
  audio.update(state,settings)
  assert.equal(audio.channels,2)
  assert.equal(audio.node,source)
  settings.output = 'auto'
  audio.update(state,settings)
  assert.equal(audio.channels,6)
  assert.equal(audio.node,source)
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

test('forest calls, stream and open-air reflections follow the active scene', t => {
  const original = Math.random
  t.after(()=>{ Math.random = original })
  Math.random = seeded(77)
  for (const channels of [2,6]) {
    const {send,render,synth} = worklet(48000,channels)
    const mix = {fire:0,coals:0,air:0,boost:0,gain:0,env:.8,master:1,ambience:'quiet'}
    send({...mix,outdoors:true})
    for (let i=0;i<40;i++) render()
    // Bring the owl into the same short sample as the crickets.
    synth.calls[2].wait = .45
    const energy = Array(channels).fill(0)
    let hoot = false, chirp = false
    for (let i=0;i<900;i++) {
      const block = render()
      hoot ||= synth.calls[2].amp > .001
      chirp ||= synth.calls[0].amp > .001 || synth.calls[1].amp > .001
      for (let j=0;j<channels;j++) {
        for (const sample of block[j]) energy[j] += sample*sample
      }
    }
    assert.ok(hoot && chirp)
    assert.ok(energy.every((v,i)=>Number.isFinite(v) && (i===3 ? v===0 : v>0)))
    const open = synth.reflection
    send(mix)
    for (let i=0;i<2500;i++) render()
    assert.equal(synth.calls,null)
    assert.ok(synth.reflection>open)
  }
})
