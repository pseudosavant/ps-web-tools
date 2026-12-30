import test from 'node:test'
import assert from 'node:assert/strict'
import { blockPile, BlockSupports, blockCuts, model, shape } from '../toy.js'
import { Renderer } from '../renderer.js'
import { Fire } from '../simulation.js'
import { defaults, readSettings, sceneURL } from '../settings.js'

test('the block scene has its own bookmark and preserves independent fire controls', () => {
  const settings = {...defaults, scene:'toy', airflow:81, zoom:186, look:'vivid', intensity:79}
  const url = sceneURL(settings,'https://example.org/fireplace/')
  assert.match(url,/scene=toy/)
  assert.deepEqual(readSettings(url), settings)
})

test('brick and stud instances refer to the room and all seven logs', () => {
  const mounts = new Set()
  for (const [kind,parts] of model().entries()) {
    assert.equal(parts.length%16,0)
    assert.ok(parts.every(Number.isFinite))
    assert.ok(parts.length > 0)
    for (let i=0;i<parts.length;i+=16) {
      const radius = parts[i+7]
      assert.equal(parts[i+15],kind)
      assert.ok((kind === 3 ? radius === 0 : radius > 0) && radius < Math.min(...parts.slice(i+4,i+7)))
      mounts.add(parts[i+3])
    }
  }
  assert.deepEqual(mounts,new Set([0,1,2,3,4,5,6,7]))
})

test('all piece indices stay within their vertex buffers', () => {
  const stride = 6
  for (let kind=0;kind<model().length;kind++) {
    const mesh = shape(kind)
    assert.equal(mesh.indices.length%3,0)
    assert.equal(mesh.vertices.length%stride,0)
    assert.ok(mesh.vertices.every(Number.isFinite))
    assert.ok(mesh.indices.every(i=>i>=0 && i<mesh.vertices.length/stride && i<65536))
  }
})

test('every round log has a joint where its two sections separate', () => {
  const cylinders = model()[1]
  assert.equal(blockPile.length,blockCuts.length)
  for (const [log,cut] of blockCuts.entries()) {
    const pieces = []
    for (let i=0;i<cylinders.length;i+=16) {
      if (cylinders[i+3] !== log+1) continue
      const center = cylinders[i]/8, half = cylinders[i+5]/8
      pieces.push([center-half,center+half])
      assert.ok(center-half > cut || center+half < cut)
    }
    assert.equal(pieces.length,log<2 ? 5 : 6)
    assert.ok(pieces.some(([,end])=>Math.abs(end-cut)<.001))
    assert.ok(pieces.some(([start])=>Math.abs(start-cut)<.001))
  }
})

test('the spare stack and every log on the grate use matching round bricks', () => {
  const cylinders = model()[1]
  const spare = []
  for (let i=0;i<cylinders.length;i+=16) {
    if (!cylinders[i+3] && cylinders[i+12] === 7) spare.push(cylinders[i+4])
  }
  assert.equal(spare.length,12)
  for (const [x,y,z,u,v,w,r] of blockPile) {
    assert.ok(spare.every(radius => Math.abs(.074*radius-r)<.00001))
    const length = Math.hypot(x-u,y-v,z-w)/.074
    assert.ok(Math.abs(length/1.2-Math.round(length/1.2)) < .12)
  }
})

test('the crosspiece rests at an angle and separates when the supports burn down', () => {
  for (const seed of [.03,.52,.87]) {
    const settings = {...defaults,scene:'toy',mode:'realistic',speed:'10'}
    const r = new Renderer(null,settings)
    r.scene = settings.scene
    r.toy = {pile:blockPile,supports:new BlockSupports(),sources:Array(7).fill(1)}
    const f = new Fire(undefined,()=>seed)
    r.position(f)
    const axis = r.sections.axes[4]
    assert.ok(axis[5] > axis[1])
    const original = axis[5]
    f.update(160,settings)
    r.position(f)
    assert.ok(axis[5] < original)
    assert.ok(r.sections.cuts[4] < 1)
    assert.ok(r.sections.axes[11][3] > 0)
  }
})

test('the free end of a broken log lands on the grate during a fast burn', () => {
  const settings = {...defaults,scene:'toy',mode:'wind',duration:5,speed:'10'}
  const r = new Renderer(null,settings)
  r.scene = settings.scene
  r.toy = {pile:blockPile,supports:new BlockSupports(),sources:Array(7).fill(1)}
  for (const seed of [.03,.52,.87]) {
    const f = new Fire(undefined,()=>seed)
    f.update(20,settings)
    r.position(f)
    const end = r.sections.axes[11]
    assert.ok(end[3] > .06)
    for (const y of [end[1],end[5]]) assert.ok(Math.abs(y-end[3]-r.toy.supports.base)<.002)
  }
})

test('clear coals draw in depth order with a separate stud on each plate', () => {
  const coals = model()[4]
  let z = -Infinity
  for (let i=0;i<coals.length;i+=32) {
    assert.ok(coals[i+2] >= z)
    z = coals[i+2]
    if (coals[i+4] === .47) i += 16
    assert.equal(coals[i+2],coals[i+18])
    assert.ok(coals[i+4] > coals[i+20])
    assert.ok(coals[i+11] > 0)
  }
})
