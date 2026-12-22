// Experimental Small-tier head. Drop the base mask that TierModel never
// consumes. Reuse one interpolation for four adjacent output channel groups.
function compute(gpu, output, code, inputs, groups = 1) {
  const {device,dtype} = gpu
  const source=(dtype==='f16'?'enable f16;':'')+'alias V=vec4<'+dtype+'>;\n'+code
  const module=device.createShaderModule({code:source})
  const pipeline=device.createComputePipeline({layout:'auto',compute:{module,entryPoint:'main'}})
  const buffers=[...inputs,output.buffer]
  const bind=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),
    entries:buffers.map((buffer,binding)=>({binding,resource:{buffer}}))})
  const x=Math.ceil(output.w/8),y=Math.ceil(output.h/8)
  return {output,run(){
    const pass=gpu.computePass()
    pass.setPipeline(pipeline)
    pass.setBindGroup(0,bind)
    pass.dispatchWorkgroups(x,y,groups)
  }}
}

function upsample(gpu,x,layer,cfg,precise) {
  const {w,h,c}=x
  const n=c/4
  const output=gpu.tensor(h*2,w*2,cfg.outChannels || c)
  const k=layer?4:1
  const repeat=f=>Array.from({length:k},(_,i)=>f(i)).join('\n')
  const code=`
    @group(0) @binding(0) var<storage,read> src:array<V>;
    ${layer?`
    @group(0) @binding(1) var<storage,read> weights:array<mat4x4<${gpu.dtype}>>;
    @group(0) @binding(2) var<storage,read> bias:array<V>;`:''}
    @group(0) @binding(${layer?3:1}) var<storage,read_write> dst:array<V>;
    @compute @workgroup_size(8,8)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      if(id.x>=${w*2}u || id.y>=${h*2}u){return;}
      ${precise?`
      let at=vec2f(id.xy)*0.5-0.25;
      let low=vec2i(floor(at));
      let p=vec2u(max(low,vec2i(0)));
      let q=vec2u(min(low+vec2i(1),vec2i(${w-1},${h-1})));
      let f=fract(at);`:`
      let p=id.xy/2u;
      let q=vec2u(clamp(vec2i(p)+2*vec2i(id.xy%2u)-vec2i(1),vec2i(0),vec2i(${w-1},${h-1})));
      let f=vec2f(0.25);`}
      let a=(p.y*${w}u+p.x)*${n}u;
      let b=(p.y*${w}u+q.x)*${n}u;
      let d=(q.y*${w}u+p.x)*${n}u;
      let e=(q.y*${w}u+q.x)*${n}u;
      let g=id.z*${k}u;
      let pixel=(id.y*${w*2}u+id.x)*${output.c/4}u+g;
      ${layer?repeat(i=>`var v${i}=bias[g+${i}u];`):''}
      ${layer?`for(var i=0u;i<${n}u;i++){`:'{let i=g;'}
        let lo=(1.-f.x)*vec4f(src[a+i])+f.x*vec4f(src[b+i]);
        let hi=(1.-f.x)*vec4f(src[d+i])+f.x*vec4f(src[e+i]);
        let t=V((1.-f.y)*lo+f.y*hi);
        ${layer?repeat(i=>`v${i}+=weights[(g+${i}u)*${n}u+i]*t;`):'dst[pixel]=t;'}
      }
      ${layer?repeat(i=>`dst[pixel+${i}u]=clamp(v${i},V(0),V(6));`):''}
    }`
  return compute(gpu,output,code,layer?[x.buffer,gpu.upload(layer.weights).buffer,
    gpu.upload(layer.bias).buffer]:[x.buffer],output.c/4/k)
}

// The two-channel expansion and the alpha projection both use a 3 x 3
// neighborhood. Keep accumulation order unchanged for the parity check.
function spatial(gpu,x,rgb,layer){
  const {w,h,c}=x
  const n=c/4,T=gpu.dtype
  const out=gpu.tensor(h,w,4)
  const bias=layer.bias instanceof Uint16Array?new Uint16Array(4):new Float32Array(4)
  bias.set(layer.bias)
  const taps=Array.from({length:9},(_,i)=>{
    const dx=i%3,dy=Math.floor(i/3)
    return `{
      let x=id.x+${dx}u-1u;
      let y=id.y+${dy}u-1u;
      if(x<${w}u && y<${h}u){
        let p=y*${w}u+x;
        ${rgb?`
        v+=dot(weights[${i}].xy,src[p].xy);
        v+=dot(weights[${9+i}].xyz,rgb[p].xyz);`:`
        for(var j=0u;j<${n}u;j++){v+=weights[${i*n}u+j]*src[p*${n}u+j];}`}
      }
    }`
  }).join('\n')
  const code=`
    @group(0) @binding(0) var<storage,read> src:array<V>;
    @group(0) @binding(1) var<storage,read> weights:array<${rgb?'V':'mat4x2<'+T+'>'}>;
    @group(0) @binding(2) var<storage,read> bias:array<V>;
    ${rgb?'@group(0) @binding(3) var<storage,read> rgb:array<V>;':''}
    @group(0) @binding(${rgb?4:3}) var<storage,read_write> dst:array<V>;
    @compute @workgroup_size(8,8)
    fn main(@builtin(global_invocation_id) id:vec3u){
      if(id.x>=${w}u || id.y>=${h}u){return;}
      var v=bias[0].${rgb?'x':'xy'};
      ${taps}
      dst[id.y*${w}u+id.x]=${rgb?'V(1./(1.+exp(-v)),0,0,0)':'V(max(v,vec2<'+T+'>(0)),0,0)'};
    }`
  return compute(gpu,out,code,[x.buffer,gpu.upload(layer.weights).buffer,
    gpu.upload(bias).buffer,...(rgb?[rgb.buffer]:[])])
}

export function tuneHead(gpu,{spatialPasses=true,precise=false}={}){
  const ops=gpu.ops
  const { Conv2d, BilinearUpsample, UpsampleConv1x1 }=ops
  const skip=output=>({output,run(){}})
  ops.Conv2d=(x,w,cfg)=>cfg.kernel===1&&cfg.outChannels===4&&cfg.activation==='none'?
    skip(x):Conv2d(x,w,cfg)
  ops.UpsampleSigmoid=skip
  ops.BilinearUpsample=(x,cfg)=>cfg.outH===2*x.h&&cfg.outW===2*x.w?
    upsample(gpu,x,null,cfg,precise):BilinearUpsample(x,cfg)
  ops.UpsampleConv1x1=(x,w,cfg)=>cfg.outH===2*x.h&&cfg.outW===2*x.w&&
    cfg.outChannels%16===0&&cfg.activation==='relu6'? upsample(gpu,x,w,cfg,precise):UpsampleConv1x1(x,w,cfg)
  if(spatialPasses){
    ops.ConvExpand=(x,w)=>spatial(gpu,x,null,w)
    ops.UpFinal=(x,rgb,w)=>spatial(gpu,x,rgb,w)
  }
}
