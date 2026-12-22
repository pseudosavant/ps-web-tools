import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import test from 'node:test'
import * as network from '../../vendor/background-effects/longpipe/model.js'
import {historyWGSL} from '../../longpipe-history-wg.js'
import {detailWGSL} from '../../longpipe-detail.js'
import {gaussian} from '../../longpipe-kernel.js'
import {instrumentGPU} from './wg-lab.mjs'
import {xlRenderer18} from './xl18.mjs'
import {rescue18,rescueVideo18,rescueModes18} from './rescue18.mjs'
import {rescueShaders18} from './rescue18-shaders.mjs'
import {beta17} from './source18.mjs'

const url=new URL('../../longpipe-webgpu.js',import.meta.url)
const base=beta17('longpipe-webgpu.js')
const video=instrumentGPU(base,'video')

test('requires one packed XL graph and compatible renderer',()=>{
  assert.equal(rescue18(base),base)
  assert.throws(()=>rescue18(base,'rescueFresh18'))
  assert.throws(()=>rescue18(xlRenderer18(base,'xlFloat18'),'rescueFresh18'))
  assert.throws(()=>rescue18(xlRenderer18(base,'xlWide18'),'other'))
  for(const mode of rescueModes18) {
    const live=rescue18(xlRenderer18(base,'xlWide18'),mode)
    assert.doesNotMatch(live,/decision18\.w|mapAsync|readPixels/)
    assert.throws(()=>rescue18(live,mode))
    const replay=rescue18(xlRenderer18(video,'xlWide18'),mode)
    assert.match(replay,/decision18\.w/)
  }
})

test('occupancy, shape, confidence and storage formats are explicit',()=>{
  for(const packed of [true,false])for(const scalar of [true,false]) {
    const {gate,judge,merge}=rescueShaders18(1024,640,640,384,packed,scalar,'')
    assert.equal(gate.includes('array<u32>'),packed)
    assert.equal(merge.includes('xl[i].r ='),!scalar)
    assert.equal(merge.includes('unpack4x8unorm'),packed)
    assert.match(gate,/atomicLoad\(&cores\) < 64u && atomicLoad\(&outlines\) < 128u/)
    assert.match(gate,/low && !due && schedule\.x > 0\. && seen && sameScene/)
    assert.match(judge,/strong >= 8u && support <= 1024u && strong\*2u >= support/)
    assert.match(merge,/1\.-smoothstep\(\.0108,\.0675,diff\)/)
    assert.match(merge,/max\(a,clamp\(sum.x\/sum.y,0\.,1\.\)\)/)
  }
})

// Exercise the actual shipped Small encoder and HD decoder graph, with
// command recorders for the hardware and a stub for the large XL graph.
// The shader predicates below simulate a chosen outcome independent of RGB.
async function setup(mode,flags,portrait=false) {
  const transformed=rescue18(xlRenderer18(video,flags),mode)
    .replace('const weights = floats(layer.weights)',
      'return [storage(gpu,layer.weights.length/4),storage(gpu,channels*3)]')
    .replace(/^import .*$/gm,'').replace('export async function','async function')
    .replaceAll('import.meta.url',JSON.stringify(url.href))
  const compile=new Function('OffscreenCanvas','navigator','globalThis','GPUTextureUsage','GPUBufferUsage',
    'gaussian','detailWGSL','fetch',transformed+'\nreturn createRenderer')
  const [w,h]=portrait?[768,1280]:[1280,768]
  let row,previous
  const makeProgram=spec=>{
    const {module,entryPoint}=spec.compute??spec.fragment
    return {entryPoint,getBindGroupLayout:()=>module.code}
  }
  function pass(descriptor) {
    return {
      setPipeline(p){this.name=p.entryPoint},
      setBindGroup(i,g){assert.equal(i,0);this.args=g},
      dispatchWorkgroups(x,y) {
        if(this.name==='ingest') {
          assert.deepEqual([x,y],[w/8,h/8])
          assert.equal(this.args[0].texture.camera,row.time)
          row.input=true
        }
        if(this.name==='gate') {
          assert.ok(row.xl)
          const commands=this.args[3].buffer.words,state=this.args[4].buffer.words
          for(let i=0;i<commands.length;i+=4)commands[i]=row.low && row.due?commands[i+3]:0
          const use=row.low && !row.due && [1,3].includes(state[3]) && row.sameScene
          state.set([use?w/8:0,h/8,1,use?3:row.low?4:0])
        }
      },
      dispatchWorkgroupsIndirect(buf,offset) {
        const a=buf.words,i=offset/4
        if (this.name==='merge') {
          assert.equal(a[i]>0,[1,3].includes(a[3]))
          row.status=a[3]
        }
        if(!a[i])return
        if(this.name==='feed') {
          assert.deepEqual([a[i],a[i+1]],portrait?[48,80]:[80,48])
          assert.equal(this.args[0].texture.camera,row.time)
          row.fed=true
        } else if(this.name==='judge') {
          assert.ok(row.fed)
          assert.equal(row.jobs,55)
          let accepted=row.accept
          if (mode==='rescueMotion18') {
            assert.equal(this.args.length,5)
            if (previous) assert.equal(this.args[3],previous)
            accepted &&= row.live && row.sameScene
          } else assert.equal(this.args.length,2)
          this.args[1].buffer.words.set([accepted?w/8:0,h/8,1,accepted?1:2])
        } else if(this.name!=='merge') {
          assert.ok(row.fed)
          row.jobs++
        }
      },
      draw(){
        assert.ok(row.xl && row.status!==undefined)
        if (this.args[0].buffer && this.args[1].buffer && this.args[2].texture) {
          previous=descriptor.colorAttachments[0].view
          row.refined=true
        }
      },end(){}
    }
  }
  const device={
    features:new Set(['shader-f16']),lost:new Promise(()=>{}),
    addEventListener(){},pushErrorScope(){},popErrorScope(){},destroy(){},
    createBuffer(o) {
      if(!o.mappedAtCreation && o.size!==16)return {...o}
      const data=new ArrayBuffer(o.size)
      return {...o,words:new Uint32Array(data),getMappedRange:()=>data,unmap(){}}
    },
    createTexture:({size:[width,height]})=>({width,height,createView(){return {texture:this}},destroy(){}}),
    createSampler:()=>({}),createShaderModule:({code})=>{
      assert.doesNotMatch(code,/NaN|undefined|\$\{/)
      return {code}
    },
    createComputePipelineAsync:async spec=>makeProgram(spec),
    createRenderPipelineAsync:async spec=>makeProgram(spec),
    createBindGroup({layout,entries}) {
      assert.equal(entries.length,[...layout.matchAll(/@binding\(/g)].length)
      return entries.map(e=>e.resource)
    },
    queue:{
      writeBuffer(buf,offset,data) {
        if(buf.size===16) {
          row.live=data[0]>0
          row.due=data[1]>0
        }
      },
      copyExternalImageToTexture({source},{texture}){texture.camera=source.time}
    }
  }
  const tensor=(h,w,c)=>({h,w,c,buffer:{size:h*w*c*2}})
  const down=(x,c)=>({output:tensor(x.h/2,x.w/2,c),run(){
    const p=gpu.computePass()
    p.setPipeline({entryPoint:'small'})
    p.setBindGroup(0,[])
    p.dispatchWorkgroups(8,4)
  }})
  const gpu={
    device,dtype:'f16',tensor,canvas:{width:w,height:h},canvasFormat:'bgra8unorm',
    ops:{DownAdapter:x=>down(x,4),Conv2d:(x,layer,cfg)=>down(x,cfg.outChannels)},
    computePass:pass,batch:f=>f(),batchEncoder:()=>({beginRenderPass:pass}),
    upload:x=>({buffer:{size:x.byteLength}}),getCurrentDisplayTexture:()=>({createView:()=>({})})
  }
  const primary={},cfg={wrapper:primary}
  const lib={...network,WebGPUBackend:{create:()=>gpu},TierModel:class {
    constructor(backend,input,base,wrapper,config,encoder) {
      if(config!==primary)return new network.TierModel(backend,input,base,wrapper,config,encoder)
      this.output=tensor(h,w,4)
    }
    run(){assert.ok(row.input);row.xl=true}
  }}
  const adapter={features:device.features,requestDevice:()=>device}
  const navigator={gpu:{requestAdapter:()=>adapter,wgslLanguageFeatures:new Set(['packed_4x8_integer_dot_product'])}}
  const fetch=async file=>{
    assert.ok(['model_small.f16.bin','model_hd.f16.bin'].includes(file.pathname.split('/').at(-1)))
    return new Response(await readFile(file))
  }
  class Canvas {transferToImageBitmap(){return {}}}
  const create=compile(Canvas,navigator,{navigator,Float16Array},{},{},gaussian,detailWGSL,fetch)
  const optimized={historyWGSL,installIntegerKernels:backend=>!backend.ops.ProjResidual}
  const renderer=await create({mode:'blur',width:w,height:h,lib,optimized,weights:{},config:cfg})
  return {
    renderer,
    async frame(time,{low=true,accept=true,sameScene=true,display=1920}={}) {
      row={time,low,accept,sameScene,jobs:0}
      await renderer.render({width:display,height:1080,time},.15,time)
      assert.ok(row.refined)
      assert.equal(row.fed===true,row.low && row.due)
      return row
    }
  }
}

test('an occupied XL zeroes every HD command and the next miss restores it',async()=>{
  const {frame,renderer}=await setup('rescueFresh18','xlWide18')
  assert.equal((await frame(0,{low:false})).status,0)
  const first=await frame(33)
  assert.equal(first.status,1)
  const hardNegative=await frame(66,{accept:false})
  assert.equal(hardNegative.jobs,first.jobs)
  assert.equal(hardNegative.status,2)
  assert.equal((await frame(99,{low:false})).jobs,0)
  assert.equal((await frame(132)).jobs,first.jobs)
  renderer.close()
})

test('shape and motion are independent fresh guards, with the correct preceding camera',async()=>{
  for(const mode of ['rescueMotion18','rescueShape18']) {
    const motion=mode==='rescueMotion18'
    const {frame,renderer}=await setup(mode,'xlColor18+xlBundle18',motion)
    assert.equal((await frame(0)).status,motion?2:1)
    assert.equal((await frame(33)).status,1)
    assert.equal((await frame(66,{accept:false})).status,2)
    assert.equal((await frame(99,{low:false})).status,0)
    assert.equal((await frame(132,{sameScene:false})).status,motion?2:1)
    assert.equal((await frame(300)).status,motion?2:1)
    assert.equal((await frame(333)).status,1)
    renderer.resetHistory()
    assert.equal((await frame(366)).status,motion?2:1)
    renderer.close()
  }
})

test('the moment test keeps a single off-center elongated body and rejects separated pieces',()=>{
  const shader=rescueShaders18(1280,768,640,384,false,false,'','rescueShape18').judge
  assert.doesNotMatch(shader,/foregroundMoves|previous/)
  const cutoff=Number(shader.match(/mass >= ([0-9.]+)\*spread/)[1])
  function accepts(points) {
    const n=points.length
    const average=fn=>points.reduce((s,[x,y])=>s+fn(x,y),0)/n
    const cx=average(x=>x),cy=average((x,y)=>y)
    const xx=average(x=>(x-cx)**2)+1/12
    const yy=average((x,y)=>(y-cy)**2)+1/12
    const xy=average((x,y)=>(x-cx)*(y-cy))
    return n>=cutoff*Math.sqrt(xx*yy-xy*xy)
  }
  const rectangle=(x,y,w,h)=>Array.from({length:w*h},(_,i)=>[x+i%w,y+Math.floor(i/w)])
  assert.ok(accepts(rectangle(1,1,3,16)))
  assert.ok(accepts(rectangle(48,61,16,3)))
  assert.ok(accepts(rectangle(8,5,12,24)))
  assert.ok(!accepts([...rectangle(1,1,2,12),...rectangle(54,42,2,12)]))
})

test('motion distinguishes independent foreground activity from a stationary or globally moving image',()=>{
  for(const packed of [true,false]) {
    const shader=rescueShaders18(1280,768,640,384,packed,false,'','rescueMotion18').judge
    assert.doesNotMatch(shader,/var<workgroup> moments/)
    assert.equal(shader.includes('unpack4x8unorm'),packed)
    assert.match(shader,/continuity.x > 0. && scene <= 1.4/)
    const [,min,noise,factor]=shader.match(/moving >= (\d+)u && f32\(moving\) >= f32\(support\)\*\(([.0-9]+)\+([.0-9]+)\*outside\)/)
    const accept=(moving,n,bg)=>moving>=Number(min) && moving/n>=Number(noise)+Number(factor)*bg
    assert.equal(accept(0,200,0),false)
    assert.equal(accept(90,200,.45),false)
    assert.equal(accept(4,50,.01),true)
    assert.equal(accept(12,200,.01),true)
  }
})

test('staggered HD cue expires on cuts, recovery, age, reversal, resize and reset',async()=>{
  const {frame,renderer}=await setup('rescueFourth18','xlColor18+xlAlpha18',true)
  assert.equal((await frame(0)).status,1)
  assert.equal((await frame(33)).status,3)
  assert.equal((await frame(66,{sameScene:false})).status,4)
  assert.equal((await frame(99)).status,4)
  assert.equal((await frame(132)).status,1)
  assert.equal((await frame(165,{low:false})).status,0)
  assert.equal((await frame(198)).status,4)
  assert.equal((await frame(260)).status,1)
  assert.equal((await frame(256)).status,1)
  assert.equal((await frame(270,{display:1280})).status,1)
  renderer.resetHistory()
  assert.equal((await frame(280,{display:1280})).status,1)
  renderer.close()
})

test('the replay marker counts checks, rejections and cached hints without changing red-channel scores',async()=>{
  const code=await readFile(new URL('./video.js',import.meta.url),'utf8')
  const load=s=>new Function(s.replace(/^import .*$/gm,'').replace(/^export /gm,'')+'\nreturn metrics')()
  const control=load(code)(1,true,true),trial=load(rescueVideo18(code))(1,true,true)
  for(const [i,value] of [26,77,128,179,230].entries()){
    const opacity=Uint8Array.of(40,40,40,255,10,10,10,255,239,239,239,255,20,20,20,255)
    const label=opacity.slice(),region=Uint8Array.of(1,1,2,3)
    label[0]=i%2?190:10
    control.add(opacity.slice(),label,region)
    opacity[1]=value
    opacity[2]=255
    trial.add(opacity,label,region)
  }
  assert.deepEqual(trial.end(),{...control.end(),hdLow18:4,hdChecks18:2,hdAdds18:1,hdReuse18:1})
})
