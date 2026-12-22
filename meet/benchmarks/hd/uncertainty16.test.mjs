import assert from 'node:assert/strict'
import test from 'node:test'
import { uncertaintyGLSL } from './uncertainty16.js'

const fit = {
  bias: -1,
  rows: Array.from({length:8},()=>Array(18).fill(.1)),
  radii: [3,14,54],
}

test('uncertainty shader uses each trained radius and an optional analytic term',()=>{
  const plain = uncertaintyGLSL(fit)
  assert.match(plain,/float uncertainty16\(highp sampler2D field, vec2 xy\)/)
  for(const radius of fit.radii) assert.ok(plain.includes('size-1,c,'+radius+')'))
  assert.equal(plain.match(/z \+= /g).length,8)
  assert.doesNotMatch(plain,/\.125\*f3.y/)
  const hybrid = uncertaintyGLSL({...fit,edge:.25})
  assert.match(hybrid,/0\.250000000\*\(f0.y\+\.5\*f1.y\+\.25\*f2.y\+\.125\*f3.y\)/)
  const local = uncertaintyGLSL({...fit,radii:[3],rows:fit.rows.map(r=>r.slice(0,10))})
  assert.doesNotMatch(local,/f2|size-1,c,14/)
})

test('uncertainty shader refuses invalid fits before shader compilation',()=>{
  for(const invalid of [
    {bias:Infinity},{edge:NaN},{radii:[0,14,54]},{radii:[]},{rows:[]},
    {radii:[3],rows:fit.rows.map(r=>r.slice(0,10)),edge:.25},
    {rows:fit.rows.map(r=>[...r.slice(0,-1),NaN])}
  ]) assert.throws(()=>uncertaintyGLSL({...fit,...invalid}),/Invalid uncertainty/)
})
