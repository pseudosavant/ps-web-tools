import test from 'node:test'
import assert from 'node:assert/strict'
import { noiseGLSL, noiseWGSL } from '../../longpipe-noise.js'
import { profile21 } from './noise21-filter.js'

test('the default comparison exercises the exact reusable directional shaders',()=>{
  for(const [api,expected] of [['webgl',noiseGLSL],['webgpu',noiseWGSL]]){
    const result=profile21(api,'axisGuard',96)
    assert.equal(result.vertex,expected.vertex)
    assert.equal(result.fragment,expected.fragment)
    assert.equal(result.gradient,false)
    assert.equal(result.before,'')
    assert.doesNotMatch(result.fragment,/prior|history|mask|matte|backdrop|storage/)
    assert.match(result.fragment,/grain\s*<=\s*0\./)
    assert.equal((result.fragment.match(/texture(?:SampleLevel|Lod)\(/g)??[]).length,4)
  }
})

test('the diagonal sample pattern stays in bounds and covers distinct rows and columns',()=>{
  for(const [width,height] of [[720,1280],[1280,720],[1920,1080],[1441,2561],[3840,2160]]){
    const seenX=new Set(),seenY=new Set()
    for(let i=0;i<96;i++) {
      const x=Math.floor(width*(100+8*(19*i%96))/960)
      const y=Math.floor(height*(100+8*(7*i%96))/960)
      assert.ok(x>=0 && x+2<width && y>=0 && y+2<height)
      seenX.add(x)
      seenY.add(y)
    }
    assert.equal(seenX.size,96)
    assert.equal(seenY.size,96)
  }
})

test('both shader languages keep the same range, edge and noise coefficients',()=>{
  const constants=text=>text.match(/\b\d+\.\d*|\.\d+/g)
  const clean=source=>source.split('cleanCamera(')[1]
  assert.deepEqual(constants(clean(noiseGLSL.fragment)),constants(clean(noiseWGSL.fragment)))
  for(const profile of [noiseWGSL,noiseGLSL]){
    assert.match(profile.vertex,/<\s*720/)
    assert.match(profile.vertex,/smoothstep\(\.18,\s*\.52,\s*total\/96\.\)/)
    assert.match(profile.fragment,/min\(turn.x,\s*turn.y\)/)
  }
  assert.throws(()=>profile21('webgl','missing',96))
  assert.throws(()=>profile21('webgl','axisGuard',-1))
})
