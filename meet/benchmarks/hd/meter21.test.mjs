import {test} from 'node:test'
import assert from 'node:assert/strict'
import {delta21} from './meter21.mjs'
import {summarize} from './results21.mjs'

test('energy deltas are in joules and are rejected when the meter resets or stalls',()=>{
  const a={ms:3000,pWh:150}
  const b={ms:13000,pWh:30000000150}
  assert.deepEqual(delta21(a,b,10),{meterMs:10000,joules:108,watts:10.8})
  assert.throws(()=>delta21(b,a,10))
  assert.throws(()=>delta21(a,b,8))
  assert.throws(()=>delta21(a,a,10))
  assert.equal(delta21(undefined,undefined,10),undefined)
})

test('energy, resolution and XL time count the same displayed playback intervals',()=>{
  const run={browser:'159',variant:'release',role:'--local',source:'adaptive',height:1080,blurLevel:'low',reverse:true,count:1,
    sender:{visible:true,valid:true,work:{frames:1000},masks:[{ms:0,width:448},{ms:6000,width:1024},{ms:34000,width:1280}]},
    resources:{windows:Array.from({length:4},()=>({seconds:10,meterMs:10000,coreSeconds:20,joules:100,lost:0}))},
    rows:Array.from({length:4},(_,i)=>({block:i,n:0,valid:true,hd:i>0,visible:true,wrongSize:0,decoded:260,total:260,drops:10,ms:10000,at:2000+i*12000,rtpMs:10000}))}
  const result=summarize(run,'local')
  assert.equal(result.watts,10)
  assert.equal(result.mJPerFrame,400)
  assert.equal(result.cpuMsPerFrame,80)
  assert.equal(result.hd,3)
  assert.equal(result.xlPct,90)
  assert.equal(result.largestPct,30)
  run.source='xl'
  assert.throws(()=>summarize(run,'local'))
  run.source='adaptive'
  run.rows[1].visible=false
  assert.throws(()=>summarize(run,'local'))
})
