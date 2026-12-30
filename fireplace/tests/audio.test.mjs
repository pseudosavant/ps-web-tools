import test from 'node:test'
import assert from 'node:assert/strict'

// Capture the processor as a browser worklet host would. No output device
// or real-time clock is required to exercise stereo rendering and silence.
let Processor
globalThis.AudioWorkletProcessor = class { port = {} }
globalThis.registerProcessor = (name, Class) => {
  assert.equal(name,'hearth')
  Processor = Class
}
await import('../audio.js')

for (const rate of [44100,48000]) {
  test('worklet produces finite stereo and fades to silence at ' + rate + ' Hz', () => {
    globalThis.sampleRate = rate
    const unit = new Processor()
    const stereo = [new Float32Array(128),new Float32Array(128)]
    const send = data => unit.port.onmessage({data})
    function render() {
      assert.equal(unit.process([], [stereo]),true)
      return stereo
    }
    const silent = () => render().every(samples => samples.every(value => value === 0))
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
