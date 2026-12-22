// Research only. All changes to the actual renderer are made in memory.
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
import {uncertaintyGLSL} from './uncertainty16.js'

export async function settings16(flags,lab) {
  const result={}
  const keys=flags.split('+')
  for (const part of keys) {
    const key=part.match(/^k(2|3|4|6|8)(full|mid)?$/)
    if(key) {
      assert.ok(!result.dual,'Multiple refresh periods')
      const shape=key[2]==='full'?[1280,768]:key[2]==='mid'?[896,512]:[1024,640]
      const dual={shape,period:Number(key[1]),policy:'all',flow:keys.includes('flow'),wide:keys.includes('wide'),
        red:keys.includes('red'),guard:keys.includes('guard'),fresh:keys.includes('fresh')}
      if(keys.includes('amb')) dual.policy='amb'
      if(keys.includes('risk')||keys.includes('hybrid')) {
        const fit = JSON.parse(await readFile(resolve(lab,'uncertain',keys.includes('shift')?'shift.json':keys.includes('plain')?'uncertainty.json':'hybrid.json'),'utf8'))
        Object.assign(dual,{policy:keys.includes('risk')?'risk':'hybrid',
          risk:uncertaintyGLSL(fit),lo:fit.thresholds['30'],hi:fit.thresholds['10']})
      }
      result.dual=dual
    } else if (['gpu','packed','head','dots','all8','link','dotHead','shipped'].includes(part)) result.gpu=part
    else if (/^e[A-Z][a-zA-Z0-9]*$/.test(part)) {
      assert.ok(!result.encoder)
      result.encoder=part[1].toLowerCase()+part.slice(2)
    } else if (['track','auto','ahead','pace','free','zero','fast','buffer'].includes(part)) {
      result.delivery??=[]
      result.delivery.push(part)
    } else assert.ok(['all','flow','wide','amb','risk','hybrid','control','plain','shift','guard','fresh','red'].includes(part),'Unknown flag '+part)
  }
  assert.ok(!(result.dual && result.gpu),'Dual network requires WebGL')
  assert.ok(!(result.gpu && result.delivery?.includes('track')),'Generator trial requires WebGL')
  return result
}

function swap(source,before,after) {
  assert.equal(source.split(before).length,2,'Missing unique site '+before)
  return source.replace(before,()=>after)
}

export function dualRenderer(source,settings) {
  source="import {dual16,anchorWeights} from './benchmarks/hd/dual16.js'\n"+source
  source=swap(source,'export function createGpuEffect','export async function createGpuEffect')
  source=swap(source,'const resize = downsample(gl, false)',`const resize = downsample(gl, false)
    const dual=dual16({gpu,pass,target,sampler,lib,resize,width,height,weights:await anchorWeights(),settings:${JSON.stringify(settings)}})
    let restart=true`)
  source=swap(source,'resetHistory() { history.reset?.() }','resetHistory() { history.reset?.(); restart=true }')
  source=swap(source,'        network.run()',`        const key=dual.choose(performance.now(),restart||resized)
        globalThis.anchor16=!!key
        restart=false
        if(!key) network.run()`)
  source=source.replace(/(const|let) matte = history\.run\(\)/,'let matte = key ? null : history.run()')
  source=swap(source,'for (let i = 0; i < 3; i++) gl.bindSampler(i, sampler)',`for (let i = 0; i < 3; i++) gl.bindSampler(i, sampler)
        matte=dual.run(source,matte,inputWidth,inputHeight)`)
  return source
}

export async function overrides16(trial,opts,dir) {
  const load=async name=>trial.get(name)??await readFile(resolve(dir,name),'utf8')
  if(opts.encoder) trial.set('vendor/background-effects/longpipe/model_small.f16.bin',await readFile(resolve(process.env.LAB,'encoder',opts.encoder+'.bin')))
  if(opts.dual) trial.set('longpipe-webgl.js',dualRenderer(await load('longpipe-webgl.js'),opts.dual))
  if(opts.gpu) {
    let worker=await load('longpipe-worker.js')
    if(worker.includes("data.backend === 'webgl' && long >= 576")) worker=swap(worker,"data.backend === 'webgl' && long >= 576 && long < 1024","long >= 576 && long < 1024")
    worker=swap(worker,'settings.width = width',"if(!effect.integer) throw Error('Unexpected integer fallback')\n  settings.width = width")
    trial.set('longpipe-worker.js',worker)
    trial.set('longpipe-integer.js',await packed16(opts.gpu))
  }
  if(opts.delivery) await delivery16(trial,load,opts.delivery)
  if(process.env.SUITE==='call') {
    const worker=await load('longpipe-worker.js')
    trial.set('longpipe-worker.js',swap(worker,'self.postMessage({ output,','self.postMessage({ output, anchor16:globalThis.anchor16,'))
    const controller=await load('longpipe-effects.js')
    trial.set('longpipe-effects.js',swap(controller,'pending.resolve(output)',`
      if(output) {
        globalThis.delivery16 ??= []
        globalThis.delivery16.push([performance.now(),data.anchor16])
      }
      pending.resolve(output)`))
  }
}

export async function packed16(mode) {
  if(mode.endsWith('17')) {
    const {integer17}=await import('./trial17.mjs')
    const source=await integer17(mode)
    assert.ok(source,'Unknown kernel combination')
    return source
  }
  if(mode==='shipped') return readFile(new URL('../../longpipe-integer.js',import.meta.url),'utf8')
  const {variant,beta15Integer}=await import('./kernels16.mjs')
  const kernels={gpu:'int',packed:'compact',head:'compact+head',dots:'compact+dot',
    all8:'compact+dot+link+head',link:'compact+link+head',dotHead:'compact+dot+head'}
  assert.ok(Object.hasOwn(kernels,mode))
  return variant(beta15Integer(),kernels[mode])
}

// Compare only the presentation path. The test still fails closed if the
// renderer cannot supply a processed image. The overrides never ship.
async function delivery16(trial,load,options) {
  const has=key=>options.includes(key)
  let source=await load('background-effects.js')
  if(has('track')) {
    const effect=await load('longpipe-effects.js')
    trial.set('longpipe-effects.js',swap(effect,
      'output?.width && output.height && output.width === pending.width && output.height === pending.height',
      'output instanceof VideoFrame && output.displayWidth === pending.width && output.displayHeight === pending.height'))
    trial.set('longpipe-webgl.js',swap(await load('longpipe-webgl.js'),'return canvas.transferToImageBitmap()',
      'return new VideoFrame(canvas,{ timestamp:frame.timestamp ?? Math.round(performance.now()*1000) })'))
    source=swap(source,'let outputTrack','let outputTrack, writer16')
    source=swap(source,'outputTrack?.stop()', 'void writer16?.close().catch(()=>{}); outputTrack?.stop()')
    source=swap(source,'resize(frames.canvas, firstFrame.width, firstFrame.height)','resize(frames.canvas, firstFrame.displayWidth, firstFrame.displayHeight)')
    source=swap(source,'outputTrack = frames.canvas.captureStream(frames.manual ? 0 : maxOutputFrameRate).getVideoTracks()[0]',
      "outputTrack = new MediaStreamTrackGenerator({kind:'video'}); writer16 = outputTrack.writable.getWriter()")
    source=swap(source,'frames.present(firstFrame)','await writer16.write(firstFrame)')
    source=swap(source,'function present(result, frameInterval) {','async function present(result, frameInterval) {')
    source=swap(source,'frames.present(result)','await writer16.write(result)')
    source=swap(source,'if (frames.manual) outputTrack.requestFrame()','')
    source=source.replaceAll('if (!lifetime.aborted) present(result, frameInterval)','if (!lifetime.aborted) await present(result, frameInterval)')
  }
  if(has('auto')) {
    source=swap(source,'frames.canvas.captureStream(frames.manual ? 0 : maxOutputFrameRate)','frames.canvas.captureStream()')
    source=swap(source,'if (frames.manual) outputTrack.requestFrame()','')
  }
  if(has('ahead')) {
    source=swap(source,'frames.present(result)\n    if (frames.manual) outputTrack.requestFrame()',
      'if (frames.manual) outputTrack.requestFrame()\n    frames.present(result)')
  }
  if(has('pace')) {
    source=swap(source,'let frameSchedule','let frameSchedule, due16 = 0')
    source=swap(source,'        rendering = false',`        rendering = false
        const slack = due16-performance.now()
        if (slack>1 && slack<frameInterval) await new Promise(resolve=>setTimeout(resolve,slack))
        due16=Math.max(performance.now()+frameInterval*.83,Math.min(due16+frameInterval,performance.now()+frameInterval))`)
  }
  if(has('fast')) {
    const worker=await load('longpipe-worker.js')
    trial.set('longpipe-worker.js',swap(worker,'++frames % 4 === 0','++frames % 8 === 0'))
  }
  trial.set('background-effects.js',source)
}
