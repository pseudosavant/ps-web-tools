import assert from 'node:assert/strict'
import test from 'node:test'
import {localShader17} from './local17.js'

function fit(rings=2,stats=4,hidden=[8]) {
  const sizes = [4+rings*stats,...hidden,1]
  return {rings,stats,extra:.1,gate:.05,layers:sizes.slice(1).map((size,i)=>({
    w:Array.from({length:size},()=>Array(sizes[i]).fill(-.125)),
    b:Array(size).fill(.01)
  }))}
}

test('local correction rejects broken dimensions or non-finite parameters',()=>{
  const bad = fit()
  bad.layers[1].w[0].pop()
  const invalid = fit()
  invalid.layers[0].b[1] = NaN
  for(const value of [bad,invalid,fit(2,7),fit(5),fit(3,8,[33]),{...fit(),gate:0}]) {
    assert.throws(()=>localShader17(value),/Invalid correction/)
  }
  for(const variant of [{gain:Infinity},{gate:-1}]) {
    assert.throws(()=>localShader17(fit(),variant),/Invalid correction/)
  }
})

test('the R8 gate runs before sampling, followed by bounded output on every architecture',()=>{
  for (const [n,stats,hidden] of [[2,4,[8]],[3,4,[16,8]],[3,8,[16]],[4,8,[24,8]]]) {
    const shader = localShader17(fit(n,stats,hidden))
    const body = shader.slice(shader.indexOf('float local17('))
    assert.ok(body.indexOf('if (risk<=0.050000000) return a;')>=0)
    assert.ok(body.indexOf('if (risk')<body.indexOf('textureLod'))
    assert.equal(body.match(/ring17\(/g).length,n)
    assert.equal(shader.includes('weighted2'),stats===8)
    assert.match(body,/smoothstep\(0.050000000,0.125000000,risk\)/)
    assert.match(body,/return clamp\(a\+.*clamp\(z,-1\.,1\.\),0\.,1\.\);/)
    assert.doesNotMatch(shader,/undefined|NaN|Infinity/)
    const dense = localShader17(fit(n,stats,hidden),{gate:0})
    assert.doesNotMatch(dense,/smoothstep|if \(risk/)
  }
})
