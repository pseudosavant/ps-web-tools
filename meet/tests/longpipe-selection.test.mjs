import assert from 'node:assert/strict'
import test from 'node:test'
import { clearRenderers, preferredRenderer, rememberRenderer } from '../longpipe-selection.js'

function replace(t, name, value) {
  const before = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { value, configurable: true })
  t.after(() => before ? Object.defineProperty(globalThis, name, before) : delete globalThis[name])
}

test('save only the winner for each effect and clear it with meeting data', t => {
  const stored = new Map()
  replace(t, 'localStorage', {
    setItem: (key, value) => stored.set(key, value), getItem: key => stored.get(key),
    removeItem: key => stored.delete(key)
  })
  assert.equal(preferredRenderer('blur'), 'webgl')
  rememberRenderer('blur', 'webgpu')
  assert.equal(preferredRenderer('blur'), 'webgpu')
  assert.equal(preferredRenderer('replace'), 'webgl')
  assert.deepEqual([...stored.values()], ['webgpu'])
  rememberRenderer('replace', 'webgpu')
  rememberRenderer('blur', 'webgl')
  assert.equal(preferredRenderer('blur'), 'webgl')
  assert.equal(preferredRenderer('replace'), 'webgpu')
  clearRenderers()
  assert.equal(stored.size, 0)
  assert.equal(preferredRenderer('replace'), 'webgl')
})

test('a packed desktop chooses WebGPU without racing two renderers or storing timings', t => {
  const stored = new Map()
  replace(t, 'localStorage', {
    getItem: key => stored.get(key), setItem: (key,value) => stored.set(key,value),
    removeItem: key => stored.delete(key)
  })
  const both = { webgl: true, webgpu: true }
  const packed = { ...both, packedXL: true }
  assert.equal(preferredRenderer('off', packed, false), 'webgpu')
  assert.equal(preferredRenderer('off', packed, true), 'webgl')
  assert.equal(preferredRenderer('off', { webgpu: true }, true), 'webgpu')
  assert.equal(preferredRenderer('off', { webgl: true }, false), 'webgl')
  assert.equal(preferredRenderer('blur', both, false), 'webgl')
  assert.equal(preferredRenderer('blur', packed, false), 'webgpu')
  assert.equal(preferredRenderer('blur', packed, true), 'webgl')
  assert.equal(preferredRenderer('replace', { webgpu: true }, true), 'webgpu')
  assert.equal(stored.size, 0)
  rememberRenderer('blur','webgl')
  assert.equal(preferredRenderer('blur', packed, false), 'webgl')
  assert.equal(preferredRenderer('replace', packed, false), 'webgpu')
  clearRenderers()
  assert.equal(preferredRenderer('blur', packed, false), 'webgpu')
})
