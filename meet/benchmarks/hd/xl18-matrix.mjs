// Alternative exact packed pointwise kernels. Column-major activation and
// group-major row weights are supplied by xlWide18. Only the reduction
// and launch geometry change. All partial sums stay in signed 32 bits.
import assert from 'node:assert/strict'
import {change} from './profile18.mjs'

export const matrixModes18=['xlRoll18','xlRollAll18','xlTile18','xlTileAll18']

function matrixXL18(gpu,buffers,output,narrow,expand,skip,groups,prepare,tile) {
  const count=output.w*output.h,out=output.c/4
  check(groups%2===0 && out%2===0)
  const bindings=`
    @group(0) @binding(0) var<storage,read> src:array<u32>;
    @group(0) @binding(1) var<storage,read> weights:array<vec4u>;
    @group(0) @binding(2) var<storage,read> params:array<vec4f>;
    @group(0) @binding(3) var<storage,read_write> dst:array<${narrow?'u32':'V'}>;
    ${expand?'@group(0) @binding(4) var<storage,read> scales:array<f32>;':''}
    ${skip?'@group(0) @binding(4) var<storage,read> residual:array<V>;':''}`
  const result=(i,sum)=>`{
      let c=j+${i}u;
      let p=c*${count}u+pixel;
      let value=V(vec4f(${sum})*params[${out}u+c] ${expand?'*scales[pixel]':''}+params[c]);
      dst[p]=${narrow?'pack4xU8(vec4u(round(vec4f(clamp(value,V(0),V(6)))*42.5)))':
    expand?'clamp(value,V(0),V(6))':skip?'value+residual[p]':'value'};
    }`
  const step=groups%4?2:4
  if(!tile) {
    const run=kernel(gpu,bindings+`
    @compute @workgroup_size(64)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      let pixel=id.x;
      if(pixel>=${count}u){return;}
      let j=id.y*2u;
      ${repeat(4,i=>`var partial${i}=vec4i(0);`)}
      for(var base=0u;base<${groups}u;base+=${step}u) {
        ${repeat(step,i=>`let word${i}=src[(base+${i}u)*${count}u+pixel];`)}
        ${repeat(step,i=>repeat(2,c=>`{
          let m=weights[(j+${c}u)*${groups}u+base+${i}u];
          partial${c*2+i%2}+=${dot('word'+i)};
        }`))}
      }
      ${repeat(2,c=>result(c,`partial${c*2}+partial${c*2+1}`))}
    }`,buffers,Math.ceil(count/64),out/2)
    return operation(gpu,output,run,prepare)
  }
  const run=kernel(gpu,bindings+`
    var<workgroup> aTile:array<u32,256>;
    var<workgroup> bTile:array<vec4u,32>;
    @compute @workgroup_size(32,4)
    fn main(@builtin(global_invocation_id) id:vec3u,@builtin(local_invocation_id) lane:vec3u) {
      let pixel=id.x;
      let j=id.y;
      var odd=vec4i(0);
      var even=vec4i(0);
      for(var base=0u;base<${groups}u;base+=8u) {
        ${repeat(2,i=>`{
          let k=lane.y+${i*4}u;
          var v=0u;
          if(pixel<${count}u && base+k<${groups}u) {v=src[(base+k)*${count}u+pixel];}
          aTile[k*32u+lane.x]=v;
        }`)}
        if(lane.x<8u) {
          var m=vec4u(0);
          if(j<${out}u && base+lane.x<${groups}u){m=weights[j*${groups}u+base+lane.x];}
          bTile[lane.y*8u+lane.x]=m;
        }
        workgroupBarrier();
        ${repeat(8,i=>`{
          let a=aTile[${i*32}u+lane.x];
          let m=bTile[lane.y*8u+${i}u];
          ${i%2?'odd':'even'}+=${dot('a')};
        }`)}
        workgroupBarrier();
      }
      if(pixel>=${count}u || j>=${out}u){return;}
      ${result(0,'odd+even')}
    }`,buffers,Math.ceil(count/32),Math.ceil(out/4))
  return operation(gpu,output,run,prepare)
}

export function applyMatrix18(source,flags) {
  const modes=flags.filter(k=>matrixModes18.includes(k))
  if(!modes.length)return source
  assert.equal(modes.length,1)
  assert.ok(!flags.includes('xlSplit18') && !flags.includes('xlShort18'))
  const all=modes[0].includes('All'),tile=modes[0].startsWith('xlTile')
  const site='if (expand || skip) buffers.push(expand ? packed.scales : skip.buffer)'
  const test=all?'groups>=24':'!expand && groups>=128 && w*h<=256'
  source=change(source,site,site+`
  if(${test})return matrixXL18(gpu,buffers,output,narrow,expand,skip,groups,packed.run,${tile})`)
  return matrixXL18.toString()+'\n'+source
}
