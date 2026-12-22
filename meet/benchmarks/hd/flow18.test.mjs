import assert from 'node:assert/strict'
import test from 'node:test'
import {readFile} from 'node:fs/promises'
import {historyWGSL} from '../../longpipe-history-wg.js'
import {detailWGSL} from '../../longpipe-detail.js'
import {gaussian} from '../../longpipe-kernel.js'
import {flow18, flowModes18, flowVideo18} from './flow18.mjs'
import {xlRenderer18} from './xl18.mjs'
import {instrumentGPU} from './wg-lab.mjs'
import {blur18} from './blur18.mjs'
import {beta17} from './source18.mjs'

const base = beta17('longpipe-webgpu.js')
const video = xlRenderer18(instrumentGPU(base,'video'),'xlWide18')
const live = xlRenderer18(base,'xlWide18')

test('only the explicit packed XL lab mode changes the renderer', () => {
  assert.equal(flow18(base,[]),base)
  assert.equal(flow18(video,'xlWide18'),video)
  assert.throws(() => flow18(base,'flowHalf18'))
  assert.throws(() => flow18(xlRenderer18(base,'xlFloat18'),'flowHalf18'))
  assert.throws(() => flow18(live,'flowThird18+flowQuarter18'))
  assert.throws(() => flow18(flow18(live,'flowThird18'),'flowThird18'))
  for (const flag of flowModes18) {
    const replay = flow18(video,flag)
    assert.equal(flow18(video,['xlWide18',flag]),replay)
    assert.match(replay,/const now = timestamp \?\? performance.now\(\)/)
    assert.match(replay,/return vec4f\(vec3f\(a\),1\.\)/)
    assert.doesNotMatch(replay,/readPixels/)
    if (flag.startsWith('flowDelay')) {
      assert.match(replay,/await scores18\.read/)
      const worker=flow18(live,flag)
      assert.doesNotMatch(worker,/await scores18\.read|dispatchWorkgroupsIndirect|drawIndirect/)
      assert.match(worker,/void scores18\.read/)
    } else assert.doesNotMatch(replay,/mapAsync/)
  }
})

// Evaluate the actual transformed renderer with a command recorder.
// No GPU, model, browser, local camera or external fixture is involved.
async function recorder(source,mode='blur',w=1280,h=768,map) {
  const compile = new Function('OffscreenCanvas','navigator','GPUTextureUsage','GPUBufferUsage',
    'gaussian','detailWGSL','performance','GPUMapMode','globalThis',
    source.replace(/^import .*$/gm,'').replace('export async function','async function') +
    '\nreturn createRenderer')
  const shaders=[],rows=[]
  const usage={MAP_READ:1,COPY_DST:2,COPY_SRC:4,STORAGE:8}
  const runtime={}
  let now=0,row,lose
  const buffer = args => {
    if (args.size===4) {
      const words=new Uint32Array(1)
      return {...args,words,
        mapAsync(mode,offset,size) {
          assert.equal(args.usage,3)
          assert.deepEqual([mode,offset,size],[1,0,4])
          assert.ok(!this.busy)
          this.busy=true
          return Promise.resolve(map?.(words,this.owner)).catch(error=>{this.busy=false;throw error})
        },
        getMappedRange(offset,size) {
          assert.ok(this.busy)
          assert.deepEqual([offset,size],[0,4])
          return words.buffer
        },
        unmap(){assert.ok(this.busy);this.busy=false;this.owner.released=true}
      }
    }
    if (!args.mappedAtCreation) return {...args}
    const data=new ArrayBuffer(args.size)
    return {...args,words:new Uint32Array(data),getMappedRange:()=>data,unmap(){}}
  }
  const texture = ({size:[width,height],format}) => ({
    width,height,format,
    createView() { assert.ok(!this.destroyed); return {texture:this} },
    destroy() { this.destroyed=true }
  })
  const program = descriptor => {
    const {module} = descriptor.compute ?? descriptor.fragment
    return {module,getBindGroupLayout:() => module}
  }
  const device = {
    queue:{
      writeBuffer(buffer,offset,data) {
        if (buffer.size===16) {
          row.history=data[0]
          row.tag=data[1]
          row.marker=data[2]
        }
      },
      copyExternalImageToTexture({source},{texture}) { texture.frame=source.frame }
    },
    lost:new Promise(resolve=>{lose=resolve}),addEventListener(){},pushErrorScope(){},popErrorScope(){},destroy(){},
    createBuffer:buffer,createTexture:texture,createSampler:()=>({}),
    createShaderModule({code}) {
      assert.doesNotMatch(code,/\$\{|NaN|undefined/)
      shaders.push(code)
      return {code}
    },
    createComputePipelineAsync:program,createRenderPipelineAsync:program,
    createBindGroup({layout,entries}) {
      const count = [...layout.code.matchAll(/@binding\(/g)].length
      assert.equal(entries.length,count)
      return {module:layout,items:entries.map(e => e.resource)}
    }
  }
  const display = texture({size:[1920,1080]})
  class Canvas {
    constructor(width,height) {this.width=width;this.height=height}
    getContext() {return {configure(){}}}
    transferToImageBitmap() {return {close(){}}}
  }
  const adapter = {features:new Set(['shader-f16']),requestDevice:()=>device}
  const create = compile(Canvas,{gpu:{requestAdapter:()=>adapter}},{},usage,gaussian,detailWGSL,{now:()=>now},{READ:1},runtime)
  function pass(view) {
    return {
      setPipeline(p) { this.module=p.module },
      setBindGroup(i,g) {
        assert.equal(i,0)
        assert.equal(g.module,this.module)
        this.items=g.items
        if (view) assert.ok(!g.items.some(item => item.texture===view.texture))
      },
      dispatchWorkgroups(x,y) {
        if (this.module.code.includes('fn ingest')) {
          assert.deepEqual([x,y],[w/8,h/8])
          assert.equal(this.items[0].texture.frame,row.id)
          row.ingested=true
        } else if (this.module.code.includes('metric18: u32')) {
          assert.ok(row.ingested && row.tag>0)
          assert.equal(x,1)
          const score=Number.isInteger(row.motion)?row.motion:row.motion?208:0
          this.items[2].buffer.words[0]=(row.tag<<16)|(score+1)
          row.sampledFrom=this.items[1]
        } else if (this.module.code.includes('fn plan')) {
          assert.ok(row.ingested)
          assert.equal(x,1)
          row.gated=true
          // Simulate the predicate from the gate, including a return to
          // full dispatch after a previous frame wrote zeros.
          const a=this.items[2].buffer.words
          a.set([row.motion?0:3,1,0,0,row.motion?3:0,1,0,0])
          for (let i=8;i<a.length;i+=4) a[i]=row.motion?a[i+3]:0
        }
      },
      dispatchWorkgroupsIndirect(buffer,offset) {
        assert.ok(row.gated)
        const a=buffer.words,i=offset/4
        row.calls.push([...a.subarray(i,i+3)])
        if (a[i]) row.inferred=true
      },
      drawIndirect(buffer,offset) {
        assert.ok(row.gated)
        const count=buffer.words[offset/4]
        if (count) this.draw(count)
      },
      draw(count) {
        assert.equal(count,3)
        const code=this.module.code,src=this.items
        if (code.includes('struct Block') || code.includes('fn vote')) {
          row.predictions.push({prior:src[1],dst:view})
        } else if (code.includes('fn measure')) {
          row.key={prior:src[2],dst:view}
        } else if (view.texture===display) {
          assert.equal(src[0].texture.frame,row.id)
          row.shown=src[2]
        }
      },
      end(){}
    }
  }
  const encoder={beginRenderPass:d=>pass(d.colorAttachments[0].view),beginComputePass:()=>pass(),
    copyBufferToBuffer(src,from,dst,to,size) {
      assert.deepEqual([src.usage,from,dst.usage,to,size],[12,0,3,0,4])
      assert.ok(row.sampledFrom && !dst.busy)
      dst.words[0]=src.words[0]
      dst.owner=row
      row.copied=true
    }
  }
  const gpu={
    device,canvasFormat:'bgra8unorm',tensor:()=>({buffer:{}}),batch:f=>f(),batchEncoder:()=>encoder,
    computePass:()=>pass(),getCurrentDisplayTexture:()=>display
  }
  const lib={WebGPUBackend:{create:()=>gpu},TierModel:class {
    output={buffer:{}}
    run(){
      if (row) {
        assert.ok(row.ingested)
        row.inferred=true
      }
      const pass=gpu.computePass(),module={code:'fake XL'}
      pass.setPipeline({module})
      pass.setBindGroup(0,{module,items:[]})
      pass.dispatchWorkgroups(60,8)
      pass.dispatchWorkgroups(35,6,2)
    }
  }}
  const optimized={installIntegerKernels:()=>true,historyWGSL}
  const background=mode==='blur' ? undefined : {width:1,height:1}
  const renderer=await create({mode,width:w,height:h,lib,config:{},weights:{},optimized,background})
  async function frame(time,width=1920,height=1080,motion=false) {
    row={id:rows.length,predictions:[],calls:[],motion}
    now=time
    await renderer.render({width,height,frame:row.id},.15,time)
    row.anchor=runtime.anchor16
    assert.ok(row.ingested)
    assert.ok(row.shown)
    rows.push(row)
    return row
  }
  return {shaders,rows,renderer,frame,lose}
}

test('fixed cadence uses each fresh RGB frame and only a genuine XL key for history',async () => {
  for (const [flag,period] of [['flowHalf18',2],['flowThird18',3],['flowQuarter18',4]]) {
    for (const [source,mode] of [[video,'replace'],[live,'blur']]) {
      const {frame,renderer}=await recorder(flow18(source,flag),mode)
      let prior
      for (let i=0;i<12;i++) {
        const row=await frame(i*1000/30)
        const predict=(i+1)%period===0
        assert.equal(!!row.inferred,!predict)
        assert.equal(row.history>0,i>0)
        if (predict) {
          assert.equal(row.predictions.length,3)
          for (const draw of row.predictions) assert.equal(draw.prior,prior)
          assert.equal(row.shown,row.predictions.at(-1).dst)
        } else {
          assert.equal(row.predictions.length,0)
          assert.equal(row.key.dst,row.shown)
          if (prior) assert.equal(row.key.prior,prior)
          prior=row.key.dst
        }
      }
      renderer.close()
    }
  }
})

test('timestamp reversal, gap, reset, resize and missed key deadlines discard unusable history',async () => {
  const {frame,renderer}=await recorder(flow18(video,'flowHalf18'))
  for (const t of [0,0,-1,200,280]) {
    const row=await frame(t)
    assert.ok(row.key)
    assert.equal(row.history,0)
  }
  renderer.resetHistory()
  assert.equal((await frame(300)).history,0)
  assert.equal((await frame(330,1280,720)).history,0)
  assert.equal((await frame(400,1280,720)).predictions.length,3)
  const late=await frame(470,1280,720)
  assert.ok(late.key)
  assert.equal(late.history,0)
  renderer.close()
})

test('grid sizes transpose with the XL graph and do not change with display size',async () => {
  for (const [w,h] of [[768,1280],[896,512],[1024,640]]) {
    for (const flags of ['edge18+dual18','tile18+tap18','fast18']) {
      const s=blur18(live,flags,'longpipe-webgpu.js')
      const {frame,renderer}=await recorder(flow18(s,'flowHalf18'),'blur',w,h)
      await frame(1)
      const row=await frame(35)
      assert.deepEqual(row.predictions.map(draw=>[draw.dst.texture.width,draw.dst.texture.height]),
        [[w/16,h/16],[w/4,h/4],[w,h]])
      renderer.close()
    }
  }
})

test('the gate and all three flow passes read the exact camera format supplied to XL',async () => {
  for (const mode of ['xlWide18','xlAlpha18','xlColor18','xlColor18+xlBundle18']) {
    const s=xlRenderer18(instrumentGPU(base,'video'),mode)
    const {shaders,renderer}=await recorder(flow18(s,'flowProbe18'))
    const inputs=shaders.filter(s=>s.includes('fn fresh(') || s.includes('fn plan('))
    assert.equal(inputs.length,4)
    for (const shader of inputs) {
      const packed=mode.includes('xlColor18')
      assert.equal(shader.includes('rgb: array<u32>'),packed)
      assert.equal(shader.includes('vec3h(unpack4x8unorm(rgb['),packed)
      assert.equal(shader.includes('rgb: array<vec4h>'),!packed)
    }
    renderer.close()
  }
})

test('warp sends fresh color only and discards the whole matte on a scene cut',async () => {
  const {shaders,renderer}=await recorder(flow18(video,'flowHalf18'))
  const warp=shaders.find(s=>s.includes('fn vote'))
  assert.match(warp,/scene <= 1.4/)
  assert.match(warp,/if \(v.valid < .5\) \{ return vec4f\(0\.,color\); \}/)
  assert.match(warp,/let color = fresh\(p\)/)
  const frag=warp.slice(warp.indexOf('@fragment'))
  for (const output of frag.matchAll(/return vec4f\((.*)\);/g)) assert.match(output[1],/,color$/)
  assert.match(warp,/sampled\.r \* trust/)
  renderer.close()
})

test('GPU veto selects exactly one path and restores each original dispatch size',async () => {
  for (const s of [video,live]) {
    const {frame,renderer,shaders}=await recorder(flow18(s,'flowAdaptive18'))
    const gate=shaders.find(code=>code.includes('fn plan'))
    assert.match(gate,/workgroupBarrier\(\)/)
    assert.match(gate,/scene > 1.4/)
    assert.match(gate,/commands\[i\]\.x = select\(0u,commands\[i\]\.w,key\)/)
    let prior
    for (let i=0;i<12;i++) {
      const candidate=i%2===1, motion=i%4>=2
      const row=await frame(i*1000/30,1920,1080,motion)
      assert.equal(!!row.gated,candidate)
      assert.equal(!!row.inferred,!candidate || motion)
      assert.equal(row.predictions.length,candidate && !motion?3:0)
      assert.equal(!!row.key,!candidate || motion)
      if (candidate) {
        assert.deepEqual(row.calls,motion?[[60,8,1],[35,6,2]]:[[0,8,1],[0,6,2]])
        assert.equal(row.key?.prior??row.predictions[0].prior,prior)
      } else {
        assert.deepEqual(row.calls,[])
        if (prior) assert.equal(row.key.prior,prior)
        prior=row.key.dst
      }
    }
    renderer.close()
  }
})

test('delayed replay evaluates the preceding key score, including the threshold, and forbids chained predictions',async()=>{
  for (const [flag,threshold] of [['flowDelay18',208],['flowDelaySafe18',104]]) {
    const packed=xlRenderer18(instrumentGPU(base,'video'),'xlColor18+xlBundle18')
    const {frame,renderer,shaders}=await recorder(flow18(packed,flag))
    const score=shaders.find(s=>s.includes('metric18: u32'))
    assert.match(score,/vec3h\(unpack4x8unorm/)
    assert.match(score,/8u \* atomicLoad\(&moved\),26u \* atomicLoad\(&outline\)/)
    assert.match(score,/atomicLoad\(&cut\) != 0u/)
    const scores=[0,threshold-1,0,threshold,0,0,26624,0,0]
    const decisions=[.2,.2,.8,.2,.5,.8,.2,.5,.8]
    let lastKey
    for (const [i,motion] of scores.entries()) {
      const r=await frame(i*33,1920,1080,motion)
      const predict=decisions[i]===.8
      assert.equal(!!r.inferred,!predict)
      assert.equal(!!r.copied,!predict && i>0)
      assert.equal(!!r.released,!!r.copied)
      assert.equal(+r.marker.toFixed(1),decisions[i])
      assert.equal(r.calls.length,0)
      if (r.sampledFrom)assert.equal(r.sampledFrom,lastKey)
      if (predict)assert.equal(r.predictions.at(-1).prior,lastKey)
      else lastKey=r.key.dst
    }
    renderer.close()
  }
})

test('a rejected or mistagged scalar triggers full XL in live mode and fails a deterministic replay',async()=>{
  for (const map of [()=>Promise.reject(Error('No mapping')),words=>{words[0]^=0x10000},words=>{words[0]=0}]) {
    const worker=await recorder(flow18(live,'flowDelay18'),'blur',1280,768,map)
    await worker.frame(0)
    await worker.frame(33)
    await new Promise(resolve=>setImmediate(resolve))
    assert.equal((await worker.frame(66)).anchor,true)
    worker.renderer.close()
    const replay=await recorder(flow18(video,'flowDelay18'),'blur',1280,768,map)
    await replay.frame(0)
    await assert.rejects(replay.frame(33),/motion result|No mapping/)
    replay.renderer.close()
  }
})

test('pending, late and exhausted readback slots never block rendering or authorize a stale warp',async()=>{
  const pending=[]
  const map=()=>new Promise(resolve=>pending.push(resolve))
  const release=async index=>{
    pending[index]()
    await new Promise(resolve=>setImmediate(resolve))
  }
  const {frame,renderer}=await recorder(flow18(live,'flowDelay18'),'blur',1280,768,map)
  for (let i=0;i<5;i++) {
    const r=await frame(i*10)
    assert.equal(r.anchor,true)
    assert.equal(!!r.copied,i>0 && i<4)
  }
  assert.equal(pending.length,3)
  await release(2)
  await release(0)
  assert.equal((await frame(50)).anchor,true)
  await release(1)
  assert.equal((await frame(60)).anchor,true)
  await release(4)
  assert.equal((await frame(70)).anchor,false)
  await release(3)
  assert.equal((await frame(80)).anchor,true)
  renderer.close()
  await release(5)
})

test('every reset, time gap, clock reversal and size change restores the two full frame warmup',async()=>{
  const {frame,renderer}=await recorder(flow18(live,'flowDelaySafe18'))
  const run=async (t,w)=>{
    assert.equal((await frame(t,w)).anchor,true)
    assert.equal((await frame(t+30,w)).anchor,true)
    assert.equal((await frame(t+60,w)).anchor,false)
  }
  await run(0,1920)
  await frame(90)
  renderer.resetHistory()
  await run(100,1920)
  await frame(190)
  await run(200,1280)
  await frame(290,1280)
  await run(290,1280)
  await frame(380,1280)
  await run(370,1280)
  await frame(460,1280)
  await run(540,1280)
  renderer.close()
})

test('a callback from a different run cannot authorize a new key at the same timestamp',async()=>{
  const pending=[]
  const map=()=>new Promise(resolve=>pending.push(resolve))
  const {frame,renderer,lose}=await recorder(flow18(live,'flowDelay18'),'blur',1280,768,map)
  await frame(0)
  const old=await frame(33)
  renderer.resetHistory()
  await frame(0)
  const fresh=await frame(33)
  assert.notEqual(fresh.tag,old.tag)
  pending[0]()
  await new Promise(resolve=>setImmediate(resolve))
  assert.ok(old.released)
  assert.equal((await frame(66)).anchor,true)
  lose()
  pending[1]()
  pending[2]()
  await new Promise(resolve=>setImmediate(resolve))
  assert.ok(fresh.released)
  await assert.rejects(frame(99),/Lost WebGPU device/)
  renderer.close()
})

test('label replay waits for the immediately preceding score before evaluating the next image',async()=>{
  let release,finished=false
  const map=()=>new Promise(resolve=>{release=resolve})
  const {frame,renderer}=await recorder(flow18(video,'flowDelay18'),'blur',1280,768,map)
  await frame(0)
  const key=frame(33).then(()=>{finished=true})
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(finished,false)
  release()
  await key
  assert.equal((await frame(66)).predictions.length,3)
  renderer.close()
})

test('only the instrumented replay reads GPU decisions and red-channel scores are unchanged',async () => {
  assert.throws(()=>flow18(live,'flowProbe18'))
  const {frame,shaders,renderer}=await recorder(flow18(video,'flowProbe18'))
  await frame(0)
  await frame(33)
  assert.ok(shaders.some(s=>s.includes('return vec4f(a,code,1.,1.);')))
  renderer.close()
  const text=await readFile(new URL('./video.js',import.meta.url),'utf8')
  const load=src=>new Function(src.replace(/^import .*$/gm,'').replace(/^export /gm,'')+'\nreturn metrics')()
  const original=load(text)(1,true,true)
  const annotated=load(flowVideo18(text))(1,true,true)
  const region=Uint8Array.of(1,1,2,3)
  for (const [i,code] of [51,204,51,127].entries()) {
    const mask=Uint8Array.of(37,37,37,255,102,102,102,255,254,254,254,255,4,4,4,255)
    const alpha=mask.slice()
    alpha[0]=i%2?240:40
    original.add(mask.slice(),alpha,region)
    mask[1]=code
    mask[2]=255
    annotated.add(mask,alpha,region)
  }
  assert.deepEqual(annotated.end(),{...original.end(),flowEligible18:2,flowWarped18:1})
  const invalid=load(flowVideo18(text))(1,true,true)
  assert.throws(()=>invalid.add(Uint8Array.of(255,255,255,255),null,region),/motion marker/)
})
