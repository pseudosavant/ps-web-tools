import {fileURLToPath} from 'node:url'
import test from 'node:test'
import assert from 'node:assert/strict'
import {trialModules} from './trial14.mjs'
import {overrides16} from './trial16.mjs'
import {videoExperiment} from './experiments.mjs'
import {kernel18,baseline18} from './kernel18.mjs'
import {coarseShape18,coarseKernel18,coarseTrial18,grids18} from './coarse18.mjs'

const base='v640_deep_streamHold'
const dir=fileURLToPath(new URL('../../',import.meta.url))

test('changing the coarse grid requires HD parameters and retains the decoder',async()=>{
  for(const key of Object.keys(grids18))for(const gpu of [undefined,'shipped']){
    const fit=videoExperiment(base)
    const original=fit.deep
    const flags=coarseShape18(fit,key+'+motion+stage')
    assert.equal(flags,'motion+stage')
    assert.ok(fit.coarse18 && original && fit.deep===original)
    assert.deepEqual(fit.shape,grids18[key])
    const trial=await trialModules(fit,dir)
    fit.study16={gpu}
    await overrides16(trial,fit.study16,dir)
    await coarseTrial18(trial,dir,fit)
    const worker=trial.get('longpipe-worker.js')
    if(fit.shape[0]<576)assert.ok(worker.includes('const hd = long === '+fit.shape[0]+' && short === '+fit.shape[1]))
    else assert.match(worker,/long >= 576/)
    if(gpu){
      assert.match(worker,/Unexpected integer fallback/)
      assert.match(trial.get('longpipe-integer.js'),/\[544,320\]/)
    }
  }
})

test('the lab accepts only explicit integer grids, in either orientation',async()=>{
  const code=coarseKernel18(await baseline18())
  assert.match(code,/\[640,352\]/)
  for(const [w,h] of Object.values(grids18)){
    assert.equal(w%32,0)
    assert.equal(h%32,0)
    assert.equal(w/16%2,0)
    assert.equal(h/16%2,0)
  }
  const fit=videoExperiment('v576_deep_streamHold')
  assert.equal(coarseShape18(fit,'shipped'),'shipped')
  assert.equal(fit.coarse18,true)
  const orig=videoExperiment(base)
  assert.equal(coarseShape18(orig,undefined),undefined)
  assert.equal(orig.coarse18,undefined)
  for(const flags of ['grid520','grid576+grid576','grid512+grid640'])assert.throws(()=>coarseShape18(videoExperiment(base),flags))
  assert.throws(()=>coarseShape18(videoExperiment('v512_small_streamHold'),'grid512'))
  assert.throws(()=>coarseKernel18('unknown'))
})

test('the joined projection can use complete workgroups on all grids',async()=>{
  const code=coarseKernel18(kernel18(await baseline18(),'join18+cols18'))
  assert.match(code,/while\(count%width\)width\/=2/)
  for(const [w,h] of Object.values(grids18)) {
    for(const [scale,rows] of [[4,2],[8,3],[16,5],[32,10],[32,14]]){
      const count=(w/scale)*(h/scale)
      let width=rows===2?32:rows===3?16:rows===5?8:4
      while(count%width)width/=2
      assert.ok(width>=1 && rows*width<=64)
      assert.ok(Number.isInteger(count/width) && count/width<=65535)
    }
  }
})
