import { test } from 'node:test'
import assert from 'node:assert/strict'
import { defaults, dimensions, readSettings, saveSettings, sceneURL, Resolution, FrameMeter } from '../settings.js'

const bare = 'https://example.org/tools/fireplace/'
const address = bare + '?unrelated=1#old'
const custom = {
  scene: 'stone', look: 'cinema', mode: 'wind', speed: '10', duration: 90,
  intensity: 32, airflow: 94, smoke: 76, distortion: 83, zoom: 171, frameX: 29, frameY: 81, brightness: 89, mouse: true,
  muted: true, volume: 32, output: 'surround', ambience: 'storm', ambientVolume: 48,
  quality: 'quality', scale: 45, auto: false, aa: 'off', diagnostics: true, timer: 30
}

test('links restore every setting and preserve the host and tool path', () => {
  const url = sceneURL(custom, address)
  assert.equal(defaults.speed, '1')
  assert.equal(defaults.output, 'auto')
  assert.equal(readSettings(sceneURL({...defaults,output:'stereo'},address)).output, 'stereo')
  assert.equal(defaults.aa, 'auto')
  assert.equal(new URL(url).searchParams.get('aa'), 'off')
  assert.equal(new URL(url).searchParams.get('speed'), '10')
  assert.deepEqual(readSettings(url), custom)
  assert.equal(url,sceneURL(readSettings(url),address))
  for (const entry of ['drop','toss']) {
    const saved = url + '&entry=' + entry
    assert.deepEqual(readSettings(saved), custom)
    assert.equal(sceneURL(readSettings(saved),saved),url)
  }
  assert.equal(defaults.scene,'evergreen')
  assert.equal(sceneURL(defaults,address),bare+'?preset=1&scene=evergreen')
  assert.equal(sceneURL({...defaults,scene:'brick'},address),bare+'?preset=1')
})

function useStorage(t,storage) {
  const local = Object.getOwnPropertyDescriptor(globalThis,'localStorage')
  Object.defineProperty(globalThis,'localStorage',{configurable:true,value:storage})
  t.after(() => {
    if (local) Object.defineProperty(globalThis,'localStorage',local)
    else delete globalThis.localStorage
  })
}

test('plain visits remember the last linked or edited scene without restarting a timer', t => {
  const stored = new Map()
  useStorage(t, {
    setItem: (key,value) => stored.set(key,value),
    getItem: key => stored.get(key) ?? null
  })
  assert.deepEqual(readSettings(bare),defaults)
  const linked = readSettings(sceneURL(custom,address))
  saveSettings(linked)
  assert.equal(linked.timer,30)
  const local = {...custom,timer:0}
  assert.deepEqual(readSettings(bare),local)
  const edit = {...local, zoom:162, ambience:'rain'}
  saveSettings(edit)
  assert.deepEqual(readSettings(bare),edit)
  const next = readSettings(bare + '?preset=1&scene=steel')
  assert.deepEqual(next,{...defaults,scene:'steel'})
  saveSettings(next)
  assert.deepEqual(readSettings(bare),next)
  saveSettings(readSettings(bare + '?preset=1'))
  assert.deepEqual(readSettings(bare),{...defaults,scene:'brick'})
})

test('valid partial overrides win while omitted and invalid fields keep saved preferences', t => {
  useStorage(t,{getItem: () => JSON.stringify(custom)})
  const local = {...custom,timer:0}
  assert.deepEqual(readSettings(address),local)
  const url = bare + '?scene=brick&zoom=162&volume=0&muted=false&auto=1&timer=15'
  assert.deepEqual(readSettings(url),{...local,scene:'brick',zoom:162,volume:0,muted:false,auto:true,timer:15})
  assert.deepEqual(readSettings(bare + '?preset=bad&quality=unknown&auto=&zoom=NaN&scale=+'),local)
  assert.deepEqual(readSettings(sceneURL(defaults,address)),defaults)
})

test('invalid or blocked storage leaves the URL usable', t => {
  let raw = '{'
  const denied = () => { throw Error('Storage unavailable') }
  const storage = {getItem: () => raw, setItem: denied}
  useStorage(t,storage)
  const url = bare + '?zoom=162'
  assert.deepEqual(readSettings(url),{...defaults,zoom:162})
  raw = JSON.stringify({scene:'steel',muted:[true],volume:false,quality:'bad',brightness:{},timer:99})
  assert.deepEqual(readSettings(url),{...defaults,zoom:162,scene:'steel'})
  storage.getItem = denied
  assert.doesNotThrow(() => saveSettings(custom))
  assert.deepEqual(readSettings(url),{...defaults,zoom:162})
  assert.deepEqual(readSettings(sceneURL(custom,address)),custom)
})

test('unknown choices and nonfinite numbers are ignored and ranges are clamped', () => {
  const url = sceneURL(defaults,address) + '&scene=/other&quality=potato&output=quad&speed=5&auto=0&scale=-5&brightness=999&airflow=NaN&zoom=Infinity'
  assert.deepEqual(readSettings(url),{...defaults, scale:25, auto:false, brightness:150})
})

test('the full preset restores the quieter fire without discarding saved preferences', t => {
  const previous = {...defaults,intensity:100,distortion:50,volume:65,ambientVolume:23}
  useStorage(t,{getItem: () => JSON.stringify(previous)})
  const expected = {...defaults,scene:'brick',mode:'endless',speed:'1',intensity:40,airflow:5,smoke:50,distortion:10,
    volume:20,ambientVolume:5,output:'auto',quality:'balanced',auto:true,scale:100,aa:'auto',diagnostics:false}
  assert.deepEqual(readSettings(bare+'?preset=1'),expected)
  assert.deepEqual(readSettings(bare),previous)
  assert.deepEqual(readSettings(sceneURL(previous,address)),previous)
  for (const look of ['cel','noir','flame-noir']) {
    const settings = {...expected,look}
    assert.deepEqual(readSettings(sceneURL(settings,address)),settings)
  }
})

test('smoke and distortion clamp and can be disabled independently', () => {
  assert.equal(readSettings(bare+'?distortion=111').distortion,100)
  assert.equal(readSettings(bare+'?distortion=-1').distortion,0)
  const clear = {...defaults,distortion:0,smoke:98}
  assert.deepEqual(readSettings(sceneURL(clear,address)),clear)
  const view = {...defaults,smoke:0,airflow:0}
  assert.deepEqual(readSettings(sceneURL(view,address)),view)
  assert.equal(readSettings('https://example.org/?smoke=137').smoke,100)
  assert.equal(readSettings('https://example.org/?smoke=-22').smoke,0)
  assert.deepEqual(dimensions(1920,1080,2,100,2048),[2048,1152])
})

test('pixel count, DPR and independent adaptive limits', () => {
  assert.deepEqual(dimensions(3840,2160,1,25),[1920,1080])
  assert.deepEqual(dimensions(1920,1080,1,25),[960,540])
  assert.deepEqual(dimensions(1920,1080,2,100),[3840,2160])
  const controller = new Resolution({ ...defaults, scale: 75 })
  for (let i = 0; i < 15; i++) controller.sample(12)
  assert.equal(controller.scale,25)
  for (let i = 0; i < 130; i++) controller.sample(60)
  assert.equal(controller.scale,75)
  controller.settings.auto = false
  for (let i = 0; i < 12; i++) controller.sample(12)
  assert.equal(controller.scale,75)
})

test('Auto spends smoothing before pixels and leaves saved settings alone', () => {
  for (const smoothing of ['fxaa','4× MSAA']) {
    for (const auto of [true,false]) {
      const r = new Resolution({...defaults,auto})
      for (const fps of [20,60,31,60,40]) assert.equal(r.sample(fps,smoothing),false)
      assert.ok(r.sample(40,smoothing))
      assert.ok(r.aaLimited)
      assert.equal(r.scale,100)
      assert.equal(r.settings.aa,'auto')
      assert.equal(r.sample(24,'off'),false)
      for (let i=0; i<90; i++) assert.equal(r.sample(60,'off'),false)
      assert.ok(r.aaLimited)
      assert.equal(r.sample(30,'off'),auto)
      assert.equal(r.scale < 100,auto)
      r.reset()
      assert.equal(r.aaLimited,false)
    }
  }
})

test('forced smoothing never yields to adaptive resolution', () => {
  for (const aa of ['fxaa','msaa']) {
    const r = new Resolution({...defaults,aa})
    for (let i=0; i<4; i++) r.sample(40,aa)
    assert.equal(r.aaLimited,false)
    assert.ok(r.scale < 100)
  }
})

test('adaptive sizing tolerates a single hitch and backs off after a failed increase', () => {
  const r = new Resolution({...defaults})
  const run = (seconds,fps) => {
    for (let i=0; i<seconds; i++) r.sample(fps)
  }
  run(4,60)
  run(1,42)
  run(3,60)
  assert.equal(r.scale,100)
  run(1,30)
  const stable = r.scale
  assert.ok(stable <= 53)
  run(10,60)
  assert.ok(r.scale > stable)
  run(3,43)
  assert.equal(r.scale,stable)
  run(40,60)
  assert.equal(r.scale,stable)
  run(6,60)
  assert.ok(r.scale > stable)
  r.reset()
  assert.equal(r.scale,100)
  run(5,51)
  assert.ok(r.scale < 100)
})

test('a fixed TV refresh cap does not leave the picture permanently blurred', () => {
  for (const fps of [30,40,50]) {
    const r = new Resolution({...defaults,scale:90})
    let changes = 0
    for (let i = 0; i < 120; i++) changes += +r.sample(fps + .3 * Math.sin(i))
    assert.equal(r.scale,90)
    assert.equal(changes,3)
    r.sample(21)
    assert.ok(r.scale < 90)
  }
})

test('when smaller targets improve fps, adaptive resolution retains the improvement', () => {
  const r = new Resolution({...defaults})
  for (let i = 0; i < 30; i++) r.sample(r.scale === 100 ? 35 : 50)
  assert.ok(r.scale <= 60)
})

test('a single pause stays in reported fps without cutting resolution', () => {
  const meter = new FrameMeter()
  const r = new Resolution({...defaults})
  r.sample(60)
  function pause() {
    for (let i=0; i<24; i++) meter.sample(1/60)
    assert.ok(meter.sample(.61))
    assert.equal(Math.round(meter.fps),25)
    assert.equal(meter.p95.toFixed(1),'16.7')
    assert.ok(meter.stall)
    return r.sample(meter.fps,'off',meter.stall)
  }
  assert.equal(pause(),false)
  assert.equal(r.scale,100)
  assert.ok(pause())
  assert.ok(r.scale < 100)
  meter.reset()
  assert.equal(meter.stall,false)
})

test('a slow baseline or multiple stalls still count against Auto', () => {
  const meter = new FrameMeter()
  const r = new Resolution({...defaults})
  r.sample(60)
  for (let i=0; i<20; i++) meter.sample(1/40)
  assert.ok(meter.sample(.55))
  assert.equal(meter.stall,false)
  assert.equal(r.sample(meter.fps,'fxaa',meter.stall),false)
  meter.sample(.4)
  assert.ok(meter.sample(.6))
  assert.equal(meter.stall,false)
  assert.ok(r.sample(meter.fps,'fxaa',meter.stall))
  assert.ok(r.aaLimited)
  assert.equal(r.scale,100)
})

test('the frame time percentile reveals stutter and resets across a pause', () => {
  const meter = new FrameMeter()
  for (let i = 0; i < 54; i++) assert.equal(meter.sample(1/60),false)
  for (let i = 0; i < 3; i++) meter.sample(.034)
  assert.equal(Math.round(meter.fps),57)
  assert.equal(meter.p95,34)
  meter.reset()
  assert.equal(meter.fps,0)
  for (let i = 0; i < 60; i++) meter.sample(1/60)
  assert.equal(Math.round(meter.fps),60)
  assert.equal(meter.p95.toFixed(1),'16.7')
})
