import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decoderWeights } from './wg-decoder.js'

const features={ skip: !globalThis.Float16Array }
test('packed 3x3 weights reconstruct both branches with correct padding and channel order', features, () => {
  const A=3, B=2, G=A+B, O=2
  const weights=Float16Array.from({length:9*G*O*16}, (_,i)=>Math.sin(i*.321)*.09)
  const bias=Float16Array.from({length:4*O},(_,i)=>i*.03)
  const layer={weights:new Uint16Array(weights.buffer),bias:new Uint16Array(bias.buffer)}
  const {words,params}=decoderWeights(layer,A,B,42)
  for(let o=0;o<O;o++) for(let r=0;r<4;r++) {
    const c=o*4+r
    let zero=params[c]
    for(let k=0;k<9;k++) for(let g=0;g<G;g++) for(let j=0;j<4;j++) {
      const base=((k*O+o)*G+g)*16
      const q=words[base+4*r+j]
      const scale=params[(g<A?4:8)*O+c]
      const f=scale/(g<A?6/255:42/127)
      assert.ok(Math.abs(q*f-weights[base+4*j+r])<=f*.501)
      if(g<A) zero-=128*q*scale
    }
    assert.ok(Math.abs(zero-bias[c]) < 2e-6)
  }
})

test('the second spatial layer accepts zero filters and no skip branch', features, () => {
  const layer={weights:new Uint16Array(9*16*8),bias:new Uint16Array(4)}
  const {words,params}=decoderWeights(layer,8,0,36)
  assert.ok(words.every(v=>v===0))
  assert.ok(params.every(Number.isFinite))
  assert.throws(()=>decoderWeights(layer,8,1,36), /spatial weight count/)
})
