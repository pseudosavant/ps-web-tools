import assert from 'node:assert/strict'
import { test } from 'node:test'
import { packCompact } from './compact-pack.mjs'

function fixture() {
  const layer = () => ({
    weights:Array.from({length:576},(_,i) => ((i%2)*32768) + 0x2000 + i*7),
    bias:[0,123,456,789]
  })
  return {base:{bottleneck:layer(),decoder:{
    blocks:[0,1].map(()=>({conv1:layer(),conv2:layer()})),finalUpsample:layer()
  }},wrapper:{expandFeat:layer(),upCombine:layer()}}
}

test('compact decoder round trips keep the head and bias intact at every precision',
  {skip:!globalThis.Float16Array},()=>{
    const data = fixture()
    const originals = structuredClone(data)
    let priorSize = Infinity
    for (const bits of [16,8,6,4]) {
      const {packed,restored,differences} = packCompact(data,bits)
      assert.ok(packed.byteLength < priorSize)
      priorSize = packed.byteLength
      assert.equal(differences===0,bits===16)
      const {base,wrapper} = restored
      assert.deepEqual(base.encoder,{})
      assert.deepEqual([...base.bottleneck.bias],data.base.bottleneck.bias)
      assert.deepEqual([...wrapper.expandFeat.weights],data.wrapper.expandFeat.weights)
      assert.deepEqual([...wrapper.upCombine.weights],data.wrapper.upCombine.weights)
      const check = packCompact(JSON.parse(JSON.stringify({base:{
        bottleneck:base.bottleneck,decoder:base.decoder},wrapper},
        (_,v)=>ArrayBuffer.isView(v)?[...v]:v)),bits)
      assert.equal(check.differences,0)
    }
    assert.deepEqual(data,originals)
  })

test('compact decoder packaging rejects unsupported precision and invalid source weights',()=>{
  assert.throws(()=>packCompact(fixture(),5))
  const data = fixture()
  data.base.bottleneck.weights[5] = 0x7c00
  assert.throws(()=>packCompact(data,8))
})
