// These functions are injected into the pinned integer module by kernels16.mjs.
// Keep them independent of Node globals. All calibration happens at graph build.
export function depth8(gpu,x,layer,cfg,useDot) {
  const {kernel:k,stride}=cfg
  check(x.bytes && (k===3 || k===5) && cfg.activation==='relu6')
  const w=Math.ceil(x.w/stride),h=Math.ceil(x.h/stride)
  const ox=Math.floor(((w-1)*stride+k-x.w)/2), oy=Math.floor(((h-1)*stride+k-x.h)/2)
  const groups=x.c/4, taps=k*k, n=Math.ceil(taps/4)
  const f=floats(layer.weights)
  const packed=new Int8Array((useDot?n*4:taps)*x.c)
  const params=new Float32Array(x.c*2)
  params.set(floats(layer.bias))
  for(let c=0;c<x.c;c++){
    let peak=0, sum=0
    for(let i=0;i<taps;i++)peak=Math.max(peak,Math.abs(f[i*x.c+c]))
    const scale=(peak||1)/127
    for(let i=0;i<taps;i++){
      const q=Math.round(f[i*x.c+c]/scale)
      const p=useDot ? ((i>>2)*x.c+c)*4+(i&3) : i*x.c+c
      packed[p]=q
      sum+=q
    }
    params[c+x.c]=scale*6/255
    if(useDot)params[c]+=128*sum*params[c+x.c]
  }
  const output={w,h,c:x.c,packed:true,buffer:storage(gpu,w*h*groups)}
  const gather=i=>i>=taps?'0u':`loadPixel(x+${i%k}u,y+${Math.floor(i/k)}u,g)`
  const dotProducts=useDot && repeat(n,i=>`{
    let t=vec4u(${[0,1,2,3].map(j=>gather(4*i+j)).join(',')});
    let m=weights[${i*groups}u+g];
    ${repeat(4,j=>`v[${j}] += dot4I8Packed(pack4xU8((t >> vec4u(${8*j}u)) & vec4u(255u)) ^ 0x80808080u, m[${j}]);`)}
  }`)
  const run=kernel(gpu,`
    @group(0) @binding(0) var<storage,read> src:array<u32>;
    @group(0) @binding(1) var<storage,read> weights:array<${useDot?'vec4u':'u32'}>;
    @group(0) @binding(2) var<storage,read> params:array<vec4f>;
    @group(0) @binding(3) var<storage,read_write> dst:array<u32>;
    fn loadPixel(x:u32,y:u32,g:u32)->u32 {
      if(x>=${x.w}u || y>=${x.h}u){return 0u;}
      return src[(y*${x.w}u+x)*${groups}u+g];
    }
    @compute @workgroup_size(64)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      if(id.x>=${w*h*groups}u){return;}
      let g=id.x%${groups}u;
      let p=id.x/${groups}u;
      let x=p%${w}u*${stride}u-${ox}u;
      let y=p/${w}u*${stride}u-${oy}u;
      var v=vec4i(0);
      ${useDot?dotProducts:`
      for(var j=0u;j<${k}u;j++){
        for(var i=0u;i<${k}u;i++){
          let m=weights[(j*${k}u+i)*${groups}u+g];
          v+=vec4i(unpack4xU8(loadPixel(x+i,y+j,g)))*unpack4xI8(m);
        }
      }`}
      let a=clamp(vec4f(v)*params[g+${groups}u]+params[g],vec4f(0.),vec4f(6.));
      dst[id.x]=pack4xI8(vec4i(round(a*42.5))-vec4i(128));
    }`,[x.buffer,upload(gpu,packed),upload(gpu,params),output.buffer],Math.ceil(w*h*groups/64))
  return operation(gpu,output,run)
}

// Predict the two features used by the final RGB head. The incoming
// upsampled tensor is encoded directly in the previous pass.
export function head8(gpu,x,layer) {
  const {w,h}=x
  check(x.bytes && x.c===32 && layer.bias.length===2 && layer.weights.length===576)
  const raw=floats(layer.weights)
  const packed=new Int8Array(576)
  const params=new Float32Array(4)
  params.set(floats(layer.bias))
  for(let c=0;c<2;c++){
    let peak=0, sum=0
    for(let i=c;i<576;i+=2)peak=Math.max(peak,Math.abs(raw[i]))
    const scale=(peak||1)/127
    for(let i=0;i<288;i++){
      const q=Math.round(raw[2*i+c]/scale)
      packed[(i>>2)*8+c*4+(i&3)]=q
      sum+=q
    }
    params[2+c]=scale*6/255
    params[c]+=128*sum*params[2+c]
  }
  const output=gpu.tensor(h,w,4)
  const run=kernel(gpu,`
    @group(0) @binding(0) var<storage,read> src:array<u32>;
    @group(0) @binding(1) var<storage,read> weights:array<vec2u>;
    @group(0) @binding(2) var<storage,read> params:array<vec2f>;
    @group(0) @binding(3) var<storage,read_write> dst:array<V>;
    @compute @workgroup_size(8,8)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      if(id.x>=${w}u || id.y>=${h}u){return;}
      var v=vec2i(0);
      for(var k=0u;k<9u;k++){
        let x=id.x+k%3u-1u;
        let y=id.y+k/3u-1u;
        let inside=x<${w}u && y<${h}u;
        let p=(y*${w}u+x)*8u;
        for(var j=0u;j<8u;j++){
          var a=0x80808080u;
          if(inside){a=src[p+j];}
          let m=weights[8u*k+j];
          v+=vec2i(dot4I8Packed(a,m.x),dot4I8Packed(a,m.y));
        }
      }
      let z=max(vec2f(0.),params[0]+vec2f(v)*params[1]);
      dst[id.y*${w}u+id.x]=V(vec2h(z),0,0);
    }`,[x.buffer,upload(gpu,packed),upload(gpu,params),output.buffer],Math.ceil(w/8),Math.ceil(h/8))
  return operation(gpu,output,run)
}
