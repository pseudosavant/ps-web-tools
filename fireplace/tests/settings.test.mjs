import { test } from 'node:test'
import assert from 'node:assert/strict'
import { defaults, dimensions, readSettings, sceneURL, Resolution } from '../settings.js'

const address = 'https://example.org/tools/fireplace/?unrelated=1#old'
const custom = {
  scene: 'stone', look: 'cinema', mode: 'wind', duration: 90,
  intensity: 32, airflow: 94, zoom: 171, brightness: 89,
  muted: true, volume: 32, ambience: 'storm', ambientVolume: 48,
  quality: 'quality', scale: 45, auto: false, diagnostics: true, timer: 30
}

test('links restore every setting and preserve the host and tool path', () => {
  const url = sceneURL(custom, address)
  assert.deepEqual(readSettings(url), custom)
  assert.equal(url,sceneURL(readSettings(url),address))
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
  const url = sceneURL(defaults,address) + '&scene=/other&quality=potato&auto=0&scale=-5&brightness=999&airflow=NaN&zoom=Infinity'
  assert.deepEqual(readSettings(url),{...defaults, scale:25, auto:false, brightness:150})
})

test('pixel count, DPR and independent adaptive limits', () => {
  assert.deepEqual(dimensions(3840,2160,1,25),[1920,1080])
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
