// Reuse the same fixture loading, local routes, scoring, timer, warmup and
// order reversal as the small graph. This does not load the browser camera.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {dispatchProfile18} from './kernel18.mjs'
import {change} from './profile18.mjs'
import {xlShapes18} from './xl18.mjs'
import {slimModes18} from './xl18-slim.mjs'

// Training only. Retain aggregate reconstruction error without saving any
// pictures, labels, example-level statistics or intermediate activations.
export function skipRanges18() {
  const steps=[6,9,12,15,18,24,30,36,42,48,60,72,96,128]
  const rows=[32,48,136].map(channels=>({
    channels,peak:0,n:0,
    clipped:new Float64Array(steps.length),error:new Float64Array(steps.length)
  }))
  return {
    add(channels,data) {
      const row=rows.find(s=>s.channels===channels)
      if(!row || !data.length || data.length%channels)throw Error('Unexpected encoder tap')
      row.n+=data.length
      for(const x of data){
        const a=Math.abs(x)
        row.peak=Math.max(row.peak,a)
        for(let i=0;i<steps.length;i++) {
          const hi=steps[i]
          if(a>hi)row.clipped[i]++
          const d=a-Math.min(127,Math.round(a*(127/hi)))*hi/127
          row.error[i]+=d*d
        }
      }
    },
    summary() {
      return rows.map(({channels,peak,n,clipped,error})=>{
        if(n===0 || !Number.isFinite(peak))throw Error('Missing or nonfinite skip values')
        const values=steps.map((limit,i)=>({limit,clippedPct:+(100*clipped[i]/n).toFixed(6),
          rmse:+Math.sqrt(error[i]/n).toFixed(6)}))
        return {channels,peak,n,values}
      })
    }
  }
}

export async function graphXL18(profile=false,ranges=false) {
  assert.ok(!profile || !ranges,'Gather ranges separately from GPU timings')
  const entry=new URL('./kernels16-run.mjs',import.meta.url)
  let code=await readFile(entry,'utf8')
  function swap(needle,value) {code=change(code,needle,value)}
  function section(start,end,value) {
    const i=code.indexOf(start),j=code.indexOf(end,i)
    assert.ok(i>0 && j>i)
    code=code.slice(0,i)+value+'\n'+code.slice(j)
  }
  swap("import { variant, beta15Integer } from './kernels16.mjs'",
    "import {xlKernel18} from '"+new URL('./xl18.mjs',entry).href+"'")
  swap("'fp16,int,coarse,compact,tile,cache'","'xlPacked18,xlWide18'")
  swap("const dir=resolve(env.HD",`const width=+env.WIDTH||896,height=+env.HEIGHT||512
assert.ok(${JSON.stringify(xlShapes18)}.some(([w,h])=>Math.max(width,height)===w && Math.min(width,height)===h))
assert.ok(modes.includes('xlPacked18') || modes.includes('xlWide18'),'Include the packed or wide baseline')
const dir=resolve(env.HD`)
  // The packed package decodes once before every graph is built. The same
  // exact source coefficients are used for the FP16 and integer variants.
  section('const original=beta15Integer()','const browser=',`
sources.set('longpipe-packed.js',{body:await readFile(resolve(root,'longpipe-packed.js')),contentType:'text/javascript'})
const split=${profile}
for(const name of modes)if(name!=='xlFloat18') {
  let body=await xlKernel18(name)
  if(split) {
    const site='const pass = gpu.computePass()\\n    prepare?.(pass)\\n    run(pass)'
    assert.equal(body.split(site).length,2)
    body=body.replace(site,"if(prepare)prepare(gpu.computePass('prepare18'))\\n    run(gpu.computePass())")
  }
  sources.set('kernel/'+name,{body,contentType:'text/javascript'})
}`)
  section('    const {tuneBackend}', '    const adapter=',`
    const {unpackWeights}=await import('./longpipe-packed.js')
    const weights=unpackWeights(await (await fetch('./vendor/background-effects/longpipe/model_xl.packed.bin')).arrayBuffer())`)
  swap('const cfg=lib.TIER_CONFIG.small','const cfg=lib.TIER_CONFIG.xl')
  swap("for(const name of new Set(['stock',...modes]))",`const control=modes.includes('xlPacked18')?'xlPacked18':'xlWide18'
    for(const name of new Set(['xlFloat18',control,...modes]))`)
  section("      if(name==='fp16'){",'      const expand=[]',`
      if(name!=='xlFloat18' && !(await import('./kernel/'+name)).installIntegerKernels(gpu)) {
        throw Error('Unsupported XL kernel')
      }`)
  swap('ref[i]??=y','ref[i]??=y.slice()')
  swap('baseline=[],compact=[],trials=[]','baseline=[],trials=[]')
  section("        if(name==='int')","        for(let j=0;j<a.length;j+=4)",`
        if(name===control)baseline[i]=y.slice()
        const exact=name!=='xlFloat18' && name!==control &&
          !name.split('+').some(flag=>${JSON.stringify(slimModes18)}.includes(flag))`)
  swap('exact && compact[i] && y[j]!==compact[i][j]','exact && y[j]!==baseline[i][j]')
  swap('width:+env.WIDTH||448,height:+env.HEIGHT||256','width,height')
  swap("hd:env.HD16==='1'","hd:'xl'")
  if(!ranges) {
    swap("if(exact && y[j]!==baseline[i][j]) throw Error('Mismatch at '+name+' '+i+' '+j)",`if(exact && y[j]!==baseline[i][j]) {
            const validation=await device.popErrorScope()
            if(validation)throw Error(validation.message)
            throw Error('Mismatch at '+name+' '+i+' '+j+' got '+y[j]+' expected '+baseline[i][j])
          }`)
    swap('const input=gpu.tensor(h,w,4)',`const rgb8=name.split('+').includes('xlColor18')
      const compact=name.split('+').includes('xlAlpha18')
      const input=rgb8?{...gpu.tensor(h,w,2),c:4}:gpu.tensor(h,w,4)`)
    swap('writeBuffer(input.buffer,0,x)','writeBuffer(input.buffer,0,rgb8?Uint8Array.from(x,v=>Math.round(v*255)):x)')
    swap('const y=await gpu.readback(model.output)',`const values=await gpu.readback(model.output)
        if(values.length!==w*h*(compact?1:4))throw Error('Bad XL output size')
        const y=compact?new Float32Array(w*h*4):values
        if(compact)for(let p=0;p<values.length;p++)y[4*p]=values[p]`)
  }
  if(ranges) {
    // Use the same stride and offset as int-calibrate. Never fit ranges on
    // the validation portraits or on motion clips used for final scoring.
    section('const dir=resolve(env.HD','const sources=new Map()',`const dir=resolve(env.HD,'distill/training')
const training=JSON.parse(await readFile(resolve(dir,'manifest.json'),'utf8'))
const frames=Array.from({length:+env.COUNT||8},(_,i)=>training[(i*17+3)%training.length])`)
    swap("for(const key of ['image','alpha'])","for(const key of ['image'])")
    swap("await pixels('alpha'+i)","undefined")
    swap('const cfg=lib.TIER_CONFIG.xl',skipRanges18.toString()+'\n    const cfg=lib.TIER_CONFIG.xl')
    section('      let error=0,delta=0', '  },{modes,width,height',`
      if(name!=='xlFloat18')throw Error('FP16 precondition')
      const stats=skipRanges18()
      for(const [x] of inputs) {
        device.queue.writeBuffer(input.buffer,0,x)
        model.run()
        for(const tap of model.encoderTaps.slice(0,3))stats.add(tap.c,await gpu.readback(tap))
      }
      const issue=await device.popErrorScope()
      if(issue)throw Error(issue.message)
      if(errors.length)throw Error(errors.join('\\n'))
      console.log(JSON.stringify({trainingRanges18:stats.summary(),w,h,count}))
      device.destroy()
      return
    }`)
  }
  if(profile) {
    // Four copies of 112 dispatches fit in a 1,024-entry timestamp set.
    const profiler=change(dispatchProfile18.toString(),'count=1024,frames=8','count=1024,frames=4')
    swap("requiredFeatures:['shader-f16']","requiredFeatures:['shader-f16','timestamp-query']")
    swap('const cfg=lib.TIER_CONFIG.xl',profiler+'\n    const cfg=lib.TIER_CONFIG.xl')
    swap('const model=new lib.TierModel',
      "const profiler=modes.includes(name) && name!=='xlFloat18'?dispatchProfile18(gpu):null\n      const model=new lib.TierModel")
    swap('trials.push({name,gpu,model,times:[]})','trials.push({name,gpu,model,profiler,times:[]})')
    swap('if(errors.length)throw Error',`for(let r=-1;r<rounds;r++){
      for(const trial of r%2?[...trials].reverse():trials)await trial.profiler?.measure(trial.model,r>=0)
    }
    for(const {name,profiler} of trials)if(profiler)console.log(JSON.stringify({profile18:name,...profiler.result()}))
    if(errors.length)throw Error`)
  }
  return code.replaceAll('import.meta.url',JSON.stringify(entry.href))
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const source=await graphXL18(process.env.KERNEL18_PROFILE==='1',process.env.XL18_RANGES==='1')
  await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'))
}
