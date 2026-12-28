// Private WebGL experiment. Reuse both filtered textures already owned by
// the recurrent pass. The new pass input occupies the unused backdrop slot.
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
import {localShader17} from './local17.js'
import {change} from './profile18.mjs'

export function temporalShader18(fit,options) {
  let source=localShader17(fit,options)
  if(!fit.temporal18)return source
  assert.equal(fit.temporal18,true)
  assert.equal(fit.stats,8)
  assert.ok(fit.rings===3 || fit.rings===4)
  const count=fit.rings-1
  const swap=(a,b)=>{source=change(source,a,b)}
  // The final eight features replace the outermost ring. The base span
  // must still be calculated only over physical samples.
  const final=count*2+1
  const end=source.indexOf('vec4 h0_'+final+', h0_'+(final+1)+';')
  assert.ok(end>0)
  const last='span=max(span,h0_'+final+'.w);'
  const offset=source.indexOf(last,end)
  assert.ok(offset>end)
  source=source.slice(0,end)+`vec4 h0_${final}=vec4(jump18,abs(jump18),change18,jump18*change18);
      vec4 h0_${final+1}=vec4(flow0,flow1,${count===3?'flow2':'0.'},
        min(1.,30.*dot(drift18,drift18)));`+source.slice(offset+last.length)
  swap('out vec4 fine)', 'out vec4 fine, vec3 drift18, out float flow18)')
  swap('float projection =',`flow18=clamp(4.*dot(.25*crossTerm-avg*m,drift18)/(.004+variance),-1.,1.);
      float projection =`)
  swap('float span = 0.;',`float span = 0.;
      vec4 delta18=raw-textureLod(backdrop,p,0.);
      float jump18=clamp(4.*delta18.r,-1.,1.);
      vec3 drift18=delta18.gba;
      vec3 q18=abs(drift18);
      float change18=min(1.,12.*max(q18.x,max(q18.y,q18.z)));
      float flow0, flow1${count===3?', flow2':''};`)
  for(let i=0;i<count;i++){
    const a=',h0_'+(2*i+1)+',h0_'+(2*i+2)
    swap(a+');',a+',drift18,flow'+i+');')
  }
  return source
}

const shaderPath='benchmarks/hd/correction17.js'
const replayPath='benchmarks/hd/renderer.js'

function lift(source) {
  source=change(source,'function refresh(source,matte) {',`let last18=-Infinity, previous18
  const reset18=()=>{last18=-Infinity;previous18=undefined}
  function refresh(source,matte,time18,reset) {`)
  source=change(source,'lift.draw(level,source,matte,null,map.texture)',`let old=null
    if(settings.temporal18){
      old=!reset && time18>last18 && time18-last18<125 ? previous18 : matte
      previous18=matte
      last18=time18
    }
    lift.draw(level,source,matte,old,map.texture)`)
  return change(source,'return {refresh,map:map.texture}','return {refresh,reset18,map:map.texture}')
}

// The label replay supplies a source timestamp independent of wall time.
export function temporalReplay18(item,source) {
  if(item===shaderPath)return lift(source)
  assert.equal(item,replayPath)
  source=change(source,'resetting = false\n        phase =',
    'const reset18=resetting || resized\n        resetting = false\n        phase =')
  return change(source,'correction.refresh(source,matte)','correction.refresh(source,matte,timeMs,reset18)')
}

// Worker timing trials share the renderer's timestamp and reset semantics.
export async function temporalPass18(trial,dir) {
  const read=async path=>trial.get(path)??(await readFile(resolve(dir,path),'utf8')).replaceAll('\r\n','\n')
  const name='longpipe-webgl.js'
  let source=await read(name)
  source=change(source,'resetHistory() { history.reset?.() }',
    'resetHistory() { history.reset?.(); correction.reset18() }')
  source=change(source,'let matte = history.run()',
    'const time18=performance.now()\n        let matte = history.run(time18)')
  source=change(source,'correction.refresh(source,matte)','correction.refresh(source,matte,time18,resized)')
  trial.set(name,source)
  trial.set(shaderPath,lift(await read(shaderPath)))
}
