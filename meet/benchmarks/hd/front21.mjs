// Generator for the adapter, first base convolution and the following spatial filter.
// These are runtime functions. The benchmark injects them into the frozen graph.
import {change} from './profile18.mjs'

function adapter21(gpu,x,a,b) {
  const w=x.w/2,h=x.h/2
  check(Number.isInteger(w)&&Number.isInteger(h)&&a.weights.length===144&&a.bias.length===4&&b.weights.length===16&&b.bias.length===4)
  const output=gpu.tensor(h,w,4)
  const run=kernel(gpu,`
    @group(0) @binding(0) var<storage,read> src:array<V>;
    @group(0) @binding(1) var<storage,read> down:array<mat4x4h>;
    @group(0) @binding(2) var<storage,read> bias:array<V>;
    @group(0) @binding(3) var<storage,read> adapt:array<mat4x4h>;
    @group(0) @binding(4) var<storage,read> off:array<V>;
    @group(0) @binding(5) var<storage,read_write> dst:array<V>;
    @compute @workgroup_size(16,8)
    fn main(@builtin(global_invocation_id) id:vec3u){
      if(id.x>=${w}u || id.y>=${h}u){return;}
      let base=2u*(id.x+id.y*${x.w}u);
      var value=bias[0];
      ${repeat(9,k=>{
        const dx=k%3-1,dy=Math.floor(k/3)-1
        const delta=dx+dy*x.w
        const guard=[dx<0&&'id.x>0u',dy<0&&'id.y>0u'].filter(Boolean)
        return `${guard.length?'if ('+guard.join(' && ')+')':''}{
          value+=down[${k}u]*src[base${delta<0?'-':'+'}${Math.abs(delta)}u];
        }`
      })}
      let r=adapt[0]*max(value,V(0))+off[0];
      dst[id.y*${w}u+id.x]=V(r.xyz,0.);
    }`,[x.buffer,...[a.weights,a.bias,b.weights,b.bias].map(t=>gpu.upload(t).buffer),output.buffer],Math.ceil(w/16),Math.ceil(h/8))
  return operation(gpu,output,run)
}

function front21(gpu,x,layer,cfg,planes,lanes) {
  const w=x.w/2,h=x.h/2,groups=cfg.outChannels/4
  check(cfg.padding==='same'&&cfg.activation==='relu6'&&x.c===4&&groups%lanes===0&&
    layer.weights.length===144*groups&&layer.bias.length===groups*4)
  const output=gpu.tensor(h,w,cfg.outChannels)
  output.planes21=planes
  const run=kernel(gpu,`
    @group(0) @binding(0) var<storage,read> src:array<V>;
    @group(0) @binding(1) var<storage,read> weights:array<mat4x4h>;
    @group(0) @binding(2) var<storage,read> bias:array<V>;
    @group(0) @binding(3) var<storage,read_write> dst:array<V>;
    @compute @workgroup_size(16,8)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      if (id.x>=${w}u || id.y>=${h}u) {return;}
      let base=2u*(id.x+id.y*${x.w}u);
      let g=id.z*${lanes}u;
      ${repeat(lanes,j=>`var v${j}=bias[g+${j}u];`)}
      ${repeat(9,k=>{
        const dx=k%3,dy=Math.floor(k/3)
        const guard=[dx===2&&`id.x+1u<${w}u`,dy===2&&`id.y+1u<${h}u`].filter(Boolean)
        return `${guard.length?'if ('+guard.join(' && ')+')':''}{
          let pix=src[base+${dy*x.w+dx}u];
          ${repeat(lanes,j=>`v${j}+=weights[g+${k*groups+j}u]*pix;`)}
        }`
      })}
      let p=id.y*${w}u+id.x;
      ${repeat(lanes,j=>`dst[${planes?`(g+${j}u)*${w*h}u+p`:`p*${groups}u+g+${j}u`}]=clamp(v${j},V(0),V(6));`)}
    }`,[x.buffer,gpu.upload(layer.weights).buffer,gpu.upload(layer.bias).buffer,output.buffer],Math.ceil(w/16),Math.ceil(h/8),groups/lanes)
  return operation(gpu,output,run)
}

function spatial21(gpu,x,layer,cfg) {
  const {w,h}=x,groups=x.c/4
  check(cfg.stride===1&&cfg.kernel===3&&cfg.padding===1&&cfg.activation==='relu6')
  const n=w*h*groups
  const output={w,h,c:x.c,packed:true,buffer:scratch(gpu,'depthwise',n)}
  const run=kernel(gpu,`
    @group(0) @binding(0) var<storage,read> src:array<V>;
    @group(0) @binding(1) var<storage,read> weights:array<V>;
    @group(0) @binding(2) var<storage,read> bias:array<V>;
    @group(0) @binding(3) var<storage,read_write> dst:array<u32>;
    @compute @workgroup_size(16,8)
    fn main(@builtin(global_invocation_id) id:vec3u){
      if (id.x>=${w}u || id.y>=${h}u) {return;}
      let p=id.z*${w*h}u+id.y*${w}u+id.x;
      var v=bias[id.z];
      ${repeat(9,k=>{
        const dx=k%3-1,dy=Math.floor(k/3)-1,delta=dy*w+dx
        const guard=[dx<0&&'id.x>0u',dx>0&&`id.x+1u<${w}u`,dy<0&&'id.y>0u',dy>0&&`id.y+1u<${h}u`].filter(Boolean)
        return `${guard.length?'if ('+guard.join(' && ')+')':''}{
          v+=src[p${delta<0?'-':'+'}${Math.abs(delta)}u]*weights[${k*groups}u+id.z];
        }`
      })}
      dst[p]=pack4xI8(vec4i(round(vec4f(clamp(v,V(0),V(6)))*42.5))-vec4i(128));
    }`,[x.buffer,gpu.upload(layer.weights).buffer,gpu.upload(layer.bias).buffer,output.buffer],Math.ceil(w/16),Math.ceil(h/8),groups)
  return operation(gpu,output,run)
}

export function fronts21(s,mode) {
  if(mode==='adapter') return adapter21.toString()+'\n'+change(s,
    'return DownAdapter(x, first, second, cfg)','return adapter21(gpu,x,first,second)')
  const planes=mode!=='unroll'
  const lanes=mode==='front1'?1:mode==='front4'?4:2
  s=change(s,'    return Conv2d(x, layer, cfg)',
    `    if(cfg.kernel===3 && cfg.stride===2 && cfg.padding==='same')return front21(gpu,x,layer,cfg,${planes},${lanes})\n    return Conv2d(x, layer, cfg)`)
  if(planes) s=change(s,'=> depthwise(gpu, x, layer, cfg)','=> x.planes21?spatial21(gpu,x,layer,cfg):depthwise(gpu, x, layer, cfg)')
  return front21.toString()+'\n'+spatial21.toString()+'\n'+s
}
