import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {beta17} from './source18.mjs'
import {fileURLToPath} from 'node:url'
import {resolve} from 'node:path'
import {spawnSync} from 'node:child_process'
import test from 'node:test'
import {TIER_CONFIG,TierModel} from '../../vendor/background-effects/longpipe/model.js'
import {videoExperiment} from './experiments.mjs'
import {trialModules} from './trial14.mjs'
import {overrides16} from './trial16.mjs'
import {settings18,override18} from './trial18.mjs'
import {instrumentGPU} from './wg-lab.mjs'
import {wgStage18} from './wgstage18.mjs'
import {xlOptions18,xlKernel18,xlRenderer18,xlTrial18,xlShapes18,xlGrids18} from './xl18.mjs'
import {graphXL18,skipRanges18} from './xl18-graph.mjs'
import {extrasXL18,partsXL18} from './xl18-kernels.mjs'
import {accumulate18,fitRunner18} from './xl18-fit.mjs'
import {depthXL18,expansionXL18,shrinkXL18,slimPlan18} from './xl18-slim.mjs'
import {matrixModes18} from './xl18-matrix.mjs'
import {historyXL18} from './xl18-memory.mjs'
import {historyWGSL} from '../../longpipe-history-wg.js'
import {captureRidge18,fitRidge18,ridgeRunner18} from './xl18-ridge.mjs'

const dir=fileURLToPath(new URL('../../',import.meta.url))
const source=async name=>readFile(resolve(dir,name),'utf8')
const layers=await readFile(resolve(dir,'vendor/background-effects/longpipe/model_xl.packed.bin'))
const header=JSON.parse(layers.toString('utf8',8,8+layers.readUInt32LE(4)))
// Reproduce the packed package's real shapes without unpacking weights or
// running the expensive coefficient conversion for each simulated launch.
function zeros(obj) {
  if(obj.bits)return {weights:new Uint16Array(obj.count),bias:new Uint16Array(obj.biases)}
  if(Array.isArray(obj))return obj.map(zeros)
  return Object.fromEntries(Object.entries(obj).map(([k,x])=>[k,zeros(x)]))
}
const weights=zeros(header)

async function prepare(mode,fit) {
  const code=(await xlKernel18(mode,fit)).replace('const weights = floats(layer.weights)',
    'return [storage(gpu,layer.weights.length/4),storage(gpu,channels*3)]')
  return import('data:text/javascript;base64,'+Buffer.from(`
    const GPUBufferUsage={STORAGE:1}
    const globalThis={Float16Array,navigator:{gpu:{wgslLanguageFeatures:new Set(['packed_4x8_integer_dot_product'])}}}
    ${code}`).toString('base64'))
}

function trace(graph,width,height,mode='xlWide18') {
  const has=k=>partsXL18(mode).flags.includes(k)
  const omitted=Number(mode.match(/xl(?:Skip|Ridge|Halo)(\d+)/)?.[1]??0)
  const ridge=/xl(?:Ridge|Halo)/.test(mode)
  const calls=[],dispatches=[]
  const pass={
    setPipeline(p){this.shader=p.shader},
    setBindGroup(){},
    dispatchWorkgroups(x,y,z){
      assert.ok([x,y,z].every(v=>Number.isInteger(v) && v>0 && v<=65535))
      calls.push(this.shader)
      dispatches.push({code:this.shader,x,y,z})
    }
  }
  const device={
    features:new Set(['shader-f16']),
    createBuffer:({size})=>({size,getMappedRange:()=>new ArrayBuffer(size),unmap(){}}),
    createShaderModule:({code})=>({code}),
    createComputePipeline:({compute})=>({shader:compute.module.code,getBindGroupLayout(){}}),
    createBindGroup:({entries})=>{
      for(const item of entries)assert.ok(item.resource.buffer.size>0 && item.resource.buffer.size%4===0)
      assert.equal(new Set(entries.map(item=>item.resource.buffer)).size,entries.length)
      return {}
    }
  }
  const tensor=(h,w,c)=>({h,w,c,buffer:{size:h*w*c*2}})
  const down=(x,c)=>({output:tensor(x.h/2,x.w/2,c),run(){calls.push('vendor')}})
  const backend={canvas:{width,height},device,dtype:'f16',tensor,upload:x=>({buffer:{size:x.byteLength}}),
    ops:{DownAdapter:x=>down(x,4),Conv2d:(x,w,cfg)=>down(x,cfg.outChannels)},computePass:()=>pass,batch:f=>f()}
  assert.ok(graph.installIntegerKernels(backend))
  const config=TIER_CONFIG.xl
  const input=has('xlColor18')?{...tensor(height,width,2),c:4}:tensor(height,width,4)
  const model=new TierModel(backend,input,weights.base,weights.wrapper,config.wrapper,config.base)
  assert.deepEqual([model.output.w,model.output.h],[width,height])
  assert.equal(model.output.buffer.size,width*height*(has('xlAlpha18')?2:8))
  assert.deepEqual(model.encoderTaps.map(t=>t.c),[32,48,136,384])
  model.run()
  for(const code of calls)assert.doesNotMatch(code,/\$\{|NaN|undefined/)
  assert.equal(calls.filter(x=>x==='vendor').length,3-Number(has('xlStem18'))-Number(has('xlFold18')))
  assert.equal(calls.filter(x=>x.includes('array<mat3x2h>')).length,1)
  assert.equal(calls.filter(x=>x.includes('scales[id.x] = scale')).length,24-omitted)
  assert.equal(calls.filter(x=>x.includes('var<storage,read> hi:array<V>')).length,3)
  assert.equal(calls.filter(x=>x.includes('1./(1.+exp(-v))')).length,1)
  assert.equal(calls.length,112-Number(has('xlFold18'))-(ridge?3:4)*omitted)
  assert.equal(calls.filter(c=>c.includes('matrixXL:array')).length,ridge?omitted:0)
  assert.equal(calls.some(x=>x.includes('sum+=weights[0u]*')),has('xlStem18'))
  assert.equal(calls.some(x=>x.includes('var<workgroup> stemTile')),has('xlFold18'))
  assert.equal(calls.some(x=>x.includes('colors:array<V,324>')),has('xlCat18'))
  assert.equal(calls.some(x=>x.includes('colors:array<V,340>')),has('xlRGB18'))
  assert.equal(calls.some(x=>x.includes('team.y*1u')),has('xlShort18'))
  assert.equal(calls.some(x=>x.includes('var<workgroup> sums:array')),has('xlSplit18'))
  assert.equal(calls.some(x=>x.includes('var<workgroup> rowsXL:array')),has('xlStrip18'))
  assert.equal(calls.filter(x=>x.includes('let x=(id.x%')).length,has('xlFlat18')?6:Number(has('xlStrip18')))
  for(const shader of calls){
    const dims=shader.match(/@workgroup_size\(([\d, ]+)\)/)
    if(dims)assert.ok(dims[1].split(',').reduce((a,b)=>a*Number(b),1)<=256)
  }
  return dispatches
}

test('XL shape checks require the three exact 2x decoder transitions',()=>{
  const fit=videoExperiment('v1280_xl_streamHold')
  assert.equal(xlOptions18(fit,'xlWide18+edge18'),'shipped+edge18')
  assert.equal(fit.xl18,'xlWide18')
  assert.throws(()=>xlOptions18(videoExperiment('v896_xl_streamHold'),'xlPlan18'))
  assert.throws(()=>xlOptions18(videoExperiment('v640_deep_streamHold'),'xlPacked18'))
  assert.throws(()=>xlOptions18(fit,'xlPlan18+xlPacked18'))
  assert.equal(xlOptions18(fit,'control'),'control')
  const smaller=videoExperiment('v1280_xl_streamHold')
  assert.equal(xlOptions18(smaller,'xl1152+xlWide18'),'shipped')
  assert.deepEqual(smaller.shape,[1152,640])
  assert.throws(()=>xlOptions18(smaller,'xl1152+xlWide18'))
})

test('packed XL graph constructs for recorded shapes in both orientations',async()=>{
  for(const mode of ['xlPacked18','xlWide18','xlPlan18']) {
    const graph=await prepare(mode)
    for(const [w,h] of xlShapes18){
      trace(graph,w,h)
      trace(graph,h,w)
    }
  }
})

test('one replay shares the XL graph across multiple heights of the same width',async()=>{
  assert.equal(new Set(xlShapes18.map(k=>k.join('x'))).size,xlShapes18.length)
  const graph=await prepare('xlWide18')
  const unsupported={canvas:{width:1152,height:512},dtype:'f16',device:{features:new Set(['shader-f16'])}}
  assert.equal(graph.installIntegerKernels(unsupported),false)
  for(const [flag,[w,h]] of Object.entries(xlGrids18)){
    const cfg=videoExperiment('v1280_xl_streamHold')
    const result=xlOptions18(cfg,'xlWide18+'+flag)
    assert.equal(result,'shipped')
    assert.equal(cfg.xl18,'xlWide18')
    assert.deepEqual(cfg.shape,[w,h])
    cfg.study16=await settings18(result,'.')
    const trial=await trialModules(cfg,dir)
    await overrides16(trial,cfg.study16,dir)
    await override18(trial,cfg.study16,dir)
    await xlTrial18(trial,dir,cfg)
    assert.ok(trial.get('longpipe-worker.js').includes('const xl = long === '+w+' && short === '+h))
  }
  for(const flag of ['xlGrid1152x512','xlGrid1152x768+xl1152','xlGrid896x768+xlGrid1280x512']) {
    assert.throws(()=>xlOptions18(videoExperiment('v1280_xl_streamHold'),'xlWide18+'+flag))
  }
})

test('all eight XL experiments are isolated and compatible variants compose',async()=>{
  assert.throws(()=>partsXL18('xlShort18+xlSplit18'))
  assert.throws(()=>partsXL18('xlStem18+xlFloat18'))
  assert.throws(()=>partsXL18('xlWide18+xlFlat18+xlFlat18'))
  for(const mode of extrasXL18){
    const graph=await prepare(mode)
    trace(graph,896,512,mode)
    trace(graph,1280,768,mode)
  }
  for(const omit of ['xlSplit18','xlShort18']) {
    const mode=extrasXL18.filter(key=>key!==omit).join('+')
    const graph=await prepare(mode)
    for(const [w,h] of xlShapes18) {
      trace(graph,w,h,mode)
      trace(graph,h,w,mode)
    }
    const cfg=videoExperiment('v1280_xl_streamHold')
    assert.equal(xlOptions18(cfg,mode+'+xl1152+edge18'),'shipped+edge18')
    assert.equal(cfg.xl18,mode)
    assert.equal(xlOptions18(cfg,mode+'+motion+stage+wgStage18'),'motion+stage+wgStage18')
  }
})

test('XL input and reconstruction offsets cover the original nine taps in order',async()=>{
  const mode='xlStem18+xlCat18+xlRGB18'
  const graph=await prepare(mode)
  for(const [w,h] of [[1280,768],[512,896]]) {
    const records=trace(graph,w,h,mode)
    const stride=records.find(r=>r.code.includes('sum+=weights[0u]'))
    const taps=[...stride.code.matchAll(/(?:if\(([^)]*)\) )?\{\s*sum\+=weights\[(\d+)u\]\*src\[at ([+-]) (\d+)u\]/g)]
    assert.equal(taps.length,9)
    for(const x of [0,1,w/2-1])for(const y of [0,1,h/2-1]) {
      const indices=taps.filter(([,cond])=>(x || !cond?.includes('id.x')) && (y || !cond?.includes('id.y')))
        .map(([, ,k,sign,off])=>[Number(k),2*(y*w+x)+Number(sign+off)])
      const expected=[]
      for(let k=0;k<9;k++) {
        const u=x*2+k%3-1,v=y*2+Math.floor(k/3)-1
        if(u>=0 && v>=0 && u<w && v<h)expected.push([k,v*w+u])
      }
      assert.deepEqual(indices,expected)
    }
    for(const [lanes,rows] of [[1,16],[2,8]]) {
      const pitch=16*lanes+2,entries=pitch*(rows+2)
      const item=records.find(r=>r.code.includes('colors:array<V,'+entries+'>'))
      assert.equal(item.x*16*lanes,lanes===1?w/2:w)
      assert.equal(item.y*rows,lanes===1?h/2:h)
      const offsets=[...item.code.matchAll(/let i=at\+(\d+)u/g)].map(m=>Number(m[1]))
      assert.equal(offsets.length,9*lanes)
      for(let i=0;i<offsets.length;i++) {
        const k=i%9
        assert.equal(offsets[i],Math.floor(i/9)+Math.floor(k/3)*pitch+k%3)
      }
      assert.equal((rows-1)*pitch+15*lanes+offsets.at(-1),entries-1)
    }
  }
})

test('signed reductions visit every packed channel and spatial row exactly once',async()=>{
  for(const method of ['xlSplit18','xlShort18']) {
    const mode=method+'+xlStrip18+xlFlat18'
    const graph=await prepare(mode)
    for(const [w,h] of [[1280,768],[896,512]]) {
      for(const {code,x,y,z} of trace(graph,w,h,mode)) {
        const group=code.match(/@workgroup_size\((\d+),(\d+)\)/)
        if(!group)continue
        const width=Number(group[1]),rows=Number(group[2])
        const projection=code.match(/for\(var k=lane.y;k<(\d+)u;k\+=(\d+)u\)/)
        if(projection){
          const n=Number(projection[1]),step=Number(projection[2])
          const pixels=Number(code.match(/if\(pixel<(\d+)u\)/)[1])
          const reads=[...code.matchAll(/let a=src\[\(k\+(\d+)u\)/g)].map(m=>Number(m[1]))
          const visits=new Uint8Array(n)
          for(let row=0;row<rows;row++)for(let k=row;k<n;k+=step) {
            for(const d of reads) {assert.ok(k+d<n);visits[k+d]++}
          }
          assert.ok(visits.every(v=>v===1))
          assert.equal(x,Math.ceil(pixels/width))
          assert.equal(y*Number(code.match(/let j=team.y\*(\d+)u/)[1]),Number(code.match(/params\[(\d+)u\+channel\]/)[1]))
          assert.ok(n*4*128*128<2**31)
        }
        const spatial=code.match(/for\(var k=lane.y\*3u;k<9u;k\+=(\d+)u\)/)
        if(spatial){
          const kValues=[]
          for(let row=0;row<rows;row++)for(let k=3*row;k<9;k+=Number(spatial[1]))kValues.push(k)
          assert.deepEqual(kValues,[0,3,6])
          const pairs=Number(code.match(/let y=id.x\/(\d+)u/)[1])*Number(code.match(/if\(y<(\d+)u/)[1])
          assert.equal(x,Math.ceil(pairs/width))
          assert.equal(y,1)
          assert.equal(z,Number(code.match(/let base=\(k\*(\d+)u\+id.z\)/)[1]))
        }
      }
    }
  }
})

test('replay and protected workers use the same XL shader family without silent fallback',async()=>{
  const raw=await source('longpipe-webgpu.js')
  for(const [name,flag] of [['v896_xlAligned_streamHold',''],['v1280_xl_streamHold','+xl1152'],['v1280_xl_streamHold','']]) {
    for(const mode of ['xlWide18','xlFloat18']){
      const cfg=videoExperiment(name)
      cfg.study16=await settings18(xlOptions18(cfg,mode+flag),'.')
      const trial=await trialModules(cfg,dir)
      await overrides16(trial,cfg.study16,dir)
      await override18(trial,cfg.study16,dir,{profile:true})
      await xlTrial18(trial,dir,cfg)
      const live=trial.get('longpipe-webgpu.js')
      const replay=xlRenderer18(instrumentGPU(raw,'video'),mode)
      assert.ok(live.includes('timestampWrites:trace.pass(stage)'))
      assert.ok(replay.includes('timestamp ?? performance.now()'))
      for(const code of [live,replay]){
        assert.ok(code.includes('TIER_CONFIG.xl'))
        assert.ok(code.includes('optimized.historyWGSL'))
        assert.ok(!code.includes('Retry the floating-point graph'))
        assert.equal(code.includes('optimized.installIntegerKernels(gpu,jobs)'),mode==='xlWide18')
      }
      assert.ok(trial.get('longpipe-worker.js').includes('Expected the WebGPU XL trial'))
      if(flag)assert.ok(trial.get('longpipe-worker.js').includes('const xl = long === 1152 && short === 640'))
    }
  }
})

test('private graph runner uses the shipped package and separates training and timing',async()=>{
  for(const [profile,ranges] of [[true,false],[false,false],[false,true]]) {
    const code=await graphXL18(profile,ranges)
    const result=spawnSync(process.execPath,['--input-type=module','--check'],{input:code})
    assert.equal(result.status,0,String(result.stderr))
    assert.ok(code.includes('model_xl.packed.bin'))
    assert.ok(!code.includes('model_small'))
    assert.equal(code.includes("count=1024,frames=4"),profile)
    assert.equal(code.includes("distill/training"),ranges)
    assert.equal(code.includes("distill/validation"),!ranges)
    assert.equal(code.includes("y[j]!==baseline[i][j]"),!ranges)
  }
  await assert.rejects(graphXL18(true,true))
})

test('range diagnostic tracks only the three unbounded encoder skips',()=>{
  const stats=skipRanges18()
  assert.throws(()=>stats.add(384,new Float32Array(384)))
  assert.throws(()=>stats.summary())
  for(const c of [32,48,136])stats.add(c,new Float32Array(c).fill(-42))
  for(const {values} of stats.summary()){
    assert.equal(values.find(x=>x.limit===36).clippedPct,100)
    assert.equal(values.find(x=>x.limit===42).rmse,0)
  }
})

test('packed XL and camera correction work in both injection orders',async()=>{
  const cfg=videoExperiment('v1280_xl_streamHold')
  assert.equal(xlOptions18(cfg,'xlWide18+xl1152+motion+stage+wgStage18'),'motion+stage+wgStage18')
  assert.throws(()=>xlOptions18(cfg,'xlFloat18+wgStage18'))
  cfg.xl18='xlWide18'
  cfg.study16={gpu:'shipped',wg18:{risk:'risk',lift:'lift'}}
  const trial=await trialModules(cfg,dir)
  const raw=beta17('longpipe-webgpu.js')
  trial.set('longpipe-webgpu.js',raw)
  await overrides16(trial,cfg.study16,dir)
  await override18(trial,cfg.study16,dir,{profile:true})
  await xlTrial18(trial,dir,cfg)
  const replay=wgStage18(xlRenderer18(instrumentGPU(raw,'video'),cfg.xl18))
  for(const code of [trial.get('longpipe-webgpu.js'),replay]){
    assert.ok(code.includes('Missing packed correction renderer'))
    assert.ok(code.includes('optimized.installIntegerKernels(gpu,jobs)'))
    assert.ok(code.includes('draw(encoder,lift18,'))
  }
})

test('calibration runner reads training activations in plane-major order',async()=>{
  const code=await fitRunner18()
  const result=spawnSync(process.execPath,['--input-type=module','--check'],{input:code})
  assert.equal(result.status,0,String(result.stderr))
  assert.ok(code.includes('distill/training') && !code.includes('distill/validation'))
  const row={channels:8,area:2,mean:new Float64Array(8),square:new Float64Array(8),peak:new Uint8Array(8)}
  accumulate18(row,Int8Array.from({length:16},(_,i)=>i-128))
  assert.deepEqual([...row.mean],[4,6,8,10,20,22,24,26])
  assert.equal(row.square[7],11*11+15*15)
  assert.deepEqual([...row.peak],[4,5,6,7,12,13,14,15])
})

test('channel selection reorders expansion rows, depthwise taps and projection columns',()=>{
  const entries=(n,base=0)=>Uint16Array.from({length:n},(_,i)=>base+i)
  const part={channels:8,keep:[6,1,4,2],bias:[[3,.5],[5,1]]}
  const first=expansionXL18({weights:entries(32),bias:entries(8,3)},part)
  assert.deepEqual([...first.bias],[9,4,7,5])
  assert.deepEqual([...first.weights],[18,1,16,2,22,5,20,6,26,9,24,10,30,13,28,14])
  const spatial=depthXL18({weights:entries(72),bias:entries(8)},part)
  assert.deepEqual([...spatial.weights.slice(8,12)],[22,17,20,18])
  const values=Float16Array.from({length:64},(_,i)=>i)
  const last=shrinkXL18({weights:new Uint16Array(values.buffer),bias:entries(8).fill(0)},part)
  assert.deepEqual([...new Float16Array(last.weights.buffer).slice(16,24)],[56,57,58,59,36,37,38,39])
  assert.deepEqual([...new Float16Array(last.bias.buffer)],[26,27.5,29,30.5,74,75.5,77,78.5])
})

test('skipping a residual eliminates four dispatches and a 256-channel expansion remains packed',async()=>{
  const enc=header.base.encoder
  const blocks=[1,2,3,4,5,6].flatMap(i=>enc['s'+i]).map((b,i)=>{
    const channels=b.expand.biases
    const energy=Array.from({length:channels},(_,k)=>i===4 && k<32?0:1)
    return {channels,energy,mean:energy.map(()=>0),cost:100,...(i===1?{delta:0,edge:0}:{})}
  })
  const fit={blocks,count:8}
  const mode='xlQuiet18+xlSkip1'
  const plan=slimPlan18(fit,mode.split('+'))
  assert.equal(plan[4].keep.length,256)
  assert.ok(plan[1].skip)
  assert.throws(()=>slimPlan18(fit,['xlSkip3']))
  assert.throws(()=>slimPlan18(fit,['xlHalf18','xlTrim18']))
  trace(await prepare(mode,fit),1280,768,mode)
  fit.decoder=[128,64,32].map(channels=>({channels,mean:Array(channels).fill(.1),energy:Array(channels).fill(1)}))
  const both=mode+'+xlDecHalf18+xlRGB18'
  trace(await prepare(both,fit),1280,768,both)
  fit.ridge={blocks:[{index:1,c:32,payload:Buffer.alloc(2*(32*32+3*32)).toString('base64')}]}
  for(const flag of ['xlRidge1','xlHalo1']) {
    const calls=trace(await prepare(flag,fit),1280,768,flag)
    assert.equal(calls.some(r=>r.code.includes('let surround=')),flag==='xlHalo1')
  }
})

test('pipelined and tiled integer matrix launches preserve projection and expansion shapes',async()=>{
  for(const name of matrixModes18) {
    const graph=await prepare(name)
    for(const [w,h] of [[1280,768],[512,896]]) {
      const records=trace(graph,w,h,name)
      const tiled=name.startsWith('xlTile')
      const subset=records.filter(r=>r.code.includes(tiled?'aTile:array':'var partial0='))
      assert.ok(subset.length>=6)
      assert.equal(subset.some(r=>r.code.includes('scales[pixel]')),name.includes('All'))
      for(const {code,x,y} of subset){
        const count=Number(code.match(/pixel>=(\d+)u/)[1])
        const out=Number(code.match(/params\[(\d+)u\+c\]/)[1])
        assert.equal(x,Math.ceil(count/(tiled?32:64)))
        assert.equal(y,Math.ceil(out/(tiled?4:2)))
        if(tiled) {
          assert.equal(code.split('workgroupBarrier()').length,3)
          assert.ok(code.lastIndexOf('workgroupBarrier()')<code.indexOf('return;'))
        } else {
          const m=code.match(/base<(\d+)u;base\+=(\d+)u/)
          assert.equal(Number(m[1])%Number(m[2]),0)
        }
      }
    }
  }
  await assert.rejects(xlKernel18('xlShort18+xlTile18'))
})

test('history bindings agree with compressed camera and output formats',async()=>{
  const raw=await source('longpipe-webgpu.js')
  for(const mode of ['xlAlpha18','xlBundle18','xlColor18','xlRGB18+xlAlpha18',
    'xlRGB18+xlBundle18','xlCat18+xlColor18+xlAlpha18','xlCat18+xlColor18+xlBundle18']) {
    const {flags}=partsXL18(mode)
    const rgb8=flags.includes('xlColor18'),mono=flags.includes('xlAlpha18'),bundle=flags.includes('xlBundle18')
    const calls=trace(await prepare(mode),1280,768,mode)
    const output=calls.at(-1).code
    const renderer=xlRenderer18(instrumentGPU(raw,'video'),mode)
    const history=historyXL18(historyWGSL,flags)
    assert.equal(renderer.includes('= pack4x8unorm('),rgb8)
    assert.equal(output.includes('colorXL18('),rgb8)
    assert.equal(output.includes('dst:array<f16>'),mono)
    assert.equal(history.includes('alpha: array<f16>'),mono)
    assert.equal(history.includes('rgb: array<u32>'),rgb8)
    assert.equal(history.includes('vec3f(alpha[index].gba)'),bundle)
    assert.equal(history.includes('vec3f(alpha[i].gba)'),bundle)
    assert.equal(history.includes('alpha[index].r'),!mono)
    assert.equal(history.includes('colorXL18('),rgb8)
  }
  assert.throws(()=>partsXL18('xlAlpha18+xlBundle18'))
})

test('packed camera byte conversion reproduces nearest binary16 for all 256 codes',()=>{
  const bits=new Uint32Array(1),value=new Float32Array(bits.buffer)
  for(let i=0;i<256;i++){
    value[0]=i*Math.fround(1/255)
    bits[0]=(bits[0]+4096)&0xffffe000
    assert.equal(value[0],new Float16Array([i/255])[0])
  }
})

test('ridge training uses only the training split and recovers a synthetic residual',async()=>{
  const code=await ridgeRunner18()
  const result=spawnSync(process.execPath,['--input-type=module','--check'],{input:code})
  assert.equal(result.status,0,String(result.stderr))
  assert.ok(code.includes('distill/training') && !code.includes('distill/validation'))
  const inputs=new Float32Array(32),delta=new Float32Array(32),surround=new Float32Array(32)
  const slot={index:0,c:4,w:2,h:2,samples:4,inputs,delta,surround}
  const x=Float32Array.from({length:16},(_,i)=>i)
  captureRidge18(slot,x,x.map(v=>v+1),0)
  assert.equal(surround[0],3)
  assert.equal(delta[15],1)
  inputs.fill(0)
  surround.fill(0)
  for(let i=0;i<8;i++)inputs[i*4+i%4]=i<4?1:-1
  for(let i=0;i<32;i++)delta[i]=.125+inputs[i]*.5
  const fit=fitRidge18(slot,.01)
  assert.ok(fit.linear<.02)
  const payload=Uint8Array.from(atob(fit.payload),c=>c.charCodeAt(0))
  const values=new Float16Array(payload.buffer)
  for(let i=0;i<4;i++){
    assert.ok(Math.abs(values[i*5]-.495)<.001)
    assert.equal(values[16+i],.125)
  }
})
