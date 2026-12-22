import { test } from 'node:test'
import assert from 'node:assert/strict'
import { quantizeRows, tuneBackend } from './int-network.js'

test('pointwise INT8 rows are separately scaled and stored in dot product order', {skip: !globalThis.Float16Array}, () => {
  const input = 12
  const output = 8
  const row = [-127, 36, -20, -121, 0, 90, 37, 12, -57, 67, 126, 20]
  const scales = [.5, .25, 1, .125, .25, .5, .125, .25]
  const weights = new Float16Array(input * output)
  for (let o = 0; o < output; o++) {
    for (let k = 0; k < input; k++) {
      weights[(o >> 2) * input * 4 + k * 4 + (o & 3)] = row[(o+k) % input] * scales[o]
    }
  }
  const bias = Float16Array.from(scales)
  const layer = { weights: new Uint16Array(weights.buffer), bias: new Uint16Array(bias.buffer) }
  const result = quantizeRows(layer)
  assert.deepEqual([...result.scales], scales)
  assert.deepEqual([...result.bias], scales)
  for (let o = 0; o < output; o++) {
    for (let k = 0; k < input; k++) {
      const block = ((o >> 2) * (input >> 2) + (k >> 2)) * 16
      assert.equal(result.packed[block + (o & 3) * 4 + (k & 3)], row[(o+k) % input])
    }
  }
})

test('centered signed INT8 computes a full-range ReLU6 dot product', () => {
  const weights = new Float32Array([127,-127,0,63, 23,1,0,127, -34,15,0,-51, -10,4,0,0])
  const bias = new Float32Array([.25,-1.5,2.25,-3])
  const result = quantizeRows({weights,bias}, 6)
  for (const input of [[0,0,0,0], [255,255,255,255], [0,1,128,255], [68,13,1,2]]) {
    for (let o = 0; o < 4; o++) {
      const dot = input.reduce((sum,n,k) => sum + (n-128)*result.packed[o*4+k], 0)
      const ref = input.reduce((sum,n,k) => sum + n*6/255*weights[k*4+o], bias[o])
      assert.ok(Math.abs(dot*result.scales[o] + result.bias[o] - ref) < .0001)
    }
  }
})

test('stock mode preserves the backend and unknown modes fail before installing hooks', () => {
  const backend = Object.freeze({ ops:Object.freeze({}) })
  assert.deepEqual(tuneBackend(backend), [])
  assert.throws(() => tuneBackend(backend,{ mode:'unsupported' }), /Unknown network mode/)
})
