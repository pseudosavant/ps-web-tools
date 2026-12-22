// In-memory overrides for live WebGL workers only. The reference worker
// must import the untouched graph even when the renderer source is shared.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {change} from './profile18.mjs'

export const glModes18=Object.freeze([
  'glInner18','glOuter18','glDecoder18','glLinear18','glFold18',
  'glVector18','glUniform18','glKernel18','glTrace18','glParity18',
  'glSplit18','glPoint18','glPair18','glTable18','glWake18',
  'glHeadBank18','glInputBank18','glFeatureBank18'
])

export async function gl18(trial,dir,flags) {
  const modes=typeof flags==='string'?flags.split('+'):flags
  assert.ok(modes.length && modes.every(k=>glModes18.includes(k)) && new Set(modes).size===modes.length)
  assert.ok(modes.filter(k=>['glKernel18','glPair18','glTable18'].includes(k)).length<=1,'Choose one matrix layout')
  const banks=modes.filter(k=>k.endsWith('Bank18'))
  assert.ok(banks.length<=1 && !(banks.length && modes.some(k=>['glUniform18','glVector18'].includes(k))),
    'Choose one adapter and feature implementation')
  const adapter=banks.includes('glHeadBank18')||banks.includes('glInputBank18')
  const feature=banks.includes('glHeadBank18')||banks.includes('glFeatureBank18')
  if(feature)assert.ok(!modes.some(k=>['glDecoder18','glLinear18','glFold18'].includes(k)),'Feature bank needs interleaved input')
  const file='longpipe-network.js'
  const original=trial.get(file)??await readFile(resolve(dir,file),'utf8')
  const parity=modes.includes('glParity18')
  if(parity)assert.ok(trial.has('reference18.js'),'Use STUDY18=rgb without OPTICS18 for warm parity')
  if(trial.has('reference18.js')) {
    trial.set('gl18-reference.js',parity?strictNetwork(original):original)
    trial.set('reference18.js',change(trial.get('reference18.js'),"'./longpipe-network.js'","'./gl18-reference.js'"))
  }
  if(modes.includes('glTrace18')) assert.ok(trial.get('longpipe-webgl.js')?.includes('elapsed18(gl)'), 'Use STUDY18=profile')
  const graph=modes.filter(k=>!['glParity18','glWake18',...banks].includes(k))
  let body="import {rewrite18} from './benchmarks/hd/gl18.js'\n"+strictNetwork(original)
  if(modes.includes('glWake18'))body=change(body,'>= 640 && parallel',
    ">= 448 && parallel\n  if (!extension) throw Error('Missing 448 specialization support')")
  const setup='const backend = Object.create(gpu)'
  body=change(body,setup,'const finish18 = rewrite18(ops,gpu,weights,sampler,coefficients,'+JSON.stringify(graph)+')\n  '+setup)
  if(banks.length) {
    body="import {installBank18} from './benchmarks/hd/gl18-bank.js'\n"+body
    body=change(body,'const finish18 =',
      `installBank18(ops,gpu,pass,target,coefficients,${adapter},${feature})\n  const finish18 =`)
  }
  const end='if (extension) model.optimize'
  trial.set(file,change(body,end,'finish18()\n  '+end))
  if(parity)await installParity18(trial,dir)
}

function strictNetwork(original) {
  // Give compiler errors to the runner. Never time an automatic fallback.
  let body=original.replaceAll('\r\n','\n')
  const inject=(before,after)=>{body=change(body,before,after)}
  inject("throw Error('Network program failed to link')","throw Error(gl.getProgramInfoLog(program)||'WebGL link failed')")
  inject('else gl.deleteProgram(program)',"else throw Error(gl.getProgramInfoLog(program)||'Specialized WebGL link failed')")
  inject('if (!vertex) return false',"if (!vertex) throw Error('Missing vertex shader')")
  inject('return operations.length > 0',"throw Error('Invalid specialization parameter '+name)")
  inject('operations.length = 0\n      return false',"throw Error('Specialization allocation failed')")
  body=body.replace(/catch \{ (?:return stock\(\)|throw Error\('Compact fallback'\)) \}/,'catch (error) { throw error }')
  return body.replaceAll('return stock()', "throw Error('WebGL graph fallback')")
}

export async function installParity18(trial,dir) {
  const read=async file=>trial.get(file)??await readFile(resolve(dir,file),'utf8')
  for(const file of ['longpipe-webgl.js','reference18.js']) {
    let source=change(await read(file),'optimize: network.optimize,','pixels18, optimize: network.optimize,')
    source=change(source,'const network = createNetwork','const pixels18 = new Float32Array(width * height * 4)\n    const network = createNetwork')
    // The final fused draw leaves its alpha attachment bound. Read before
    // temporal history, edge refinement and compositing.
    source=change(source,'network.run()',`network.run()
        gl.readPixels(0,0,width,height,gl.RGBA,gl.FLOAT,pixels18)
        if(gl.getError()!==gl.NO_ERROR) throw Error('WebGL opacity readback failed')`)
    trial.set(file,source)
  }
  const worker='longpipe-worker.js',controller='longpipe-effects.js',page='benchmarks/hd/rgb18.js'
  let body="import {warm18,alpha18} from './benchmarks/hd/gl18-parity.js'\n"+await read(worker)
  body=change(body,'reference18.resetHistory()',
    'if(frames===1)await warm18(reference18,effect,settings.width,settings.height)\n    reference18.resetHistory()')
  trial.set(worker,change(body,'self.postMessage({output,expected,',
    'self.postMessage({output,expected,alpha18:alpha18(reference18.pixels18,effect.pixels18,settings.width,settings.height,!!effect.optimize,!!reference18.optimize),'))
  trial.set(controller,change(await read(controller),'if(data.expected)globalThis.expected18=data.expected',
    'if(data.expected){globalThis.expected18=data.expected;globalThis.mask18=data.alpha18}'))
  const raw=change(await read(page),'globalThis.expected18=undefined','globalThis.expected18=globalThis.mask18=undefined')
  trial.set(page,change(raw,'results.push({id:item.id,level,',
    "if(!globalThis.mask18)throw Error('Missing paired opacity')\n          results.push({id:item.id,level,alpha:globalThis.mask18,"))
}
