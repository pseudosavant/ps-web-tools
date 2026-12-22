import assert from 'node:assert/strict'
import { test } from 'node:test'
import { unpackWeights } from '../../longpipe-packed.js'
import { packWeights } from './quant.js'

function fixture() {
  const weights = new Uint16Array(32*32)
  for (let i=0;i<weights.length;i++) {
    // Include whole blocks of zeros, signed subnormals and the largest
    // finite half. Half of the nonzero coefficients are negative.
    const exp = Math.floor(i/32)-1
    weights[i] = exp<0 ? 0 : (i&1)<<15 | exp<<10 | (i%32===31 ? 1023 : (23*i)%1024)
  }
  const layer = { weights, bias:new Uint16Array([12,34,56,78]) }
  return {base:{encoder:{stem:layer},decoder:{blocks:[{conv1:layer}]}},wrapper:{}}
}

test('packed weights preserve FP16 layers and handle all block widths', {skip: !globalThis.Float16Array}, () => {
  const model = fixture()
  const source = new Float16Array(model.base.encoder.stem.weights.buffer)
  for (const bits of [4,6,8,16]) {
    const packed = packWeights(model,bits===16 ? 'fp16' : 'q'+bits)
    const result = unpackWeights(packed)
    if (bits===16) assert.deepEqual(result,model)
    const layer = result.base.encoder.stem
    assert.deepEqual(layer.bias,model.base.encoder.stem.bias)
    assert.deepEqual(layer,result.base.decoder.blocks[0].conv1)
    assert.notEqual(layer.bias.buffer,packed)
    const values = new Float16Array(layer.weights.buffer)
    for (let i=0;i<source.length;i+=32) {
      const peak = Math.max(...source.slice(i,i+32).map(Math.abs))
      const tolerance = peak / ((1<<bits)-2) + peak/1024 + 2**-24
      for (let j=i;j<i+32;j++) assert.ok(Math.abs(values[j]-source[j])<=tolerance)
    }
    const ctor = globalThis.Float16Array
    try {
      globalThis.Float16Array = undefined
      assert.deepEqual(unpackWeights(packed),result)
    } finally { globalThis.Float16Array = ctor }
  }
})

test('packed weights reject truncated data, wrong versions and invalid codes', {skip: !globalThis.Float16Array}, () => {
  const packed = packWeights(fixture(),'q8')
  const bytes = new Uint8Array(packed)
  assert.throws(()=>unpackWeights(packed.slice(0,-1)),/Invalid packed/)
  const extra = new Uint8Array(bytes.length+2)
  extra.set(bytes)
  assert.throws(()=>unpackWeights(extra.buffer),/Invalid packed/)
  bytes[bytes.length-1]=255
  assert.throws(()=>unpackWeights(packed),/Invalid packed/)
  bytes[0]=0
  assert.throws(()=>unpackWeights(packed),/Invalid packed/)
})
