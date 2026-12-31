import { test } from 'node:test'
import assert from 'node:assert/strict'
import { defaults, dimensions, readSettings, sceneURL, Resolution, FrameMeter } from '../settings.js'

const address = 'https://example.org/tools/fireplace/?unrelated=1#old'
const custom = {
  scene: 'stone', look: 'cinema', mode: 'wind', speed: '10', duration: 90,
  intensity: 32, airflow: 94, smoke: 76, zoom: 171, frameX: 29, frameY: 81, brightness: 89,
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
  assert.equal(sceneURL(defaults,address),'https://example.org/tools/fireplace/?preset=1')
})

test('URL settings take precedence over saved preferences including omitted defaults', () => {
  const local = Object.getOwnPropertyDescriptor(globalThis,'localStorage')
  Object.defineProperty(globalThis,'localStorage',{configurable:true,get: () => ({getItem: () => JSON.stringify(custom)})})
  try {
    assert.deepEqual(readSettings(address),custom)
    assert.deepEqual(readSettings(address + '&scene=brick'),custom)
    assert.deepEqual(readSettings(sceneURL(defaults,address)),defaults)
    const mixed = { ...defaults, zoom: 149, ambience: 'rain' }
    assert.deepEqual(readSettings(sceneURL(mixed,address)),mixed)
  } finally {
    if (local) Object.defineProperty(globalThis,'localStorage',local)
    else delete globalThis.localStorage
  }
})

test('unknown choices and nonfinite numbers are ignored and ranges are clamped', () => {
  const url = sceneURL(defaults,address) + '&scene=/other&quality=potato&output=quad&speed=5&auto=0&scale=-5&brightness=999&airflow=NaN&zoom=Infinity'
  assert.deepEqual(readSettings(url),{...defaults, scale:25, auto:false, brightness:150})
})

test('the fire starts at full intensity with a gentle draft and medium smoke', () => {
  assert.equal(defaults.intensity,100)
  assert.equal(defaults.airflow,5)
  assert.equal(defaults.smoke,50)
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
