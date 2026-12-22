// Experimental WebGPU 3x3 decoder for the Longpipe Small encoder.
// Compile the input widths and tile a pair of horizontal pixels. The dot
// path packs the two input tensors together with a one-pixel zero border.
function pipeline(device, code, buffers, x, y, z = 1) {
  const program = device.createComputePipeline({
    layout:'auto', compute:{module:device.createShaderModule({code}),entryPoint:'main'}
  })
  const group = device.createBindGroup({
    layout:program.getBindGroupLayout(0),
    entries:buffers.map((buffer,binding)=>({binding,resource:{buffer}}))
  })
  return pass=>{
    pass.setPipeline(program)
    pass.setBindGroup(0,group)
    pass.dispatchWorkgroups(x,y,z)
  }
}

function upload(device, array) {
  const buffer = device.createBuffer({size:array.byteLength,usage:GPUBufferUsage.STORAGE,mappedAtCreation:true})
  new Uint8Array(buffer.getMappedRange()).set(new Uint8Array(array.buffer,array.byteOffset,array.byteLength))
  buffer.unmap()
  return buffer
}

const range = (n,cb)=> Array.from({length:n},(_,i)=>cb(i)).join('\n')
function tiled(gpu, a,b,layer) {
  const {w,h}=a, A=a.c/4, B=b.c/4, O=layer.bias.length/4
  const output=gpu.tensor(h,w,O*4)
  const input=(name,groups,offset)=>`
    for(var t=0u;t<${groups}u;t++) {
      let m = kernel[(k*${O}u+id.z)*${A+B}u+${offset}u+t];
      if (x >= 0 && x < ${w}) { v0 += m * ${name}[i*${groups}u+t]; }
      if (x+1 >= 0 && x+1 < ${w}) { v1 += m * ${name}[(i+1u)*${groups}u+t]; }
    }`
  const run=pipeline(gpu.device,`
    enable f16;
    @group(0) @binding(0) var<storage,read> lo:array<vec4h>;
    @group(0) @binding(1) var<storage,read> hi:array<vec4h>;
    @group(0) @binding(2) var<storage,read> kernel:array<mat4x4h>;
    @group(0) @binding(3) var<storage,read> bias:array<vec4h>;
    @group(0) @binding(4) var<storage,read_write> dst:array<vec4h>;
    @compute @workgroup_size(8,8)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      if(id.x*2u>=${w}u || id.y>=${h}u) {return;}
      var v0=bias[id.z];
      var v1=v0;
      for (var k=0u;k<9u;k++) {
        let y=i32(id.y+k/3u)-1;
        if (y<0 || y>=${h}) {continue;}
        let x=i32(id.x*2u+k%3u)-1;
        let i=u32(y*${w}+x);
        ${input('lo',A,0)}
        ${input('hi',B,A)}
      }
      let o=(id.y*${w}u+id.x*2u)*${O}u+id.z;
      dst[o]=clamp(v0,vec4h(0.),vec4h(6.));
      dst[o+${O}u]=clamp(v1,vec4h(0.),vec4h(6.));
    }`,[a.buffer,b.buffer,gpu.upload(layer.weights).buffer,gpu.upload(layer.bias).buffer,output.buffer],
    Math.ceil(w/16),Math.ceil(h/8),O)
  return {output,run(){run(gpu.computePass())}}
}

// Separate scales per output channel and source branch. The bounded
// decoder activations and the residual skip features have different ranges.
export function decoderWeights(layer, A, B, bound) {
  const O=layer.bias.length/4, groups=A+B
  const floats=a=>new Float16Array(a.buffer,a.byteOffset,a.length)
  const src=floats(layer.weights)
  const words=new Int8Array(src.length)
  const params=new Float32Array(12*O)
  params.set(floats(layer.bias))
  if (src.length !== 9*16*groups*O) throw Error('Invalid spatial weight count')
  for(let o=0;o<O;o++) for(let r=0;r<4;r++) {
    const c=4*o+r
    for(const [start,end,step,slot] of [[0,A,6/255,1],[A,groups,bound/127,2]]) {
      if (start===end) continue
      let peak=0, sum=0
      for(let k=0;k<9;k++) for(let i=start;i<end;i++) {
        const p=((k*O+o)*groups+i)*16
        for(let j=0;j<4;j++) peak=Math.max(peak,Math.abs(src[p+j*4+r]))
      }
      const scale=(peak||1)/127
      for(let k=0;k<9;k++) for(let i=start;i<end;i++) {
        const p=((k*O+o)*groups+i)*16
        for(let j=0;j<4;j++) {
          const q=Math.round(src[p+j*4+r]/scale)
          words[p+r*4+j]=q
          sum+=q
        }
      }
      params[slot*4*O+c]=step*scale
      if(start===0) params[c]+=128*step*scale*sum
    }
  }
  return {words,params}
}

function dotConv(gpu,a,b,layer,pixels) {
  const {device}=gpu
  const {w,h}=a, A=a.c/4, B=b ? b.c/4 : 0, G=A+B, O=layer.bias.length/4
  const output=gpu.tensor(h,w,O*4)
  const bound=B===6?42:36
  const {words,params}=decoderWeights(layer,A,B,bound)
  const count=(w+2)*(h+2)*G
  const packed=device.createBuffer({size:count*4,usage:GPUBufferUsage.STORAGE})
  const pack=pipeline(device,`
    enable f16;
    @group(0) @binding(0) var<storage,read> lo:array<vec4h>;
    @group(0) @binding(1) var<storage,read_write> dst:array<u32>;
    ${b?'@group(0) @binding(2) var<storage,read> hi:array<vec4h>;':''}
    @compute @workgroup_size(128)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      let pos=id.x;
      if (pos>=${count}u) {return;}
      let g=pos%${G}u;
      let x=(pos/${G}u)%${w+2}u-1u;
      let y=pos/${(w+2)*G}u-1u;
      let p=y*${w}u+x;
      let inside=x<${w}u && y<${h}u;
      if (g<${A}u) {
        var u=vec4i(-128);
        if (inside) { u+=vec4i(round(vec4f(lo[p*${A}u+g])*42.5)); }
        dst[pos]=pack4xI8(u);
      }${b?` else {
        var u=vec4i(0);
        if (inside) {u=vec4i(round(clamp(vec4f(hi[p*${B}u+g-${A}u])*${127/bound},vec4f(-127.),vec4f(127.))));}
        dst[pos]=pack4xI8(u);
      }`:''}
    }`,[a.buffer,packed,...(b?[b.buffer]:[])],Math.ceil(count/128))
  const accumulate=(from,to,v)=>`
      for(var g=${from}u;g<${to}u;g++) {
        let m=kernel[base+g];
        ${range(pixels,i=>`
          let t${i}=src[p+g+${i*G}u];
          ${v}${i}+=vec4i(dot4I8Packed(t${i},m.x),dot4I8Packed(t${i},m.y),dot4I8Packed(t${i},m.z),dot4I8Packed(t${i},m.w));`)}
      }`
  const dot=pipeline(device,`
    enable f16;
    @group(0) @binding(0) var<storage,read> src:array<u32>;
    @group(0) @binding(1) var<storage,read> kernel:array<vec4u>;
    @group(0) @binding(2) var<storage,read> params:array<vec4f>;
    @group(0) @binding(3) var<storage,read_write> dst:array<vec4h>;
    @compute @workgroup_size(8,8)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      let x=id.x*${pixels}u;
      let y=id.y;
      if(x>=${w}u || y>=${h}u) {return;}
      ${range(pixels,i=>`var a${i}=vec4i(0); var b${i}=vec4i(0);`)}
      for(var k=0u;k<9u;k++) {
        let p=((y+k/3u)*${w+2}u+x+k%3u)*${G}u;
        let base=(k*${O}u+id.z)*${G}u;
        ${accumulate(0,A,'a')}
        ${b?accumulate(A,G,'b'):''}
      }
      let i=(y*${w}u+x)*${O}u+id.z;
      ${range(pixels,j=>`let result${j}=params[id.z]+vec4f(a${j})*params[${O}u+id.z]+vec4f(b${j})*params[${2*O}u+id.z];
      dst[i+${j*O}u]=vec4h(clamp(result${j},vec4f(0.),vec4f(6.)));`)}
    }`,[packed,upload(device,words),upload(device,params),output.buffer],Math.ceil(w/(8*pixels)),Math.ceil(h/8),O)
  return {output,run(){const pass=gpu.computePass();pack(pass);dot(pass)}}
}

export function tuneDecoder(gpu, mode) {
  if (gpu.dtype!=='f16') throw Error('Experiment requires shader-f16')
  const {Conv2d}=gpu.ops
  gpu.ops.ConcatConv2d=(a,b,layer)=>{
    if(a.w%2!==0) throw Error('Odd width in decoder')
    return mode==='tile'?tiled(gpu,a,b,layer):dotConv(gpu,a,b,layer,mode==='single'?1:2)
  }
  if (mode==='both') gpu.ops.Conv2d=(a,layer,cfg)=>{
    if (cfg.kernel===3 && cfg.stride===1 && cfg.padding===1 &&
        cfg.activation==='relu6' && [32,64].includes(a.c) && a.c===cfg.outChannels && a.w%2===0) {
      return dotConv(gpu,a,null,layer,2)
    }
    return Conv2d(a,layer,cfg)
  }
}
