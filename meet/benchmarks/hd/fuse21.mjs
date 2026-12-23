// Keep the 32-channel intermediate in workgroup memory. The additional
// convolution halo can be more expensive than another round trip to memory.
import {change} from './profile18.mjs'

function fused21(gpu,x,layer,cfg,bx,by,lanes) {
  const {w,h,first,src}=x
  const groups=x.c/4
  const pitch=bx+2, rows=by+2, n=pitch*rows
  check(src.c===4 && groups%lanes===0 && cfg.stride===1 && cfg.kernel===3 &&
    cfg.padding===1 && cfg.activation==='relu6' && first.weights.length===144*groups &&
    first.bias.length===x.c && layer.bias.length===x.c && layer.weights.length===36*groups)
  const output={w,h,c:x.c,packed:true,buffer:scratch(gpu,'depthwise',w*h*groups)}
  const run=kernel(gpu,`
    @group(0) @binding(0) var<storage,read> src:array<V>;
    @group(0) @binding(1) var<storage,read> weights:array<mat4x4h>;
    @group(0) @binding(2) var<storage,read> bias:array<V>;
    @group(0) @binding(3) var<storage,read> spatial:array<V>;
    @group(0) @binding(4) var<storage,read> off:array<V>;
    @group(0) @binding(5) var<storage,read_write> dst:array<u32>;
    var<workgroup> tile:array<V,${n*lanes}>;
    @compute @workgroup_size(${bx},${by})
    fn main(@builtin(workgroup_id) team:vec3u,@builtin(local_invocation_id) local:vec3u,
      @builtin(global_invocation_id) id:vec3u,@builtin(local_invocation_index) lane:u32) {
      let base=team.xy*vec2u(${bx}u,${by}u)-vec2u(1u);
      let g=id.z*${lanes}u;
      for(var i=lane; i<${n}u; i+=${bx*by}u) {
        let xy=base+vec2u(i%${pitch}u,i/${pitch}u);
        if(xy.x<${w}u && xy.y<${h}u){
          let start=2u*(xy.x+xy.y*${src.w}u);
          ${repeat(lanes,j=>`var v${j}=bias[g+${j}u];`)}
          ${repeat(9,k=>{
            const dx=k%3,dy=Math.floor(k/3)
            const guard=[dx===2&&`xy.x+1u<${w}u`,dy===2&&`xy.y+1u<${h}u`].filter(Boolean)
            return `${guard.length?'if ('+guard.join(' && ')+')':''}{
              let pix=src[start+${dy*src.w+dx}u];
              ${repeat(lanes,j=>`v${j}+=weights[g+${k*groups+j}u]*pix;`)}
            }`
          })}
          ${repeat(lanes,j=>`tile[i+${n*j}u]=clamp(v${j},V(0),V(6));`)}
        }
      }
      workgroupBarrier();
      if(id.x>=${w}u||id.y>=${h}u){return;}
      let t=local.x+local.y*${pitch}u;
      let p=id.y*${w}u+id.x;
      ${repeat(lanes,j=>`{
        let channel=g+${j}u;
        var v=off[channel];
        ${repeat(9,k=>`v+=tile[t+${n*j+Math.floor(k/3)*pitch+k%3}u]*spatial[${k*groups}u+channel];`)}
        dst[p+channel*${w*h}u]=pack4xI8(vec4i(round(vec4f(clamp(v,V(0),V(6)))*42.5))-vec4i(128));
      }`)}
    }`,[src.buffer,...[first.weights,first.bias,layer.weights,layer.bias].map(t=>gpu.upload(t).buffer),output.buffer],
    Math.ceil(w/bx),Math.ceil(h/by),groups/lanes)
  return operation(gpu,output,run)
}

export function fuse21(s,mode) {
  const [,layout,lanes]=/^fuse(wide|square|short)([124])$/.exec(mode)
  const bx=layout==='wide'?32:16,by=layout==='square'?16:8
  s=change(s,'    return Conv2d(x, layer, cfg)',
    `    if(cfg.kernel===3 && cfg.stride===2 && cfg.padding==='same' && cfg.activation==='relu6')
      return skip({w:x.w/2,h:x.h/2,c:cfg.outChannels,first:layer,src:x})
    return Conv2d(x, layer, cfg)`)
  s=change(s,'=> depthwise(gpu, x, layer, cfg)','=> x.first?fused21(gpu,x,layer,cfg,'+[bx,by,lanes].join(',')+'): depthwise(gpu, x, layer, cfg)')
  return fused21.toString()+'\n'+s
}
