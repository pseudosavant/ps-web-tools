import assert from 'node:assert/strict'
import {beta17} from './source18.mjs'
import test from 'node:test'
import {fileURLToPath} from 'node:url'
import {runInNewContext} from 'node:vm'
import {detailGLSL,detailWGSL} from '../../longpipe-detail.js'
import {gaussian} from '../../longpipe-kernel.js'
import {blur18} from './blur18.mjs'
import {compare18} from './pair18.mjs'
import {profile18} from './profile18.mjs'
import {override18,settings18} from './trial18.mjs'

const dir=fileURLToPath(new URL('../../',import.meta.url))
const noop=()=>{}
const handle=()=>({})

test('paired18 runs only on the profile path of the trial runner',async()=>{
  for (const flags of ['control+paired18','shipped+paired18+edge18']) {
    const trial=new Map(['longpipe-webgl.js','longpipe-webgpu.js'].map(k=>[k,beta17(k)]))
    const opts=await settings18(flags,dir)
    assert.equal(opts.paired18,true)
    await assert.rejects(override18(new Map(),opts,dir,{}),/require timing mode/)
    await override18(trial,opts,dir,{profile:true})
    const file=opts.gpu?'longpipe-webgpu.js':'longpipe-webgl.js'
    assert.match(trial.get(file),/Paired measurements require blur/)
    assert.match(trial.get('longpipe-worker.js'),/await globalThis.trace18.collect\(\)/)
  }
})

// The fixtures below capture draw arguments. They do not compile shaders,
// render pixels, request devices or emulate GPU timings.
function webgpu(draws) {
  const device={
    features:new Set(),lost:{then:noop},addEventListener:noop,pushErrorScope:noop,popErrorScope:noop,
    queue:{copyExternalImageToTexture:noop,writeBuffer:noop},destroy:noop,
    createSampler:handle,createBuffer:handle,createShaderModule:opts=>opts,
    createComputePipeline:()=>({getBindGroupLayout:handle}),
    createTexture:({size})=>({width:size[0],height:size[1],destroy:noop,createView:handle}),
    createRenderPipeline:({fragment})=>{
      const layout=handle()
      return {shader:fragment.module.code,getBindGroupLayout:()=>layout}
    },
    createBindGroup:opts=>opts
  }
  const encoder={beginRenderPass({timestampWrites:name,colorAttachments}) {
    let program,group
    return {setPipeline:p=>{program=p},setBindGroup:(_,g)=>{group=g},end:noop,draw(){
      assert.equal(group.layout,program.getBindGroupLayout(0))
      draws.push({name,target:colorAttachments[0].view,shader:program.shader,
        inputs:Array.from(group.entries,e=>e.resource)})
    }}
  }}
  const gpu={tensor:handle,batch:f=>f(),batchEncoder:()=>encoder,
    getCurrentDisplayTexture:()=>({createView:handle}),
    computePass:()=>({setPipeline:noop,setBindGroup:noop,dispatchWorkgroups:noop})}
  return {
    env:{navigator:{gpu:{requestAdapter:()=>({features:new Set(),requestDevice:()=>device})}},
      GPUTextureUsage:{},GPUBufferUsage:{},timestamp18:()=>({begin:noop,pass:name=>name})},
    lib:{WebGPUBackend:{create:()=>gpu},TierModel:class {output={};run(){}}}
  }
}

function webgl(draws) {
  let name,program,target,unit
  const inputs=[]
  const gl={
    FRAMEBUFFER_COMPLETE:1,TEXTURE0:0,NO_ERROR:0,
    getExtension:()=>true,createProgram:handle,createShader:handle,
    shaderSource:(shader,code)=>{shader.code=code},compileShader:noop,deleteShader:noop,
    attachShader:(p,s)=>{p.shader=s.code},linkProgram:noop,getProgramParameter:()=>true,
    getUniformLocation:p=>p,useProgram:p=>{program=p},uniform1i:noop,uniform4fv:noop,
    uniform2f:(p,x,y)=>{assert.equal(p,program);program.uniform=[x,y]},
    createFramebuffer:handle,bindFramebuffer:(_,f)=>{target=f},checkFramebufferStatus:()=>1,
    framebufferTexture2D:noop,createTexture:handle,texStorage2D:noop,texImage2D:noop,
    createSampler:handle,samplerParameteri:noop,bindSampler:noop,bindVertexArray:noop,
    activeTexture:u=>{unit=u},bindTexture:(_,t)=>{inputs[unit]=t},viewport:noop,
    deleteTexture:noop,deleteFramebuffer:noop,isContextLost:()=>false,getError:()=>0,
    drawArrays:()=>draws.push({name,target,shader:program.shader,uniform:program.uniform,
      inputs:inputs.slice(0,name.startsWith('isolate')?2:3)})
  }
  return {gl,env:{createNetwork:()=>({run:noop}),elapsed18:()=>({mark:value=>{name=value}})},
    lib:{WebGLBackend:{create:()=>({tensor:()=>({texture:handle()}),destroy:noop})}}}
}

async function run(wg,code,count) {
  const draws=[],frames=[]
  const {env,gl,lib}=wg?webgpu(draws):webgl(draws)
  class OffscreenCanvas {
    getContext() {
      Object.defineProperties(gl,{drawingBufferWidth:{get:()=>this.width},drawingBufferHeight:{get:()=>this.height}})
      return gl
    }
    transferToImageBitmap(){return {}}
  }
  const body=code.replace(/^import .*$/mg,'').replace(/^export /mg,'')
  const create=runInNewContext(body+'\ncreateGpuEffect',
    {...env,OffscreenCanvas,detailGLSL,detailWGSL,gaussian,performance:{now:()=>1}})
  const effect=await create({width:640,height:384,weights:{},config:{},mode:'blur',lib,
    createTemporalMatte:()=>({run:handle})})
  for(let i=0;i<count;i++) {
    const size=i<2?{width:1920,height:1080}:{width:1280,height:720}
    await effect.render(size,.15,size)
    frames.push(draws.splice(0))
  }
  effect.close()
  return frames
}

for (const wg of [false,true]) {
  const file=wg?'longpipe-webgpu.js':'longpipe-webgl.js'
  const gpu=wg?'shipped':undefined
  test(file+' alternates matching shader pairs on the same inputs and targets through resize',async()=>{
    const base=beta17(file)
    const control=new Map([[file,base]])
    await profile18(control,dir,wg)
    const [ref]=await run(wg,control.get(file),1)
    for(const mode of [undefined,'edge18','cover18','cofactor18',wg?'sample18+cofactor18+cover18':'edge18+cofactor18+cover18']) {
      const trial=new Map([[file,mode?blur18(base,mode,file):base]])
      await profile18(trial,dir,wg)
      const [candidate]=await run(wg,trial.get(file),1)
      await compare18(trial,dir,{gpu,blur18:mode},base)
      const frames=await run(wg,trial.get(file),4)
      for(const [n,frame] of frames.entries()) {
        for(const stage of ['isolate','composite']) {
          const i=frame.findIndex(draw=>draw.name===stage)
          const j=frame.findIndex(draw=>draw.name===stage+'Base')
          assert.ok(i>=0 && j>=0)
          assert.equal(i-j,n%2?-1:1)
          assert.equal(frame.filter(draw=>draw.name.startsWith(stage)).length,2)
          assert.equal(frame[i].shader,candidate.find(draw=>draw.name===stage).shader)
          assert.equal(frame[j].shader,ref.find(draw=>draw.name===stage).shader)
          assert.equal(frame[i].target,frame[j].target)
          assert.deepEqual(frame[i].uniform,frame[j].uniform)
          frame[i].inputs.forEach((texture,k)=>assert.equal(texture,frame[j].inputs[k]))
        }
        assert.equal(frame.length,ref.length+2)
      }
    }
  })
  test(file+' rejects unsupported or stale comparisons before changing the trial',async()=>{
    const base=beta17(file)
    const trial=new Map([[file,base]])
    await assert.rejects(compare18(trial,dir,{gpu},base))
    await profile18(trial,dir,wg)
    const before=trial.get(file)
    for (const opts of [{blur18:'edge18'},{blur18:'tile18'},{wg18:{}},{correction:{}},{layout:'h8'}]) {
      await assert.rejects(compare18(trial,dir,{gpu,...opts},base))
      assert.equal(trial.get(file),before)
    }
  })
}
