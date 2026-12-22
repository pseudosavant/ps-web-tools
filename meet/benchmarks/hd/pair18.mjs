// Lab only. Compare two draws on the same frame and render target. Never
// insert a readback or a synchronization point between the draws.
import assert from 'node:assert/strict'
import {blur18} from './blur18.mjs'
import {change,profile18} from './profile18.mjs'

function block(source,start,end) {
  const i=source.indexOf(start), j=source.indexOf(end)
  assert.ok(i>=0 && j>i && source.lastIndexOf(start)===i && source.lastIndexOf(end)===j,
    'Expected unique comparison boundaries for '+start)
  return source.slice(i,j)
}

function webgpu(source,base) {
  const swap=(needle,value)=>{source=change(source,needle,value)}
  const isolate=block(base,'const isolate =','const blur =').replace('const isolate =','const isolateBase18 =')
  const finish=block(base,'function composite(useBlur)','export async function createGpuEffect')
    .replace('function composite(useBlur)','function compositeBase18(useBlur)')
  swap('const isolate =',isolate+finish+'const isolate =')
  swap("const useBlur = mode === 'blur'",`const useBlur = mode === 'blur'
    if (!useBlur) throw Error('Paired measurements require blur')`)
  swap('const resources = (program, ...items) =>',`pipeline(compositeBase18(useBlur), gpu.canvasFormat)
    pipeline(isolateBase18)
    const resources = (program, ...items) =>`)
  swap('[ingest, refine, finish, reduce, across, down]',
    '[ingest, refine, finish, reduce, across, down, finishBase18, reduceBase18]')
  // Automatic layouts belong to their own pipeline. Build the second set
  // of groups on each resize, reusing exactly the same texture views.
  swap('let source, reduced, temp,',`let finishBase18Groups, reduceBase18Groups
    let source, reduced, temp,`)
  for (const name of ['reduce','finish']) {
    const args='camera, sampler, mask'+(name==='reduce'?'':', ...(scene ? [scene] : [])')
    const groups=key=>key+'Groups = masks.map(mask => resources('+key+', '+args+'))'
    swap(groups(name),groups(name+'Base18')+'\n      '+groups(name))
  }
  // Mirror the existing ping-pong history index. A single view is shared
  // even for the display texture, which must only be acquired once.
  swap('function draw(encoder, program, group, view) {',`function pair18(encoder, view, base, baseGroup, candidate, group, label) {
      if (!index) draw(encoder, base, baseGroup, view, label)
      draw(encoder, candidate, group, view)
      if (index) draw(encoder, base, baseGroup, view, label)
    }
    function draw(encoder, program, group, view, label18) {`)
  swap('const stage = typeof risk18','const stage = label18 ? label18 : typeof risk18')
  swap('draw(encoder, reduce, reduceGroups[index], reduced.createView())',
    "pair18(encoder, reduced.createView(), reduceBase18, reduceBase18Groups[index], reduce, reduceGroups[index], 'isolateBase')")
  swap('draw(encoder, finish, finishGroups[index], gpu.getCurrentDisplayTexture().createView())',
    "pair18(encoder, gpu.getCurrentDisplayTexture().createView(), finishBase18, finishBase18Groups[index], finish, finishGroups[index], 'compositeBase')")
  return source
}

// Both GL draws include the same program setup. Move the next timing mark
// to the end of each pair so unrelated setup does not enter the second sample.
function pairGL18(gl,label,base,candidate,uniform) {
  const passes=[base,candidate], labels=[label+'Base',label]
  const locations=passes.map(p=>p.uniform(uniform))
  return (first,x,y,target,...textures)=>{
    for(let i=0;i<2;i++) {
      const slot=first^i
      globalThis.trace18.mark(labels[slot])
      gl.useProgram(passes[slot].program)
      gl.uniform2f(locations[slot],x,y)
      passes[slot].draw(target,...textures)
    }
  }
}

function webgl(source,base) {
  const swap=(needle,value)=>{source=change(source,needle,value)}
  const isolate=block(base,'function downsample(gl, exclude)','function backgroundBlur(gl)')
    .replace('function downsample(','function downsampleBase18(')
  const finish=block(base,'const finish = pass(gl,','const crop = finish.uniform')
    .replace('const finish =','const finishBase18 =')
  swap('function backgroundBlur(gl)',pairGL18.toString()+'\n\n'+isolate+'function backgroundBlur(gl)')
  swap("const sampleStep = isolate.uniform('stepUV')",
    "const isolatePair18 = pairGL18(gl,'isolate',downsampleBase18(gl, true),isolate,'stepUV')")
  swap('return (source, matte, width, height, strength) =>',
    'return (source, matte, width, height, strength, first18) =>')
  swap("globalThis.trace18.mark('horizontal')",'')
  swap(block(source,'gl.useProgram(isolate.program)','gl.useProgram(blur.program)'),
    `isolatePair18(first18, .25 / w, .25 / h, a, source, matte)
    globalThis.trace18.mark('horizontal')
    `)
  swap("const crop = finish.uniform('crop')",finish+`if (!blur) throw Error('Paired measurements require blur')
    const finishPair18 = pairGL18(gl,'composite',finishBase18,finish,'crop')
    let first18 = 0`)
  swap('blur(source, matte, w, h, strength)','blur(source, matte, w, h, strength, first18)')
  swap("trace.mark('present')",'')
  swap(block(source,"trace.mark('composite')",'for (let i = 0; i < 3; i++) gl.bindSampler(i, null)'),
    `finishPair18(first18, Math.min(1, aspect), Math.min(1, 1 / aspect), null, source, matte, backdrop)
        trace.mark('present')
        first18 ^= 1
        `)
  return source
}

export async function compare18(trial,dir,opts,baseline) {
  const wg=!!opts.gpu
  const file=wg?'longpipe-webgpu.js':'longpipe-webgl.js'
  const source=trial.get(file)
  assert.ok(typeof baseline==='string' && typeof source==='string','Expected pre-blur and profiled renderer sources')
  const modes=opts.blur18?.split('+')??[]
  assert.ok(modes.every(k=>['cover18','edge18','cofactor18'].includes(k) || (wg && k==='sample18')),
    'Pair only the unchanged-target blur and coverage variants')
  assert.ok(!opts.layout && !opts.dual && !opts.correction && !opts.wg18 && !opts.ingest18 && !opts.queue18,
    'Pair only standard, unstaged renderer layouts')
  // Fail closed on a stale source snapshot or a missing timing hook. Only
  // compare the renderer, allowing model and worker overrides elsewhere.
  const expected=new Map([[file,modes.length?blur18(baseline,opts.blur18,file):baseline]])
  await profile18(expected,dir,wg)
  assert.ok(source===expected.get(file),'Expected the profiled candidate for this exact baseline')
  trial.set(file,wg?webgpu(source,baseline):webgl(source,baseline))
}
