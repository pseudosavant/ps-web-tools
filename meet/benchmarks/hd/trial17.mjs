import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
import {gate17} from './gate17.js'
import {uncertaintyGLSL} from './uncertainty16.js'
import {settings16} from './trial16.mjs'

const buffers={int17:'int',fuse17:'tile16+direct+fuse16',tile17:'tile16',direct17:'tile16+direct'}
const layouts=['h8','hi8','hib8','mask16','wg8','wgb8']
export async function settings17(flags,lab) {
  const parts=flags.split('+')
  const pick=names=>parts.find(k=>names.includes(k))
  const local=pick(['tiny','motion','detail','careful','rapid','balanced','narrow','crisp','guarded'])
  const gate=pick(['tinyGate','motionGate','wideGate'])
  const buffer=pick(Object.keys(buffers))
  const layout=pick(layouts)
  const alpha=pick(['alpha16','alpha32'])
  const rest=parts.filter(k=>![local,gate,buffer,layout,alpha,'dense','sparse','stage','light','open'].includes(k))
  const opts=await settings16(rest.join('+')||'control',lab)
  if(buffer)opts.gpu=buffer
  if(alpha) {
    assert.equal(opts.gpu,'shipped')
    opts.alpha=alpha
  }
  const get=async path=>JSON.parse(await readFile(resolve(lab,path+'.json'),'utf8'))
  if(gate) {
    assert.ok(opts.dual?.risk && !opts.gpu,'Temporal fit needs a hybrid XL configuration')
    opts.dual.fusion17=gate17(await get(gate),{floor:pick(['sparse']) ? .075 : 0})
  }
  if(local) {
    assert.ok(!opts.gpu,'Spatial fit requires WebGL')
    const {localShader17}=await import('./local17.js')
    const fit=await get('local/'+({narrow:'sparse',guarded:'guard'}[local]||local))
    opts.correction={level:!!pick(['stage']),map:uncertaintyGLSL(await get('uncertain/hybrid')),
      local:localShader17(fit,{gate:pick(['dense'])?0:pick(['sparse'])?1.8:pick(['open'])?0.5:1,
        gain:pick(['light'])?0.5:1})}
  }
  if(layout) {
    assert.equal(layout.startsWith('wg'),!!opts.gpu)
    opts.layout=layout
  }
  assert.ok(!opts.gpu || !opts.dual)
  return opts
}

export async function integer17(name) {
  if(!Object.hasOwn(buffers,name))return null
  const {buffers17}=await import('./buffers17.mjs')
  return buffers17(buffers[name])
}

export function liveCorrection17(source,config) {
  const replace=(s,t)=>{
    assert.equal(source.split(s).length,2,'Missing local refinement site '+s)
    source=source.replace(s,()=>t)
  }
  const guided=source.match(/float guided\([^]*?return acc\.x \/ acc\.y;\s*}/)?.[0]
  assert.ok(guided)
  source="import {correction17} from './benchmarks/hd/correction17.js'\n"+source
  replace('source, matte, backdrop;', 'source, matte, backdrop, guide;')
  replace("gl.uniform1i(uniform('backdrop'), 2)","gl.uniform1i(uniform('backdrop'), 2)\n  gl.uniform1i(uniform('guide'), 3)")
  replace('const finish = pass(gl,','const correction=correction17(gl,pass,target,width,height,'+
    JSON.stringify(config)+','+JSON.stringify(guided)+')\n    const finish = pass(gl,')
  replace('${detailGLSL}',config.level?'':config.local)
  replace('a = refineDetail(p, rgb, clamp(guided(p, rgb), 0., 1.));\n        }',
    'a = clamp(guided(p, rgb), 0., 1.);\n        }'+(config.level?'':'\n        a=local17(p,rgb,a,textureLod(guide,p,0.).r);'))
  source=source.replace('const matte = history.run()', 'let matte = history.run()')
  replace('const backdrop = blur ?',`gl.bindSampler(3,sampler)
        matte=correction.refresh(source,matte)
        const backdrop = blur ?`)
  replace('finish.draw(null, source, matte, backdrop)',`finish.draw(null, source, matte, backdrop, correction.map)
        gl.bindSampler(3,null)`)
  return source
}

export async function override17(trial,opts,dir) {
  const source=async file=>trial.get(file)??await readFile(resolve(dir,file),'utf8')
  if(opts.correction) trial.set('longpipe-webgl.js',liveCorrection17(await source('longpipe-webgl.js'),opts.correction))
  if(opts.alpha) {
    const {alpha17}=await import('./alpha17.mjs')
    for(const file of ['longpipe-integer.js','longpipe-history-wg.js']) trial.set(file,alpha17(file,await source(file),opts.alpha))
  }
  if(opts.layout) {
    const {history17}=await import('./history17.mjs')
    const files=opts.gpu?['longpipe-webgpu.js']:['longpipe-webgl.js','longpipe-history.js']
    for(const file of files)trial.set(file,history17(await source(file),opts.layout,file))
  }
}
