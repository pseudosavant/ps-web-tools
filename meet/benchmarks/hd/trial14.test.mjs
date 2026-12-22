import assert from 'node:assert/strict'
import test from 'node:test'
import { videoExperiment } from './experiments.mjs'
import { fits } from './motion-next-weights.js'
import { motionShader } from './motion-next.js'
import { runtime } from './motion-next-export.mjs'

test('video trials separate held-out inputs, reference networks and fitted overlays', () => {
  const deep = videoExperiment('v640_deep_streamHold')
  assert.equal(deep.deep,'deep')
  assert.ok(!deep.compact && !deep.fitKey)
  const lean = videoExperiment('v704_leanQAT_rapidHold')
  assert.deepEqual(lean.shape,[704,416])
  assert.equal(lean.compact,'leanQAT')
  assert.equal(lean.fitKey,'rapid')
  assert.ok(!lean.deep)
  const xl = videoExperiment('v1280_xl_streamHold')
  assert.ok(xl.xl && !xl.fitKey && !xl.compact)
  assert.equal(xl.quant,'q8')
  for (const bad of ['v704_xl_streamHold','v640_../bad_live','v1280_deep_guard','v448_lean_live','v384_small_live']) {
    assert.equal(videoExperiment(bad),undefined)
  }
})

test('experimental weights use the same shader generator without changing the production fit', () => {
  const reference = motionShader('streamHold')
  assert.equal(motionShader('privateHold', fits.stream),reference)
  assert.ok(runtime('privateHold',fits.stream).includes(reference))
  assert.notEqual(motionShader('privateHold', fits.surge),reference)
  assert.throws(()=>motionShader('privateHold'),/Unknown motion/)
  for (const invalid of [{}, { ...fits.stream, rows:[] }, {...fits.stream,offset:[Infinity,2,3]},
    {...fits.stream,rows:[...fits.stream.rows.slice(1),[1,2,3]]}]) {
    assert.throws(()=>motionShader('privateHold',invalid),/Invalid video motion/)
  }
  assert.equal(motionShader('streamHold'),reference)
})
