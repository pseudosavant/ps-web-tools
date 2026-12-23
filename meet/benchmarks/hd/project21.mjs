// One thread computes all channels of small projections. Peak reduction and
// packing share those registers rather than fetching the tensor twice more.
import {change} from './profile18.mjs'

function project21(gpu,buffers,groups,out,output,skip) {
  const n=output.w*output.h
  const bytes=scratch(gpu,'dynamic',n*out)
  const scales=scratch(gpu,'scale',n)
  output.project21={buffer:bytes,scales}
  const run=kernel(gpu,`
    @group(0) @binding(0) var<storage,read> src:array<u32>;
    @group(0) @binding(1) var<storage,read> weights:array<vec4u>;
    @group(0) @binding(2) var<storage,read> params:array<vec4f>;
    @group(0) @binding(3) var<storage,read_write> dst:array<V>;
    ${skip?'@group(0) @binding(4) var<storage,read> residual:array<V>;':''}
    @group(0) @binding(${buffers.length}) var<storage,read_write> dynamic:array<u32>;
    @group(0) @binding(${buffers.length+1}) var<storage,read_write> scales:array<f32>;
    @compute @workgroup_size(64)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      if(id.x>=${n}u){return;}
      ${repeat(out,i=>`var v${i}=vec4i(0);`)}
      for(var k=0u;k<${groups}u;k++){
        let a=src[k*${n}u+id.x];
        ${repeat(out,i=>`{
          let m=weights[${i*groups}u+k];
          v${i}+=${dot('a')};
        }`)}
      }
      var peak=vec4f(0.00001);
      ${repeat(out,i=>`
        let p${i}=${i*n}u+id.x;
        let z${i}=V(vec4f(v${i})*params[${out+i}u]+params[${i}u])${skip?`+residual[p${i}]`:''};
        dst[p${i}]=z${i};
        peak=max(peak,abs(vec4f(z${i})));`)}
      let scale=max(max(peak.r,peak.g),max(peak.b,peak.a))/127.;
      scales[id.x]=scale;
      let inverse=1./scale;
      ${repeat(out,i=>`dynamic[p${i}]=pack4xI8(vec4i(round(vec4f(z${i})*inverse)));`)}
    }`,[...buffers,bytes,scales],Math.ceil(n/64))
  return operation(gpu,output,run)
}

export function projected(s,name) {
  const limit=Number(name.match(/[0-9]+/)[0])
  if(name.startsWith('pack')) {
    const a=s.indexOf('      for (var i=0u;',s.indexOf('function packDynamic('))
    const b=s.indexOf('    }`, [input.buffer',a)
    const output=s.slice(a,b)
    return s.slice(0,a)+'${groups>'+limit+'?`'+output+`\`:\`
        \${repeat(groups,i=>\`let a\${i}=vec4f(src[\${pixels*i}u+id.x]);peak=max(peak,abs(a\${i}));\`)}
        let scale=max(max(peak.r,peak.g),max(peak.b,peak.a))/127.;
        scales[id.x]=scale;
        let inverse=1./scale;
        \${repeat(groups,i=>\`dst[\${pixels*i}u+id.x]=pack4xI8(vec4i(round(a\${i}*inverse)));\`)}
      \`}`+s.slice(b)
  }
  s=change(s,'const packed = expand ? packDynamic(gpu, x) : x','const packed = expand ? x.project21??packDynamic(gpu, x) : x')
  s=change(s,'  if (gpu.xl?.project && !expand',`  if (!expand && out<=${limit}) return project21(gpu,buffers,groups,out,output,skip)
  if (gpu.xl?.project && !expand`)
  return project21.toString()+'\n'+s
}
