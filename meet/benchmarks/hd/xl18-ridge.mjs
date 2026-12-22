// Approximate the learned residual at a fixed point in the original network.
// Use local training inputs only. Per-image and per-pixel data are discarded.
import {resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {fitRunner18} from './xl18-fit.mjs'
import {change} from './profile18.mjs'

export function trackRidge18(gpu,count) {
  const {DepthwiseConv2d,ProjResidual}=gpu.ops
  let index=-1
  const slots=[]
  gpu.ops.DepthwiseConv2d=(x,...args)=>{
    if(x.bytes)index++
    return DepthwiseConv2d(x,...args)
  }
  gpu.ops.ProjResidual=(x,before,layer)=>{
    const result=ProjResidual(x,before,layer)
    const after=result.output,{w,h,c}=before
    if(after.w!==w || after.h!==h || after.c!==c)throw Error('Expected residual shape')
    const samples=Math.min(96,w*h)
    const n=samples*count*c
    slots.push({index,before,after,w,h,c,samples,
      inputs:new Float32Array(n),delta:new Float32Array(n),surround:new Float32Array(n)})
    return result
  }
  return slots
}

export function captureRidge18(slot,x,y,frame) {
  const {w,h,c,samples,inputs,delta,surround}=slot
  if(x.length!==w*h*c || y.length!==x.length)throw Error('Bad residual tensor')
  for(let k=0;k<samples;k++){
    const p=(Math.floor((k+.5)*w*h/samples)+frame*37)%(w*h)
    const offset=(frame*samples+k)*c
    for(let j=0;j<c;j++) {
      const base=(j>>2)*w*h*4+(j&3)
      const index=base+4*p
      const left=p%w?x[index-4]:x[index]
      const right=p%w<w-1?x[index+4]:x[index]
      const top=p>=w?x[index-4*w]:x[index]
      const bottom=p<w*(h-1)?x[index+4*w]:x[index]
      inputs[offset+j]=x[index]
      delta[offset+j]=y[index]-x[index]
      surround[offset+j]=(left+right+top+bottom)*.25-x[index]
    }
  }
}

export function fitRidge18(slot,penalty=.12) {
  const {index,c,inputs,delta,surround}=slot,n=inputs.length/c
  const mx=new Float64Array(c),my=new Float64Array(c),peak=new Float64Array(c)
  const sums=new Float64Array(c*c),rhs=new Float64Array(c*c)
  for(let p=0;p<n;p++){
    for(let i=0;i<c;i++) {
      mx[i]+=inputs[p*c+i]/n
      my[i]+=delta[p*c+i]/n
      peak[i]=Math.max(peak[i],Math.abs(delta[p*c+i]))
    }
  }
  const row=new Float64Array(c),target=new Float64Array(c)
  for(let p=0;p<n;p++){
    for(let i=0;i<c;i++) {
      row[i]=inputs[p*c+i]-mx[i]
      target[i]=delta[p*c+i]-my[i]
    }
    for(let i=0;i<c;i++){
      const x=row[i],base=i*c
      for(let j=0;j<=i;j++)sums[base+j]+=x*row[j]
      for(let j=0;j<c;j++)rhs[base+j]+=x*target[j]
    }
  }
  // Regularized normal equations. Penalize coefficients by the variance
  // of their input, then solve all output rows with one Cholesky factor.
  for(let i=0;i<c;i++) {
    const base=i*c
    sums[base+i]+=penalty*Math.max(.01*n,sums[base+i])
    for(let j=0;j<=i;j++){
      let s=sums[base+j]
      for(let k=0;k<j;k++)s-=sums[base+k]*sums[j*c+k]
      sums[base+j]=i===j?Math.sqrt(s):s/sums[j*c+j]
    }
    if(!(sums[base+i]>0))throw Error('Nonpositive covariance')
  }
  for(let i=0;i<c;i++) {
    const base=i*c
    for(let k=0;k<i;k++){
      const a=sums[base+k]
      for(let j=0;j<c;j++)rhs[base+j]-=a*rhs[k*c+j]
    }
    for(let j=0;j<c;j++)rhs[base+j]/=sums[base+i]
  }
  for(let i=c-1;i>=0;i--) {
    const base=i*c
    for(let k=i+1;k<c;k++){
      const a=sums[k*c+i]
      for(let j=0;j<c;j++)rhs[base+j]-=a*rhs[k*c+j]
    }
    for(let j=0;j<c;j++)rhs[base+j]/=sums[base+i]
  }
  // WGSL uses column-major four-by-four matrices. Three trailing vectors
  // hold the bias, optional local correction and per-channel bound.
  const packed=new Float16Array(c*c+3*c)
  const y0=c*c
  for(let j=0;j<c;j++){
    let bias=my[j]
    for(let i=0;i<c;i++){
      const at=(j>>2)*c*4+i*4+(j&3)
      packed[at]=rhs[i*c+j]
      bias-=packed[at]*mx[i]
    }
    packed[y0+j]=bias
    packed[y0+j+2*c]=Math.max(.001,1.5*peak[j])
  }
  let baseError=0,linear=0,spatial=0
  for(let j=0;j<c;j++){
    let cross=0,power=0,squared=0
    for(let p=0;p<n;p++){
      let y=Number(packed[y0+j])
      for(let i=0;i<c;i++)y+=packed[(j>>2)*c*4+i*4+(j&3)]*inputs[p*c+i]
      const ref=delta[p*c+j],s=surround[p*c+j],diff=ref-y
      baseError+=ref*ref
      squared+=diff*diff
      cross+=diff*s
      power+=s*s
    }
    const slope=cross/(power+penalty*Math.max(power,.01*n))
    packed[y0+j+c]=slope
    linear+=squared
    spatial+=squared-2*slope*cross+slope*slope*power
  }
  if(!packed.every(Number.isFinite) || !Number.isFinite(linear+spatial))throw Error('Invalid residual fit')
  const bytes=new Uint8Array(packed.buffer)
  let payload=''
  for(let i=0;i<bytes.length;i+=4096)payload+=String.fromCharCode(...bytes.subarray(i,i+4096))
  const round=x=>+Math.sqrt(Math.max(0,x)/Math.max(1e-9,baseError)).toFixed(5)
  return {index,c,n,penalty,linear:round(linear),spatial:round(spatial),payload:btoa(payload)}
}

export async function calibrateRidge18(gpu,input,model,slots,inputs,penalty) {
  const {device}=gpu
  if(slots.length!==17)throw Error('Expected 17 residuals')
  const size=slots.reduce((sum,s)=>sum+2*s.before.buffer.size,0)
  const packed=device.createBuffer({size,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST})
  for(const [frame,[x]] of inputs.entries()){
    device.queue.writeBuffer(input.buffer,0,x)
    model.run()
    const cmd=device.createCommandEncoder()
    let off=0
    for(const {before,after} of slots) {
      cmd.copyBufferToBuffer(before.buffer,0,packed,off,before.buffer.size)
      off+=before.buffer.size
      cmd.copyBufferToBuffer(after.buffer,0,packed,off,after.buffer.size)
      off+=after.buffer.size
    }
    device.queue.submit([cmd.finish()])
    await packed.mapAsync(GPUMapMode.READ)
    const bytes=packed.getMappedRange()
    off=0
    for(const slot of slots){
      const n=slot.before.buffer.size
      captureRidge18(slot,new Float16Array(bytes,off,n/2),new Float16Array(bytes,off+n,n/2),frame)
      off+=2*n
    }
    packed.unmap()
  }
  packed.destroy()
  return {width:input.w,height:input.h,count:inputs.length,blocks:slots.map(s=>fitRidge18(s,penalty))}
}

export async function ridgeRunner18() {
  let code=(await fitRunner18()).replaceAll('XL18_FIT','XL18_RIDGE')
  const swap=(a,b)=>{code=change(code,a,b)}
  const i=code.indexOf('function inspectBlocks18('),j=code.indexOf('const cfg=lib.TIER_CONFIG.xl',i)
  if(i<0 || j<=i)throw Error('Missing XL training path')
  const fns=[trackRidge18,captureRidge18,fitRidge18,calibrateRidge18].map(fn=>fn.toString()).join('\n')
  code=code.slice(0,i)+fns+'\n'+code.slice(j)
  swap('const tracker=inspectBlocks18(gpu)','const tracker=trackRidge18(gpu,inputs.length)')
  swap('calibrateBlocks18(gpu,input,model,tracker,inputs,weights)','calibrateRidge18(gpu,input,model,tracker,inputs,penalty)')
  swap('rounds,batch,hd})','rounds,batch,hd,penalty})')
  swap("hd:'xl'})","hd:'xl',penalty:+(env.XL18_PENALTY||.12)})")
  swap("const output=resolve(env.XL18_RIDGE)",
    `const output=resolve(env.XL18_RIDGE)
assert.ok(!env.XL18_PENALTY || (+env.XL18_PENALTY>0 && +env.XL18_PENALTY<10))`)
  swap('for(const [index,b] of fit.blocks.entries()){','for(const {payload,...stats} of fit.blocks){')
  swap('JSON.stringify({index,channels:b.channels,area:b.area,silent:b.silent,delta:b.delta,edge:b.edge})','JSON.stringify(stats)')
  return code
}

if(process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const source=await ridgeRunner18()
  await import('data:text/javascript;base64,'+Buffer.from(source).toString('base64'))
}
