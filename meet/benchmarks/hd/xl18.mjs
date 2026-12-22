// Private XL measurements. The packed distribution, camera defaults and
// production fallback behavior are unchanged. A missing kernel fails the test.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {baseline18,kernel18} from './kernel18.mjs'
import {change} from './profile18.mjs'
import {controlsXL18,partsXL18,applyXL18} from './xl18-kernels.mjs'
import {slimXL18} from './xl18-slim.mjs'
import {ioRendererXL18} from './xl18-memory.mjs'

const modes={
  xlFloat18:null,
  xlPacked18:'int',
  xlPlan18:'plan18+cols18+planes18',
  xlWide18:'pair18+cols18+planes18'
}
export const xlGrids18={
  xl1152:[1152,640],
  xlGrid1024x768:[1024,768],
  xlGrid1152x768:[1152,768],
  xlGrid896x768:[896,768],
  xlGrid1280x640:[1280,640],
  xlGrid1280x512:[1280,512]
}
export const xlShapes18=[[768,512],[896,512],[1024,640],[1280,768],...Object.values(xlGrids18)]

export function xlOptions18(fit,flags) {
  const keys=flags?.split('+')??[]
  const names=keys.filter(k=>Object.hasOwn(modes,k) || controlsXL18.includes(k))
  if(!names.length)return flags
  const mode=names.join('+')
  partsXL18(mode)
  assert.ok(fit.xl && fit.quant==='q8' && fit.temporal==='streamHold')
  const grids=keys.filter(k=>k==='xl1152' || k.startsWith('xlGrid'))
  if(grids.length) {
    assert.deepEqual(fit.shape,[1280,768])
    assert.ok(grids.length===1 && Object.hasOwn(xlGrids18,grids[0]),'Choose one supported XL grid')
    fit.shape=[...xlGrids18[grids[0]]]
  }
  assert.ok(xlShapes18.some(([w,h])=>fit.shape[0]===w && fit.shape[1]===h),
    'XL requires a 128-aligned shape')
  fit.xl18=mode
  if(keys.includes('wgStage18')) {
    assert.notEqual(fit.xl18,'xlFloat18','WebGPU correction requires a packed XL graph')
    return keys.filter(k=>!grids.includes(k) && !names.includes(k)).join('+')
  }
  return keys.filter(k=>!grids.includes(k) && !names.slice(1).includes(k)).map(k=>k===names[0]?'shipped':k).join('+')
}

// Longpipe's E wrapper combines the two reconstructed features with a
// four-channel skip. Each 3 by 3 tap uses two column-major 3 by 2 matrices.
// Preserve the vendor operation order, half outputs and zero padding.
// The low branch comes from a deferred 2x interpolation of packed vec2h.
function catXL18(gpu,low,skip,layer) {
  const {w,h,c}=low
  check(low.deferred && c===4 && skip.w===w && skip.h===h && skip.c===4 &&
        low.buffer.size===w*h && layer.bias.length===2 && layer.weights.length===108)
  const output={w,h,c:4,pair:true,buffer:storage(gpu,w*h)}
  const run=kernel(gpu,`
    @group(0) @binding(0) var<storage,read> src:array<vec2h>;
    @group(0) @binding(1) var<storage,read> detail:array<V>;
    @group(0) @binding(2) var<storage,read> weights:array<mat3x2h>;
    @group(0) @binding(3) var<storage,read> bias:array<vec2h>;
    @group(0) @binding(4) var<storage,read_write> dst:array<vec2h>;
    var<workgroup> part:array<vec2h,324>;
    @compute @workgroup_size(16,16)
    fn main(@builtin(global_invocation_id) id:vec3u,@builtin(local_invocation_id) local:vec3u) {
      for(var i=local.y*16u+local.x;i<324u;i+=256u) {
        let xy=id.xy-local.xy+vec2u(i%18u,i/18u)-vec2u(1u);
        if(xy.x<${w}u && xy.y<${h}u) {
          let p=xy/2u;
          let q=vec2u(clamp(vec2i(p)+2*vec2i(xy%2u)-vec2i(1),vec2i(0),vec2i(${w/2-1},${h/2-1})));
          let top=.75*vec2f(src[p.y*${w/2}u+p.x])+.25*vec2f(src[p.y*${w/2}u+q.x]);
          let bottom=.75*vec2f(src[q.y*${w/2}u+p.x])+.25*vec2f(src[q.y*${w/2}u+q.x]);
          part[i]=vec2h(.75*top+.25*bottom);
        }
      }
      workgroupBarrier();
      if(id.x>=${w}u || id.y>=${h}u){return;}
      var sum=bias[0];
      for(var k=0u;k<9u;k++) {
        let x=id.x+k%3u-1u;
        let y=id.y+k/3u-1u;
        if(x<${w}u && y<${h}u) {
          let u=part[(local.y+k/3u)*18u+local.x+k%3u];
          let d=detail[y*${w}u+x];
          sum+=weights[k*2u]*vec3h(u,d.x);
          sum+=weights[k*2u+1u]*d.yzw;
        }
      }
      dst[id.y*${w}u+id.x]=max(sum,vec2h(0.));
    }`, [low.buffer,skip.buffer,gpu.upload(layer.weights).buffer,gpu.upload(layer.bias).buffer,output.buffer],
    Math.ceil(w/16),Math.ceil(h/16))
  return operation(gpu,output,run)
}

// Retain the original first downsampling convolution, second input adapter
// and stem. XL uses 23 inverted residual blocks, a 256-channel bottleneck
// and three spatial decoder stages with 136, 48 and 32-channel skips.
export async function xlKernel18(mode,fit) {
  const {family,flags}=partsXL18(mode)
  assert.ok(Object.hasOwn(modes,family) && modes[family])
  let source=kernel18(await baseline18(),modes[family]+(flags.includes('xlFold18')?'+stemFold18':''))
  const swap=(from,to)=>{source=change(source,from,to)}
  swap('Unexpected Small network layout','Unexpected XL network layout')
  swap('new Map([[384, 224], [448, 256], [512, 288], [640, 384]])',
    'new Set('+JSON.stringify(xlShapes18.map(shape=>shape.join('x')))+')')
  swap('variants.get(Math.max(canvas.width, canvas.height)) !== Math.min(canvas.width, canvas.height)',
    "!variants.has(Math.max(canvas.width, canvas.height)+'x'+Math.min(canvas.width, canvas.height))")
  swap('x.w === canvas.width && x.h === canvas.height','2*x.w === canvas.width && 2*x.h === canvas.height')
  swap('const narrow = expand && out !== 32','const narrow = expand && out !== 64')
  swap('out === 8 || out === 16','out === 8 || out === 16 || out === 32')
  swap('out === 8 ? a === 16 && b === 6 : a === 32 && b === 10',
    'a === 2*out && b === (out===8 ? 8 : out===16 ? 12 : 34)')
  assert.equal(source.split('b === 6 ? 42 : 36').length,3)
  source=source.replaceAll('b === 6 ? 42 : 36','b === 8 ? 42 : 36')
  swap('c === 128 || c === 64','c === 256 || c === 128 || c === 64')
  swap('ops.UpFinal =','ops.CatConv6to2 = (x, detail, layer) => catXL18(gpu,x,detail,layer)\n  ops.UpFinal =')
  return slimXL18(applyXL18(catXL18.toString()+'\n'+source,flags),flags,fit)
}

export function xlRenderer18(source,mode) {
  assert.ok(Object.hasOwn(modes,partsXL18(mode).family))
  const start=source.indexOf('export async function createGpuEffect(settings) {')
  const end=source.indexOf('async function createRenderer(',start)
  assert.ok(start>=0 && end>start)
  const floating=mode==='xlFloat18'
  // The same streamHold history on both sides avoids conflating recurrence
  // with the numeric precision of the segmentation network.
  source=source.slice(0,start)+`export async function createGpuEffect(settings) {
    if(settings.config!==settings.lib.TIER_CONFIG.xl)throw Error('Expected XL for this run')
    const {historyWGSL}=await import('./longpipe-history-wg.js')
    ${floating?'':"const {installIntegerKernels}=await import('./longpipe-integer.js')"}
    return createRenderer({...settings,optimized:{historyWGSL${floating?'':',installIntegerKernels'}}})
  }

  `+source.slice(end)
  source=change(source,'const integer = !!optimized?.installIntegerKernels(gpu, jobs)',
    `if(!half)throw Error('XL trial requires half precision')
    const integer=${floating?'false':'optimized.installIntegerKernels(gpu,jobs)'}
    ${floating?'':"if(!integer)throw Error('Packed XL kernels are unavailable')"}`)
  // These experiments supply their own history layout for each trial.
  if (source.includes('optimized.historyShader(true)')) {
    const begin=source.indexOf('    if (integer) {',source.indexOf('const shaders = inferenceShaders'))
    const finish=source.indexOf('\n    }',begin)
    assert.ok(begin>0 && finish>begin && source.slice(begin,finish).includes('optimized.historyShader(true)'))
    source=source.slice(0,begin)+"    shaders.matte = 'enable f16; alias T = vec4h;' + optimized.historyWGSL"+source.slice(finish+6)
  } else source=change(source,'if (integer) shaders.matte =','shaders.matte =')
  return ioRendererXL18(source,partsXL18(mode).flags)
}

export async function xlTrial18(trial,dir,config) {
  const mode=config.xl18, opts=config.study16
  assert.ok(config.xl && opts.gpu==='shipped' && (!opts.wg18 || mode!=='xlFloat18') && !opts.encoder &&
    !opts.layout && !opts.alpha && !opts.kernels18 && !opts.paired18)
  const name='longpipe-worker.js'
  const read=async file=>trial.get(file)??await readFile(resolve(dir,file),'utf8')
  const base=await read(name)
  let worker=change(base,base.includes('XL requires WebGL') ?
    "if (xl && data.backend !== 'webgl') throw new Error('XL requires WebGL')" :
    "if (xl && data.backend === 'webgpu' && !data.learned) throw new Error('XL requires packed inference')",
    "if (!xl || data.backend !== 'webgpu') throw new Error('Expected the WebGPU XL trial')")
  const [w,h]=config.shape
  assert.ok(xlShapes18.some(([width,height])=>w===width && h===height))
  worker=change(worker,w<1024?'const xl = true':
    'const xl = (long === 1024 && short === 640) || (long === 1280 && short === 768)',
    'const xl = long === '+w+' && short === '+h)
  if(mode==='xlFloat18') {
    worker=change(worker,"if(!effect.integer) throw Error('Unexpected integer fallback')",
      "if(effect.integer) throw Error('Unexpected integer model')")
    if(trial.has('reference18.js'))worker=change(worker,
      "if (settings.backend==='webgpu' && !reference18.integer)throw Error('Reference lost integer graph')",
      "if (reference18.integer)throw Error('Expected a floating-point reference')")
  } else {
    trial.set('longpipe-integer.js',await xlKernel18(mode))
  }
  trial.set(name,worker)
  for(const file of ['longpipe-webgpu.js','reference18.js']) {
    if(file==='reference18.js' && !trial.has(file))continue
    trial.set(file,xlRenderer18(await read(file),mode))
  }
}
