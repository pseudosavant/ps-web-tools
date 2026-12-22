// In-memory edits to the pinned beta 16 Small network. The runner never
// falls back to software or to a different set of kernels.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'

let original
const swap=(s,from,to)=>{
  assert.equal(s.split(from).length,2,'Missing unique shader site '+from)
  return s.replace(from,()=>to)
}
function edit(source,start,end,fn){
  const a=source.indexOf('function '+start+'('), b=source.indexOf('function '+end+'(',a)
  assert.ok(a>0&&b>a)
  return source.slice(0,a)+fn(source.slice(a,b))+source.slice(b)
}

function pair(source) {
  source=edit(source,'byteHead','head',s=>s
    .replace('const output = gpu.tensor(h, w, 4)','const output = { w, h, c: 4, pair: true, buffer: storage(gpu,w*h) }')
    .replace('dst:array<V>', 'dst:array<vec2h>')
    .replace('V(vec2h(z),0,0)', 'vec2h(z)'))
  source=edit(source,'upsample','byteHead',s=>{
    s=swap(s,'const encode =', 'const T = input.pair ? "vec2h" : "V", F = input.pair ? "vec2f" : "vec4f"\n  const encode =')
    s=swap(s,'const output = encode ?', 'const output = input.pair ? { w:2*w,h:2*h,c,pair:true,buffer:storage(gpu,4*w*h) } : encode ?')
    return s.replace('src:array<V>','src:array<${T}>')
      .replace("encode ? 'u32' : 'V'","encode ? 'u32' : T")
      .replaceAll('vec4f(src','${F}(src').replace('let t = V(', 'let t = ${T}(')
  })
  return edit(source,'head','installIntegerKernels',s=>s.replace('src:array<V>','src:array<vec2h>'))
}

// Interpolate once per workgroup into a tiled two-channel scratch buffer.
// Include a one-pixel border for the final convolution.
function tile(source,n) {
  source=swap(source,'const encode = !layer && c === 32',`if (input.pair) return {output:{w:w*2,h:h*2,c:4,paired:true,buffer:input.buffer},run(){}}
  const encode = !layer && c === 32`)
  return edit(source,'head','installIntegerKernels',s=>{
    s=swap(s,'@compute @workgroup_size(8,8)',`var<workgroup> tile:array<vec2h,${(n+2)**2}>;
    @compute @workgroup_size(${n},${n})`)
    s=swap(s,'fn main(@builtin(global_invocation_id) id:vec3u) {',`fn main(@builtin(global_invocation_id) id:vec3u,@builtin(local_invocation_id) local:vec3u) {
      for(var i=local.y*${n}u+local.x;i<${(n+2)**2}u;i+=${n*n}u){
        let xy=id.xy-local.xy+vec2u(i%${n+2}u,i/${n+2}u)-vec2u(1u);
        if (xy.x<\${w}u && xy.y<\${h}u) {
          let p=xy/2u;
          let q=vec2u(clamp(vec2i(p)+2*vec2i(xy%2u)-vec2i(1),vec2i(0),vec2i(\${w/2-1},\${h/2-1})));
          let lo=.75*vec2f(src[p.y*\${w/2}u+p.x])+.25*vec2f(src[p.y*\${w/2}u+q.x]);
          let hi=.75*vec2f(src[q.y*\${w/2}u+p.x])+.25*vec2f(src[q.y*\${w/2}u+q.x]);
          tile[i]=vec2h(.75*lo+.25*hi);
        }
      }
      workgroupBarrier();`)
    return s.replace('weights[${i}].xy, src[p].xy','weights[${i}].xy, tile[(local.y+${Math.floor(i/3)}u)*'+(n+2)+'u+local.x+${i%3}u]')
      .replace('Math.ceil(w / 8), Math.ceil(h / 8)','Math.ceil(w / '+n+'), Math.ceil(h / '+n+')')
  })
}

// Keep upsampling deferred until the decoder packs high and low features.
function direct(source){
  source=swap(source,'const encode = !layer && c === 32',`if (!layer && c>32) return {output:{w:w*2,h:h*2,c,deferred:true,buffer:input.buffer},run(){}}
  const encode = !layer && c === 32`)
  return swap(source,'if (inside) { u += vec4i(round(vec4f(lo[p*${a}u+g])*42.5)); }',`if (inside) {
          let xy=vec2u(x,y);
          let r=xy/2u;
          let t=vec2u(clamp(vec2i(r)+2*vec2i(xy%2u)-vec2i(1),vec2i(0),vec2i(\${w/2-1},\${h/2-1})));
          let left=.75*vec4f(lo[(r.y*\${w/2}u+r.x)*\${a}u+g])+.25*vec4f(lo[(r.y*\${w/2}u+t.x)*\${a}u+g]);
          let right=.75*vec4f(lo[(t.y*\${w/2}u+r.x)*\${a}u+g])+.25*vec4f(lo[(t.y*\${w/2}u+t.x)*\${a}u+g]);
          u += vec4i(round(vec4f(V(.75*left+.25*right))*42.5));
        }`)
}

// Restrict the 32-channel upsampling output to 256 linear levels.
function squash(src){
  return edit(src,'upsample','byteHead',s=>{
    s=swap(s,'const output = input.pair ?',`const output = layer ? { w:w*2,h:h*2,c,compact:true,buffer:storage(gpu,w*h*c) } : input.pair ?`)
    s=swap(s,"encode ? 'u32' : T","encode || layer ? 'u32' : T")
    s=swap(s,'src:array<${T}>',"src:array<${input.compact?'u32':T}>")
    s=swap(s,'@compute @workgroup_size(8,8)',`\${input.compact?'fn load(i:u32)->vec4f {return vec4f(unpack4xU8(src[i]))*(6./255.);}':\`fn load(i:u32)->\${F} {return \${F}(src[i]);}\`}
    @compute @workgroup_size(8,8)`)
    s=s.replace(/\$\{F\}\(src\[([abde])\+i\]\)/g,'load($1+i)')
    return swap(s,'=clamp(v${i},V(0),V(6));','=pack4xU8(vec4u(round(vec4f(clamp(v${i},V(0),V(6)))*42.5)));')
  })
}

// Evaluate the 32x32 projection at the previous resolution. Only the
// affine part commutes with bilinear interpolation, so clamp afterward.
function project(src){
  return edit(src,'upsample','byteHead',s=>{
    s=swap(s,'  const buffers = [input.buffer]',`  if(layer) {
    const reduced=storage(gpu,w*h*groups*2)
    const prepare=kernel(gpu,\`
    @group(0) @binding(0) var<storage,read> src:array<V>;
    @group(0) @binding(1) var<storage,read> weights:array<mat4x4h>;
    @group(0) @binding(2) var<storage,read> bias:array<V>;
    @group(0) @binding(3) var<storage,read_write> dst:array<V>;
    @compute @workgroup_size(64)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      if (id.x >= \${w*h*groups}u) {return;}
      let j=id.x%8u;
      var v=bias[j];
      for(var i=0u;i<8u;i++){
        v+=weights[j*8u+i]*src[id.x-j+i];
      }
      dst[id.x]=v;
    }\`,[input.buffer,gpu.upload(layer.weights).buffer,gpu.upload(layer.bias).buffer,reduced], Math.ceil(w*h*groups/64))
    const interpolation=upsample(gpu,{w,h,c,raw:true,buffer:reduced},cfg)
    return {output:interpolation.output,run(){prepare(gpu.computePass());interpolation.run()}}
  }
  const buffers = [input.buffer]`)
    s=swap(s,'const encode = !layer && c === 32','const encode = !layer && c === 32 && !input.raw')
    return swap(s,": 'dst[pixel]=t;'",": input.raw ? 'dst[pixel]=clamp(t,V(0),V(6));' : 'dst[pixel]=t;'")
  })
}

// Coalesce consecutive channel reads. All 8 groups of the half-resolution
// tensor run in a single workgroup per 4x4 tile instead of 8 dispatch layers.
function align(src){
  return edit(src,'upsample','byteHead',s=>{
    s=swap(s,'@compute @workgroup_size(8,8)\n    fn main(@builtin(global_invocation_id) id:vec3u) {',`@compute @workgroup_size(8,8)
    fn main(@builtin(global_invocation_id) linear:vec3u) {
      let id = \${encode ? 'vec3u(linear.x/8u,linear.y,linear.x%8u)' : 'linear'};`)
    s=swap(s,'Math.ceil(w / 4), Math.ceil(h / 4), layer ? groups / 4 : groups','encode ? 2*w : Math.ceil(w / 4), Math.ceil(h / 4), encode ? 1 : layer ? groups / 4 : groups')
    return s
  })
}

// Fuse the 32-channel bilinear interpolation and the 3x3 feature head.
// Flatten channels within the tile for contiguous reads.
function fuseHead(src,n){
  src=swap(src,'const encode = !layer && c === 32',`if(!layer && c===32) return {output:{w:w*2,h:h*2,c,bytes:true,buffer:input.buffer},run(){}}
  const encode = !layer && c === 32`)
  const side=n+2
  return edit(src,'byteHead','head',s=>{
    s=swap(s,'src:array<u32>','src:array<V>')
    s=swap(s,'@compute @workgroup_size(8,8)\n    fn main(@builtin(global_invocation_id) id:vec3u) {',`var<workgroup> feature:array<u32,${side*side*8}>;
    @compute @workgroup_size(${n},${n})
    fn main(@builtin(global_invocation_id) id:vec3u,@builtin(local_invocation_id) local:vec3u) {
      for(var i=local.y*${n}u+local.x;i<${side*side*8}u;i+=${n*n}u) {
        let uv=id.xy-local.xy+vec2u(i/8u%${side}u,i/${8*side}u)-vec2u(1u);
        var word=0x80808080u;
        if(uv.x<\${w}u && uv.y<\${h}u) {
          let p=uv/2u;
          let q=vec2u(clamp(vec2i(p)+2*vec2i(uv%2u)-vec2i(1),vec2i(0),vec2i(\${w/2-1},\${h/2-1})));
          let a=(p.y*\${w/2}u+p.x)*8u+i%8u;
          let b=(p.y*\${w/2}u+q.x)*8u+i%8u;
          let d=(q.y*\${w/2}u+p.x)*8u+i%8u;
          let e=(q.y*\${w/2}u+q.x)*8u+i%8u;
          let lo=.75*vec4f(src[a])+.25*vec4f(src[b]);
          let hi=.75*vec4f(src[d])+.25*vec4f(src[e]);
          word=pack4xI8(vec4i(round(vec4f(V(.75*lo+.25*hi))*42.5))-vec4i(128));
        }
        feature[i]=word;
      }
      workgroupBarrier();`)
    s=s.replace(/let x = id.x\+k[\s\S]*?if \(inside\) \{ a = src\[p\+j\]; \}/,`let p=((local.y+k/3u)*${side}u+local.x+k%3u)*8u;
        for(var j=0u;j<8u;j++) {
          let a=feature[p+j];`)
    return swap(s,'Math.ceil(w / 8), Math.ceil(h / 8)','Math.ceil(w / '+n+'), Math.ceil(h / '+n+')')
  })
}

// The stem's 16 channels have no residual consumer. Keep all four vectors
// in registers until their common scale is known, then store bytes directly.
function stem(src){
  src=swap(src,'  // Only the 128-channel bottleneck feeds',`  if (!expand && out === 4 && !skip) {
    const scales=storage(gpu,w*h)
    const output={w,h,c:16,scales,buffer:storage(gpu,4*w*h)}
    const run=kernel(gpu,\`
    @group(0) @binding(0) var<storage,read> src:array<u32>;
    @group(0) @binding(1) var<storage,read> weights:array<vec4u>;
    @group(0) @binding(2) var<storage,read> params:array<vec4f>;
    @group(0) @binding(3) var<storage,read_write> dst:array<u32>;
    @group(0) @binding(4) var<storage,read_write> scales:array<f32>;
    @compute @workgroup_size(64)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      if(id.x>=\${w*h}u) {return;}
      \${repeat(4,i=>\`var v\${i}=vec4i(0);\`)}
      for(var k=0u;k<\${groups}u;k++){
        let a=src[id.x*\${groups}u+k];
        \${repeat(4,i=>\`{
          let m=weights[\${i*groups}u+k];
          v\${i} += \${dot('a')};
        }\`)}
      }
      var peak=vec4f(.00001);
      \${repeat(4,i=>\`let t\${i}=vec4f(V(vec4f(v\${i})*params[\${i+4}]+params[\${i}]));
      peak=max(peak,abs(t\${i}));\`)}
      let scale=max(max(peak.r,peak.g),max(peak.b,peak.a))/127.;
      scales[id.x]=scale;
      let inverse=1./scale;
      \${repeat(4,i=>\`dst[id.x*4u+\${i}u]=pack4xI8(vec4i(round(t\${i}*inverse)));\`)}
    }\`,[x.buffer,...params,output.buffer,scales],Math.ceil(w*h/64))
    return operation(gpu,output,run)
  }
  // Only the 128-channel bottleneck feeds`)
  return swap(src,'const packed = expand ? packDynamic(gpu, x) : x','const packed = expand && !x.scales ? packDynamic(gpu, x) : x')
}

export function buffers17(name) {
  original??=execFileSync('git',['show','8b1659421c9877afb6d1ea0f39aca5ef612e958f:meet/longpipe-integer.js'],
    {cwd:fileURLToPath(new URL('../../',import.meta.url)),encoding:'utf8'})
  let src=original
  const modes=name.split('+')
  for(const mode of modes) assert.ok(['int','pair','tile8','tile16','direct','squash','project','align','fuse8','fuse16','stem'].includes(mode),mode)
  assert.equal(modes.length,new Set(modes).size)
  assert.ok(!modes.includes('int') || modes.length===1)
  const paired=modes.some(x=>x==='pair'||x.startsWith('tile'))
  assert.ok(modes.filter(x=>x==='pair'||x.startsWith('tile')).length<=1)
  assert.ok(modes.filter(x=>x==='align'||x.startsWith('fuse')||x==='project'||x==='squash').length<=1)
  assert.ok(!modes.includes('squash')||paired)
  if(paired)src=pair(src)
  if(modes.includes('tile8'))src=tile(src,8)
  if(modes.includes('tile16'))src=tile(src,16)
  if(modes.includes('direct'))src=direct(src)
  if(modes.includes("squash"))src=squash(src)
  if(modes.includes("project"))src=project(src)
  if(modes.includes("align"))src=align(src)
  if(modes.includes("fuse8"))src=fuseHead(src,8)
  if(modes.includes("fuse16"))src=fuseHead(src,16)
  if(modes.includes("stem"))src=stem(src)
  return src
}
