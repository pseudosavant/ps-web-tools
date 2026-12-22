// Read only aggregate expansion-channel and residual sensitivity statistics.
// The graph runner supplies local training inputs and intercepts every URL.
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {graphXL18} from './xl18-graph.mjs'
import {change} from './profile18.mjs'

export function inspectBlocks18(gpu) {
  const slots=[],spatial=[],{DepthwiseConv2d,ProjResidual,ConcatConv2d}=gpu.ops
  let omit=-1
  gpu.ops.DepthwiseConv2d=(x,layer,cfg)=>{
    const result=DepthwiseConv2d(x,layer,cfg)
    if(x.bytes) {
      const out=result.output
      if(!out.packed || out.c%4 || out.buffer.size!==out.h*out.w*out.c)throw Error('Expected byte tensor')
      slots.push({out,source:x,area:out.w*out.h,channels:out.c,kernel:cfg.kernel,
        mean:new Float64Array(out.c),square:new Float64Array(out.c),peak:new Uint8Array(out.c)})
    }
    return result
  }
  gpu.ops.ProjResidual=(x,residual,layer)=>{
    const result=ProjResidual(x,residual,layer)
    const index=slots.length-1,slot=slots[index]
    if(slot.out!==x)throw Error('Unexpected residual')
    slot.residual=true
    slot.change=0
    slot.edge=0
    const run=result.run.bind(result)
    result.run=()=>omit===index?gpu.copyTensor(residual,result.output):run()
    return result
  }
  gpu.ops.ConcatConv2d=(...args)=>{
    const result=ConcatConv2d(...args)
    const out=result.output,area=(out.w+2)*(out.h+2)
    if(!out.padded || out.buffer.size!==area*out.c)throw Error('Expected padded spatial features')
    spatial.push({out,source:out,channels:out.c,kernel:0,area,inner:out.w*out.h,
      mean:new Float64Array(out.c),square:new Float64Array(out.c),peak:new Uint8Array(out.c)})
    return result
  }
  return {slots,spatial,omit:index=>{omit=index}}
}

export function accumulate18(row,bytes) {
  const {mean,square,peak,area,channels}=row
  if(bytes.length!==area*channels)throw Error('Bad calibration tensor')
  for(let c=0;c<channels;c++) {
    let sum=0,sum2=0,max=0
    const start=(c>>2)*area*4+(c&3)
    for(let p=start;p<start+4*area;p+=4) {
      const q=bytes[p]+128
      sum+=q
      sum2+=q*q
      max=Math.max(max,q)
    }
    mean[c]+=sum
    square[c]+=sum2
    peak[c]=Math.max(max,peak[c])
  }
}

export function blockProfile18(layer,row,count) {
  const {channels,source,kernel,mean,square,peak,residual,change,edge}=row
  // The padded spatial border is always zero after reversing the byte offset.
  const area=row.inner??row.area
  const proj=layer.proj
  if(proj.weights.length!==channels*proj.bias.length*(row.inner?9:1))throw Error('Bad projection dimensions')
  const values=new Float16Array(proj.weights.buffer,proj.weights.byteOffset,proj.weights.length)
  const weight2=new Float64Array(channels)
  for(let i=0;i<values.length;i+=4) {
    const c=(i/4)%channels
    for(let lane=0;lane<4;lane++)weight2[c]+=values[i+lane]**2
  }
  const round=x=>Number(x.toPrecision(7))
  const energy=[]
  for(let c=0;c<channels;c++){
    const m=mean[c]/(area*count)
    const variance=Math.max(0,square[c]/(area*count)-m*m)
    mean[c]=m/42.5
    energy.push(round(weight2[c]*(variance+.0001*peak[c]**2)/(42.5**2)))
  }
  const cost=source.w*source.h*layer.expand.weights.length+
    area*(kernel**2*channels+proj.weights.length)
  return {channels,area,cost,mean:Array.from(mean,round),energy,
    silent:peak.reduce((n,p)=>n+(p===0?1:0),0),
    ...(residual?{delta:round(change/count),edge:round(edge/count)}:{})}
}

export async function calibrateBlocks18(gpu,input,model,tracker,inputs,weights) {
  const {device}=gpu,{slots,spatial,omit}=tracker
  const {encoder}=weights.base
  const layers=[1,2,3,4,5,6].flatMap(i=>encoder['s'+i])
  if(slots.length!==23 || layers.length!==slots.length)throw Error('Unexpected XL encoder')
  if(spatial.length!==3)throw Error('Unexpected XL decoder')
  const captured=[...slots,...spatial]
  const size=captured.reduce((sum,s)=>sum+s.out.buffer.size,0)
  const staging=bytes=>device.createBuffer({size:bytes,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST})
  const packed=staging(size),alpha=staging(model.output.buffer.size)
  async function pixels() {
    const cmd=device.createCommandEncoder()
    cmd.copyBufferToBuffer(model.output.buffer,0,alpha,0,alpha.size)
    device.queue.submit([cmd.finish()])
    await alpha.mapAsync(GPUMapMode.READ)
    const mapped=new Float16Array(alpha.getMappedRange())
    const y=new Float32Array(mapped.length/4)
    for(let i=0;i<y.length;i++)y[i]=mapped[i*4]
    alpha.unmap()
    return y
  }
  for(const [x] of inputs) {
    omit(-1)
    device.queue.writeBuffer(input.buffer,0,x)
    model.run()
    const cmd=device.createCommandEncoder()
    let offset=0
    for(const {out} of captured) {
      cmd.copyBufferToBuffer(out.buffer,0,packed,offset,out.buffer.size)
      offset+=out.buffer.size
    }
    device.queue.submit([cmd.finish()])
    await packed.mapAsync(GPUMapMode.READ)
    const bytes=packed.getMappedRange()
    offset=0
    for(const slot of captured) {
      const n=slot.out.buffer.size
      accumulate18(slot,new Int8Array(bytes,offset,n))
      offset+=n
    }
    packed.unmap()
    const ref=await pixels()
    for(const [index,slot] of slots.entries()){
      if(!slot.residual)continue
      omit(index)
      model.run()
      const y=await pixels()
      let delta=0,edge=0,n=0
      for(let i=0;i<y.length;i++) {
        const d=Math.abs(ref[i]-y[i])
        delta+=d
        if(ref[i]>.05 && ref[i]<.95){edge+=d;n++}
      }
      if(!Number.isFinite(delta))throw Error('Nonfinite alpha')
      slot.change+=100*delta/y.length
      slot.edge+=100*edge/Math.max(n,1)
    }
  }
  packed.destroy()
  alpha.destroy()
  const count=inputs.length
  return {width:input.w,height:input.h,count,
    blocks:slots.map((s,i)=>blockProfile18(layers[i],s,count)),
    decoder:spatial.map((s,i)=>{
      const {conv1,conv2}=weights.base.decoder.blocks[i]
      return blockProfile18({expand:conv1,proj:conv2},s,count)
    })}
}

export async function fitRunner18() {
  let code=await graphXL18(false,true)
  const swap=(from,to)=>{code=change(code,from,to)}
  swap("const modes=(env.MODES || 'xlPacked18,xlWide18').split(',')",`
assert.ok(env.XL18_FIT && env.XL18_FIT.endsWith('.json'),'Choose a new file for XL18_FIT')
const output=resolve(env.XL18_FIT)
assert.ok(!output.toLowerCase().startsWith(resolve(root,'..').toLowerCase()+sep),'Keep the aggregate fit outside the website')
const modes=['xlWide18']`)
  swap('let body=await xlKernel18(name)',`let body=(await xlKernel18(name)).replaceAll(
    'usage: GPUBufferUsage.STORAGE','usage: GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC')`)
  swap('await page.evaluate(async','const fit=await page.evaluate(async')
  const i=code.indexOf('function skipRanges18()'),j=code.indexOf('  },{modes,width,height',i)
  if(i<0 || j<=i)throw Error('Expected training script')
  const functions=[inspectBlocks18,accumulate18,blockProfile18,calibrateBlocks18].map(fn=>fn.toString()).join('\n')
  code=code.slice(0,i)+functions+`
    const cfg=lib.TIER_CONFIG.xl
    device.pushErrorScope('validation')
    const gpu=await lib.WebGPUBackend.create({device,canvas:new OffscreenCanvas(w,h),dtype:'f16'})
    const input=gpu.tensor(h,w,4)
    if(!(await import('./kernel/xlWide18')).installIntegerKernels(gpu))throw Error('Missing packed XL')
    const tracker=inspectBlocks18(gpu)
    const model=new lib.TierModel(gpu,input,weights.base,weights.wrapper,cfg.wrapper,cfg.base)
    const report=await calibrateBlocks18(gpu,input,model,tracker,inputs,weights)
    const issue=await device.popErrorScope()
    if(issue)throw Error(issue.message)
    if(errors.length)throw Error(errors.join('\\n'))
    device.destroy()
    return report
`+code.slice(j)
  swap('} finally {await browser.close()}',`
  const {writeFile}=await import('node:fs/promises')
  await writeFile(output,JSON.stringify(fit),{flag:'wx'})
  for(const [index,b] of fit.blocks.entries()){
    console.log(JSON.stringify({index,channels:b.channels,area:b.area,silent:b.silent,delta:b.delta,edge:b.edge}))
  }
} finally {await browser.close()}`)
  return code
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const source=await fitRunner18()
  await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'))
}
