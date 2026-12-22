import test from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {resolve} from 'node:path'
import {stats18} from './timed18.js'
import {differences18} from './rgb18.js'
import {profile18} from './profile18.mjs'
import {wgShaders18,wgStage18} from './wgstage18.mjs'
import {instrumentGPU} from './wg-lab.mjs'
import {settings18,trialSettings18,override18} from './trial18.mjs'
import {beta17} from './source18.mjs'

const dir=fileURLToPath(new URL('../../',import.meta.url))
const source=()=>readFile(resolve(dir,'longpipe-webgpu.js'),'utf8')

test('matte probes bypass color shortcuts and keep the live compositor intact',async()=>{
  const raw=await source()
  assert.ok(raw.includes('${endpoints}'))
  for(const suite of ['mask','video']){
    const mask=instrumentGPU(raw,suite)
    assert.ok(!mask.includes('${endpoints}'))
    assert.ok(mask.includes('return vec4f(vec3f(a),1.);'))
  }
  assert.ok(instrumentGPU(raw,'burst').includes('${endpoints}'))
})

test('batch statistics use all eight frames and reject incomplete values',()=>{
  assert.deepEqual(stats18([4,0,1,2]),{mean:1.75,median:1.5,p90:4})
  assert.throws(()=>stats18([]))
  assert.throws(()=>stats18([1,NaN,2]))
  assert.throws(()=>stats18([1,-1]))
})

test('paired image errors count opaque channels, regions, and seams independently',()=>{
  const bytes=new Uint8ClampedArray(1024*4)
  for(let x=3;x<bytes.length;x+=4)bytes[x]=255
  const actual=bytes.slice()
  actual[0]=21
  actual[4*512+1]=3
  actual[4*970+2]=2
  const region=new Uint8Array(1024)
  region[0]=1
  region[512]=2
  region[970]=3
  const values=differences18(bytes,actual,region,1024)
  assert.equal(values.seams.max,3)
  assert.equal(values.edge.mae,7)
  assert.equal(values.foreground.mae,1)
  assert.equal(values.background.max,2)
  assert.equal(values.all.max,21)
  assert.equal(values.all.n,3072)
  actual[3]=0
  assert.throws(()=>differences18(bytes,actual,region,1024))
})

test('training weights, fixture names and timing options remain local and explicit',async()=>{
  await assert.rejects(settings18('fit18-../test+stage','.'))
  await assert.rejects(settings18('control+wgStage18','.'))
  await assert.rejects(settings18('control+half18','.'))
  assert.throws(()=>trialSettings18({SUITE:'call',STUDY18:'rgb'},new Map()))
  assert.throws(()=>trialSettings18({SUITE:'burst',STUDY18:'rgb',RGB18:'../foo'},new Map()))
  const assets=new Map()
  const timing=trialSettings18({SUITE:'burst',STUDY18:'profile',MOVE18:'1',BURST16:'.'},assets)
  assert.equal(timing.sources.length,8)
  assert.equal(assets.size,8)
  assert.equal(timing.profile,true)
  const trial=new Map()
  await override18(trial,await settings18('shipped+edge18','.'),dir,{rgb:true})
  assert.match(trial.get('longpipe-worker.js'),/reference18\.resetHistory\(\)/)
  assert.equal(trial.get('reference18.js'),await source())
  assert.notEqual(trial.get('reference18.js'),trial.get('longpipe-webgpu.js'))
})

test('WebGPU stages apply to every rendered mask consumer and leave temporal state at the input grid',()=>{
  const risk={rows:Array(8).fill(Array(10).fill(.05)),radii:[2],bias:0}
  const layer=(a,b)=>({w:Array(b).fill(Array(a).fill(.125)),b:Array(b).fill(.25)})
  const model={layers:[layer(12,8),layer(8,1)],rings:2,stats:4,extra:.1,gate:.05}
  const original=beta17('longpipe-webgpu.js')
  for(const half of [true,false]){
    const fit=wgShaders18(risk,model,{half})
    assert.equal(fit.lift.includes('vec4h'),half)
    assert.match(fit.lift,/risk<=0.050000000/)
    assert.match(fit.lift,/adjust\(p,rgb,raw,a,risk\)/)
    const live=wgStage18(original,fit)
    const replay=wgStage18(instrumentGPU(original,'video'))
    for(const text of [live,replay]) {
      assert.equal(text.split('= shown18.map(').length-1,4)
      assert.ok(text.indexOf('draw(encoder, refine,')<text.indexOf('draw(encoder,lift18,'))
      assert.match(text,/let a = guided\(uv, color\)/)
      assert.ok(text.includes('const smoothing = masks.map('))
      assert.ok(text.includes('const riskGroups=masks.map('))
      assert.ok(!text.includes('let a = refineDetail('))
    }
    assert.match(replay,/vec3f\(a\),1\./)
  }
  assert.throws(()=>wgShaders18(risk,{...model,gate:NaN}))
})

test('the lab attaches GPU query reads only to synchronized worker batches',async()=>{
  for(const wg of [false,true]){
    const renderer=wg?'longpipe-webgpu.js':'longpipe-webgl.js'
    const trial=new Map([[renderer,beta17(renderer)]])
    await profile18(trial,dir,wg)
    const worker=trial.get('longpipe-worker.js')
    assert.match(worker,/finish \? await globalThis\.trace18\.collect\(\)/)
    assert.ok(worker.indexOf('gpuMs = performance.now() - batchStart')<worker.indexOf('trace18.collect()'))
    if(wg)assert.match(trial.get('longpipe-webgpu.js'),/timestampWrites:trace.pass\(stage\)/)
    else assert.match(trial.get('longpipe-webgl.js'),/trace.mark\('inference'\)/)
  }
})

test('recorded frame import methods keep a distinct paired reference',async()=>{
  // Match the renderer supplied by pin18 for the original input trials.
  const original=beta17('longpipe-webgpu.js')
  for (const mode of ['single18','external18','resize18']) {
    const trial=new Map([['longpipe-webgpu.js',original]])
    const opts=await settings18('shipped+'+mode,'.')
    await override18(trial,opts,dir,{rgb:true})
    const gpu=trial.get('longpipe-webgpu.js')
    assert.equal(trial.get('reference18.js'),original)
    assert.equal(gpu.includes('device.importExternalTexture'),mode!=='single18')
    assert.equal(gpu.includes('textureSampleBaseClampToEdge'),mode!=='single18')
    assert.equal(gpu.includes('outputSize18'),mode==='single18')
    assert.equal(gpu.includes('source.createView()'),mode!=='external18')
    assert.ok(trial.get('longpipe-worker.js').includes('effect.resetHistory()'))
    if(mode!=='external18')assert.match(trial.get('longpipe-worker.js'),/reference18.render\(cameraSource\(frame,data.size\)/)
  }
  await assert.rejects(settings18('control+single18','.'))
  await assert.rejects(settings18('shipped+external18+resize18','.'))
  await assert.rejects(settings18('shipped+dual18+single18','.'))
})

test('label reference and YUV trials cannot be mixed or downscaled silently',async()=>{
  const base={BURST16:'.',LAB:'.',SUITE:'burst',STUDY18:'rgb',RGB18:'camera-6-00',
    LEVELS18:'low,very-high',HD_OUTPUT:'1',OPTICS18:'1'}
  const assets=new Map()
  const s=trialSettings18(base,assets)
  assert.equal(assets.size,4)
  assert.ok(s.sources[0].targets.low.endsWith('camera-6-00-low'))
  assert.throws(()=>trialSettings18({...base,HD_OUTPUT:'0'},new Map()))
  assert.throws(()=>trialSettings18({...base,I42018:'1'},new Map()))
  const trial=new Map()
  await override18(trial,await settings18('shipped','.'),dir,s)
  assert.ok(!trial.has('reference18.js'))
  assert.ok(trial.get('longpipe-worker.js').includes('effect.resetHistory()\n    const started'))
})
