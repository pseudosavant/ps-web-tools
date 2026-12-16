import assert from 'node:assert/strict'
import test from 'node:test'
import { chooseRenderer, clearRenderers, compareRenderers, preferredRenderer, rememberRenderer } from '../longpipe-selection.js'

test('WebGPU must improve typical frame times consistently without creating long pauses', () => {
  const steady = Array(12).fill(20)
  assert.equal(chooseRenderer(steady, Array(12).fill(16)), 'webgpu')
  assert.equal(chooseRenderer(steady, Array(12).fill(18)), 'webgl')
  assert.equal(chooseRenderer(steady, [...Array(8).fill(12), ...Array(4).fill(21)]), 'webgl')
  assert.equal(chooseRenderer(steady, [...Array(10).fill(12), 90, 100]), 'webgl')
  assert.equal(chooseRenderer(Array(12).fill(3), Array(12).fill(2.3)), 'webgl')
  for (const bad of [[], [1], steady.slice(1), steady.with(0, NaN), steady.with(0, 0)]) {
    assert.equal(chooseRenderer(steady, bad), 'webgl')
  }
})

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

test('a canceled speed test cannot write settings or open a camera', async t => {
  const controller = new AbortController()
  controller.abort()
  replace(t, 'localStorage', { setItem: () => assert.fail(), removeItem: () => assert.fail() })
  await assert.rejects(compareRenderers({ mode: 'blur', signal: controller.signal }), { name: 'AbortError' })
})
