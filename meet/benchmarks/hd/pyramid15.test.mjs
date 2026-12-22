import assert from 'node:assert/strict'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { videoExperiment } from './experiments.mjs'
import { pyramidGLSL } from './pyramid15.js'
import { trialRenderer } from './trial15.mjs'
import { trialModules } from './trial14.mjs'

const root = fileURLToPath(new URL('../../',import.meta.url))
const fit = {bias:.125,rows:Array.from({length:16},()=>Array(18).fill(.01))}

test('multi-scale head has three rings and rejects invalid or non-finite fits',()=>{
  const wide = pyramidGLSL(fit)
  assert.match(wide,/10\.\*stepUV/)
  assert.match(wide,/3\.75\*stepUV/)
  assert.doesNotMatch(pyramidGLSL({bias:0,rows:fit.rows.map(row=>row.slice(0,10))}),/3\.75\*stepUV/)
  assert.throws(()=>pyramidGLSL({...fit,bias:NaN}))
  assert.throws(()=>pyramidGLSL({...fit,rows:fit.rows.slice(0,6)}))
  assert.throws(()=>pyramidGLSL({...fit,rows:fit.rows.map(row=>row.concat(0))}))
})

test('the added high resolution pass replaces the final correction and preserves guidance',async()=>{
  const single = await trialRenderer(root,{pyramid:fit})
  assert.match(single,/float probe|vec4 probe/)
  assert.doesNotMatch(single,/makeLevel/)
  const pair = await trialRenderer(root,{pyramid:fit,cascade:true})
  assert.ok(pair.includes('matte = level(source,matte)'))
  assert.ok(pair.includes('a = clamp(guided(p, rgb), 0., 1.)'))
  assert.ok(pair.includes('float z = 0.12500000'))
  assert.ok(!pair.includes('refineDetail(p, rgb, clamp(guided'))
})

test('reduced XL runs still load the XL graph and use its packed weights',async()=>{
  const fit = videoExperiment('v896_xl_streamHold')
  assert.deepEqual(fit.shape,[896,544])
  assert.equal(fit.quant,'q8')
  const files = await trialModules(fit,root)
  assert.match(files.get('longpipe-worker.js'),/const xl = true/)
  assert.equal(videoExperiment('v896_deep_streamHold'),undefined)
})
