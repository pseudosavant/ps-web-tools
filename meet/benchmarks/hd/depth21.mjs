import assert from 'node:assert/strict'
import {change} from './profile18.mjs'

// For a depthwise layer each output channel multiplies just one input
// channel. Arrange the four coefficients at one tap adjacent to one
// another. A single signed word per tap is enough, even for the last row.
function direct21(gpu,x,layer,k,stride,pair) {
  const w=Math.ceil(x.w/stride), h=Math.ceil(x.h/stride)
  const ox=Math.floor(((w-1)*stride+k-x.w)/2)
  const oy=Math.floor(((h-1)*stride+k-x.h)/2)
  const groups=x.c/4
  const pos=(i,c)=>i*x.c+c
  const {packed,params}=byteRows(layer,k*k,x.c,pos,pos,k*k*x.c)
  const output={w,h,c:x.c,packed:true,buffer:scratch(gpu,'depthwise',w*h*groups)}
  const lanes=pair&&!(w%2)?2:1
  const span=w*h/lanes
  const dotProducts=repeat(k,row=>`{
      ${repeat(k+stride*(lanes-1),j=>`let a${j}=fetch(x+${j}u,y+${row}u,g);`)}
      ${repeat(k,j=>`{
        let m=unpack4xI8(weights[${(row*k+j)*groups}u+g]);
        ${repeat(lanes,l=>`v${l}+=a${j+stride*l}*m;`)}
      }`)}
    }`)
  const run=kernel(gpu,`
    @group(0) @binding(0) var<storage,read> src:array<u32>;
    @group(0) @binding(1) var<storage,read> weights:array<u32>;
    @group(0) @binding(2) var<storage,read> params:array<vec4f>;
    @group(0) @binding(3) var<storage,read_write> dst:array<u32>;
    fn fetch(x:u32,y:u32,g:u32)->vec4i {
      var word=0u;
      if (x<${x.w}u && y<${x.h}u) { word=src[g*${x.w*x.h}u+y*${x.w}u+x]; }
      return unpack4xI8(word^0x80808080u);
    }
    @compute @workgroup_size(64)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      if (id.x >= ${span*groups}u) { return; }
      let g=id.x/${span}u;
      let p=id.x%${span}u;
      let x=p%${w/lanes}u*${stride*lanes}u-${ox}u;
      let y=p/${w/lanes}u*${stride}u-${oy}u;
      ${repeat(lanes,j=>`var v${j}=vec4i(0);`)}
      ${dotProducts}
      ${repeat(lanes,j=>`{
        let a=clamp(vec4f(v${j})*params[g+${groups}u]+params[g],vec4f(0.),vec4f(6.));
        dst[id.x*${lanes}u+${j}u]=pack4xI8(vec4i(round(a*42.5))-vec4i(128));
      }`)}
    }`,[x.buffer,upload(gpu,packed),upload(gpu,params),output.buffer],Math.ceil(span*groups/64))
  return operation(gpu,output,run)
}

export function depth21(source, mode) {
  const rule={direct:'true',direct3:'side===3',direct5:'side===5',paired3:'side===3',paired:'true',early:'x.w*x.h>=1024'}[mode]
  assert.ok(rule)
  return direct21.toString()+'\n'+change(source,'if (x.bytes) return byteDepthwise',
    `if (x.bytes && ${rule}) return direct21(gpu,x,layer,side,stride,${mode.startsWith('paired')})\n  if (x.bytes) return byteDepthwise`)
}
