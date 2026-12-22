import assert from 'node:assert/strict'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {keySchedule,fusion16} from './dual16.js'
import {settings16,overrides16,dualRenderer} from './trial16.mjs'
import {readFile} from 'node:fs/promises'

const dir=fileURLToPath(new URL('../../',import.meta.url))
test('key cadence resets immediately for new streams, reversed clocks and long gaps',()=>{
  const decide=keySchedule(4)
  assert.deepEqual([0,33,66,99,133,166].map(t=>decide(t)),[true,false,false,false,true,false])
  assert.ok(decide(190,true))
  assert.ok(decide(10))
  assert.equal(decide(43),false)
  assert.ok(decide(290))
  assert.equal(decide(322),false)
  assert.ok(decide(301), 'Clock reversed between reference frames')
  assert.throws(()=>decide(NaN))
  assert.throws(()=>keySchedule(0))
})

test('only a fitted policy accepts a learned uncertainty map',()=>{
  assert.throws(()=>fusion16({policy:'risk'}))
  const motion=fusion16({policy:'hybrid',risk:'example',lo:.1,hi:.5,guard:true,flow:true})
  assert.match(motion,/risk16/)
  assert.match(motion,/disagreement/)
  assert.match(motion,/candidate/)
  assert.doesNotMatch(fusion16({policy:'amb'}),/risk16|disagreement|candidate/)
})

test('a dual trial skips primary network on the XL frame and never uses a raw image as a mask',async()=>{
  const opts=await settings16('k4full+flow')
  const src=await readFile(new URL('../../longpipe-webgl.js',import.meta.url),'utf8')
  const code=dualRenderer(src,opts.dual)
  assert.match(code,/if\(!key\) network.run\(\)/)
  assert.match(code,/let matte = key \? null : history.run/)
  assert.match(code,/matte=dual.run\(source,matte,inputWidth,inputHeight\)/)
  assert.ok(code.indexOf('matte=dual.run')<code.indexOf('const backdrop = blur'))
  await assert.rejects(settings16('k4+k8'))
  await assert.rejects(settings16('k4+packed'))
  await assert.rejects(settings16('k9'))
})

test('frame delivery variants stay isolated from the meeting and require filtered frames',async()=>{
  for(const flag of ['ahead','track','auto','pace','fast','free','zero','buffer']) {
    const trial=new Map()
    await overrides16(trial,await settings16(flag),dir)
    const source=trial.get('background-effects.js')
    assert.ok(source.includes('worker.render(frame'))
    assert.ok(!source.includes('writer16.write(frame)'))
    if (flag==='track') {
      assert.ok(source.includes('await writer16.write(result)'))
      assert.ok(trial.get('longpipe-webgl.js').includes('new VideoFrame(canvas'))
    }
  }
})
