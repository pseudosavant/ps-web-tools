import test from 'node:test'
import assert from 'node:assert/strict'
import { model, shape } from '../toy.js'
import { molding } from '../toy-flames.js'
import { clockHands } from '../architecture.js'
import { defaults, readSettings, sceneURL } from '../settings.js'

test('the block scene has its own bookmark and preserves independent fire controls', () => {
  const settings = {...defaults, scene:'toy', airflow:81, zoom:186, look:'vivid', intensity:79}
  const url = sceneURL(settings,'https://example.org/fireplace/')
  assert.match(url,/scene=toy/)
  assert.deepEqual(readSettings(url), settings)
})

test('brick and stud instances refer to the room and all seven logs', () => {
  for (const parts of model()) {
    assert.equal(parts.length%16,0)
    assert.ok(parts.every(Number.isFinite))
    const mounts = new Set()
    for (let i=0;i<parts.length;i+=16) {
      const radius = parts[i+7]
      assert.ok(radius > 0 && radius < Math.min(...parts.slice(i+4,i+7)))
      mounts.add(parts[i+3])
    }
    assert.deepEqual(mounts,new Set([0,1,2,3,4,5,6,7]))
  }
})

test('brick, stud and flame indices stay within their vertex buffers', () => {
  for (const [mesh,stride] of [[shape(false),6],[shape(true),6],[molding(),4]]) {
    assert.equal(mesh.indices.length%3,0)
    assert.equal(mesh.vertices.length%stride,0)
    assert.ok(mesh.vertices.every(Number.isFinite))
    assert.ok(mesh.indices.every(i=>i>=0 && i<mesh.vertices.length/stride && i<65536))
  }
})

test('the clock shows local time with an interpolated hour hand', () => {
  const angles = (h,m) => clockHands(new Date(2026,5,13,h,m).getTime()/60000)
  assert.deepEqual(angles(0,0), [Math.PI/2,Math.PI/2])
  assert.deepEqual(angles(15,30),angles(3,30))
  const [minute,hour] = angles(3,30)
  assert.equal(minute,-Math.PI/2)
  assert.ok(Math.abs(hour+Math.PI/12)<1e-9)
})
