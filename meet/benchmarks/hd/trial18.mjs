// Local-only research options. No network or application settings.
import {readFile} from 'node:fs/promises'
import {resolve} from 'node:path'
import assert from 'node:assert/strict'
import {settings17} from './trial17.mjs'
import {uncertaintyGLSL} from './uncertainty16.js'
import {temporalShader18,temporalPass18} from './temporal18.mjs'
import {profile18,change} from './profile18.mjs'
import {wgShaders18,wgStage18,drives18} from './wgstage18.mjs'
import {gl18,glModes18} from './gl18.mjs'
import {kernel18,kernelModes18,baseline18} from './kernel18.mjs'
import {queue18,queueModes18} from './queue18.mjs'
import {inputs18,ingest18} from './input18.mjs'
import {blurModes18 as modes,blur18} from './blur18.mjs'
export async function settings18(flags,lab) {
  const parts=flags.split('+')
  const models=parts.filter(k=>k.startsWith('fit18-'))
  const blur=parts.filter(k=>modes.includes(k))
  const gl=parts.filter(k=>glModes18.includes(k))
  const kernels=parts.filter(k=>kernelModes18.includes(k))
  const ingest=parts.filter(k=>inputs18.includes(k))
  const queue=parts.filter(k=>queueModes18.includes(k))
  const lift=parts.filter(k=>/^lift(75|100|125|150|200)$/.test(k))
  const wg=parts.includes('wgStage18')
  assert.ok(!lift.length || (wg && lift.length===1))
  const drives=parts.filter(k=>drives18.includes(k))
  assert.ok(!drives.length || wg && drives.length===1)
  const paired=parts.includes('paired18')
  const half=parts.includes('half18')
  const activated=parts.includes('activated18')
  assert.ok(!half || wg,'Half precision requires the WebGPU stage')
  assert.ok(models.length<=1 && new Set(parts).size===parts.length,'Duplicate settings')
  const rest=parts.filter(k=>!drives.includes(k) && !gl.includes(k) && !lift.includes(k) && !kernels.includes(k) && !queue.includes(k) && !ingest.includes(k) && !blur.includes(k) && !models.includes(k) && !['wgStage18','half18','activated18','paired18'].includes(k))
  if(models.length) {
    assert.match(models[0],/^fit18-[a-zA-Z0-9_-]+$/)
    assert.ok(!rest.some(k=>['tiny','motion','rapid','balanced','detail','narrow','crisp','guarded','careful'].includes(k)))
  }
  const s=await settings17(rest.join('+') || 'control',lab)
  if(models.length) {
    const model=models[0].slice('fit18-'.length)
    const fit=JSON.parse(await readFile(resolve(lab,'staged',model+'.json'),'utf8'))
    assert.ok(!s.gpu && !s.dual,'Independent fit requires WebGL or wgStage18')
    const risk=JSON.parse(await readFile(resolve(lab,'uncertain/hybrid.json'),'utf8'))
    s.correction={level:parts.includes('stage'),map:uncertaintyGLSL(risk)}
    if(fit.temporal18) {
      assert.ok(s.correction.level,'The temporal fit needs the intermediate stage')
      s.correction.temporal18=true
    }
    s.correction.local=temporalShader18(fit,{gate:parts.includes('dense')?0:parts.includes('sparse')?1.8:parts.includes('open')?.5:1,
      gain:parts.includes('light')?.5:1})
  }
  if(wg) {
    assert.ok(s.correction?.level && !s.dual && !s.layout,'WebGPU correction requires +stage')
    const local=parts.find(k=>['tiny','motion','rapid','balanced','detail','narrow','crisp','guarded','careful'].includes(k))
    const file=models.length?'staged/'+models[0].slice(6):'local/'+({narrow:'sparse',guarded:'guard'}[local]||local)
    const read=async name=>JSON.parse(await readFile(resolve(lab,name+'.json'),'utf8'))
    s.wg18=wgShaders18(await read('uncertain/hybrid'),await read(file),{
      half,drive:drives[0],scale:lift.length?Number(lift[0].slice(4))/100:1.5,gate:parts.includes('dense')?0:parts.includes('sparse')?1.8:parts.includes('open')?.5:1,
      gain:parts.includes('light')?.5:1})
    s.gpu='shipped'
    delete s.correction
  }
  if(gl.length){
    assert.ok(!s.gpu && !paired,'GL experiments require the default graph')
    s.gl18=gl
  }
  if(paired)s.paired18=true
  if(kernels.length) {
    assert.ok(s.gpu==='shipped' && !s.layout && !s.alpha)
    s.kernels18=kernels.join('+')
  }
  if(queue.length){
    assert.ok(!s.delivery && !ingest.length)
    s.queue18=queue
  }
  if(ingest.length) {
    assert.ok(ingest.length===1 && s.gpu && !s.wg18 && !blur.some(k=>['tile18','dual18'].includes(k)))
    s.ingest18=ingest[0]
  }
  if(activated){
    assert.ok(!s.gpu,'Post-startup specialization requires WebGL')
    s.activated18=true
  }
  if(blur.length)s.blur18=blur.join('+')
  return s
}

export function trialSettings18(env,assets) {
  const experiment=env.STUDY18
  if(!experiment)return
  assert.equal(env.SUITE,'burst')
  assert.ok(['speed','profile','rgb'].includes(experiment))
  const sources=[]
  const dynamic=env.MOVE18==='1'
  const optics=env.OPTICS18==='1',yuv=env.I42018==='1'
  if(optics || yuv)assert.equal(experiment,'rgb')
  if(optics)assert.ok(env.HD_OUTPUT==='1' && !yuv,'Optics references are 1080p RGB')
  const levels=env.LEVELS18?.split(',')??(experiment==='rgb'?['very-low','low','medium','high','very-high']:['low','very-high'])
  assert.ok(new Set(levels).size===levels.length && levels.every(x=>['very-low','low','medium','high','very-high'].includes(x)))
  const fixture=(name,path)=>{
    const key='fixture/'+name
    assets.set(key,path)
    return './'+key
  }
  if(experiment==='rgb') {
    // The fixture selector uses only locally prepared evaluation samples.
    const sets=env.RGB18?.split(',')??['camera-6-00','camera-12-03','camera-13-05','camera-14-07']
    for(const id of sets) {
      const cam=/^camera-(6|12|13|14)-[0-9]{2}$/.test(id)
      assert.ok(cam || /^v[0-9]+-[0-9]{2}$/.test(id),'Invalid fixture')
      const base=cam?resolve(env.BURST16,'data/hd'):resolve(env.FIXTURES_ROOT)
      const source={id,image:fixture(id,resolve(base,id+'.png')),mask:fixture(id+'-mask',resolve(base,id+'-alpha.png'))}
      if(yuv) source.yuv=fixture(id+'-yuv',resolve(env.LAB,'optics',id+'.i420'))
      if(optics) {
        source.targets={}
        for(const level of levels){
          assert.ok(['low','very-high'].includes(level))
          const name=id+'-'+level
          source.targets[level]=fixture(name,resolve(env.LAB,'optics',name+'.png'))
        }
      }
      sources.push(source)
    }
  } else {
    for(let i=0;i<(dynamic?8:1);i++) {
      const id='camera-6-0'+i
      sources.push(fixture(id,resolve(env.BURST16,'data/hd',id+'.png')))
    }
  }
  const target=env.SHAPE18
  const replace=env.REPLACE18==='1'
  if(target || replace) {
    assert.ok(experiment==='rgb' && !optics && !yuv,'Use RGB pairs for alternate output shapes and backgrounds')
    if(target)assert.ok(['1080x1920','720x1280','1440x1080','960x720','1918x1080','1278x720'].includes(target))
  }
  return {profile:experiment==='profile',rgb:experiment==='rgb',sources,levels,optics,target,replace}
}

export async function override18(trial,opts,dir,settings) {
  const read=async file=>trial.get(file)??await readFile(resolve(dir,file),'utf8')
  const renderer=opts.gpu?'longpipe-webgpu.js':'longpipe-webgl.js'
  if(opts.kernels18)trial.set('longpipe-integer.js',kernel18(await baseline18(),opts.kernels18))
  if(opts.correction?.temporal18)await temporalPass18(trial,dir)
  if(opts.activated18) {
    assert.ok(settings && !settings.rgb,'Specialization control requires a synchronized batch run')
    const worker='longpipe-worker.js'
    trial.set(worker,change(await read(worker),'if (data.warmup) effect.resetHistory()',`
    if (settings.benchmark && frames===1) {
      if(!effect.optimize) throw Error('WebGL specialization unavailable')
      const limit=performance.now()+10000
      while(effect.optimize()) {
        if (performance.now()>limit)throw Error('WebGL specialization timeout')
        await new Promise(resolve=>setTimeout(resolve,2))
      }
      effect.optimize=undefined
    }
    if (data.warmup) effect.resetHistory()`))
  }
  if(settings?.optics) {
    const worker='longpipe-worker.js'
    trial.set(worker,change(await read(worker),'const started = settings.measure',
      'effect.resetHistory()\n    const started = settings.measure'))
  } else if(settings?.rgb) {
    // A second renderer uses exactly the same inputs and weights. Reset
    // temporal state for each image so elapsed wall time has no effect.
    const raw=await read(renderer)
    trial.set('reference18.js',opts.wg18?wgStage18(raw,opts.wg18):raw)
    const worker='longpipe-worker.js',controller='longpipe-effects.js'
    let s=await read(worker)
    s=change(s,'let effect','let effect,reference18')
    s=change(s,'effect?.close()',`effect?.close()
  reference18?.close()
  const raw18=await import('./reference18.js')
  reference18=await raw18.createGpuEffect({...settings,width,height,lib})
  if (settings.backend==='webgpu' && !reference18.integer)throw Error('Reference lost integer graph')`)
    s=change(s,'const started = settings.measure',`reference18.resetHistory()
    effect.resetHistory()
    const started = settings.measure`)
    const post = s.match(/self\.postMessage\(\{ output, width: settings\.width, height: settings\.height, gpuMs(?:,\s+packed: effect\.integer === true)? \}, \[output\]\)/)
    assert.ok(post, 'Expected the rendered frame message')
    s=change(s,post[0],
      `const expected=await reference18.render(source,data.strength,data.size)
    try {
      await reference18.sync()
      self.postMessage({output,expected,width:settings.width,height:settings.height,gpuMs},[output,expected])
    } finally {expected.close()}`)
    trial.set(worker,s)
    trial.set(controller,change(await read(controller),'pending.resolve(output)',
      'if(data.expected)globalThis.expected18=data.expected\n    pending.resolve(output)'))
  }
  const baseline=opts.paired18 && await read(renderer)
  if(opts.blur18) {
    trial.set(renderer,blur18(await read(renderer),opts.blur18,renderer))
  }
  if(opts.wg18)trial.set(renderer,wgStage18(await read(renderer),opts.wg18))
  if(opts.ingest18) {
    assert.ok(!settings?.profile,'Compare import variations without timestamp instrumentation')
    ingest18(trial,await read(renderer),await read('longpipe-worker.js'),opts.ingest18,settings?.rgb && !settings.optics)
  }
  if(opts.queue18)await queue18(trial,dir,opts.queue18)
  if(settings?.profile)await profile18(trial,dir,!!opts.gpu)
  if(opts.paired18) {
    assert.ok(settings?.profile,'Paired draws require timing mode')
    const {compare18}=await import('./pair18.mjs')
    await compare18(trial,dir,opts,baseline)
  }
  if(opts.gl18)await gl18(trial,dir,opts.gl18)
}
