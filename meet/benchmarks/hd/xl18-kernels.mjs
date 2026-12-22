// Independent XL layout trials. All start from the wide, plane-major graph.
import assert from 'node:assert/strict'
import {change} from './profile18.mjs'
import {slimModes18} from './xl18-slim.mjs'
import {matrixModes18,applyMatrix18} from './xl18-matrix.mjs'
import {ioModes18,memoryXL18} from './xl18-memory.mjs'

export const extrasXL18=['xlStem18','xlFold18','xlCat18','xlRGB18','xlFlat18','xlStrip18','xlSplit18','xlShort18']
export const controlsXL18=[...extrasXL18,...slimModes18,...matrixModes18,...ioModes18]

export function partsXL18(mode) {
  const keys=mode.split('+')
  const base=keys.filter(k=>!controlsXL18.includes(k))
  const flags=keys.filter(k=>controlsXL18.includes(k))
  assert.ok(base.length<=1 && new Set(keys).size===keys.length,'Duplicate XL modes')
  const family=base[0]??'xlWide18'
  assert.ok(!flags.length || family==='xlWide18','XL layout trials require xlWide18')
  assert.ok(!flags.includes('xlSplit18') || !flags.includes('xlShort18'),'Choose one projection strategy')
  assert.ok(!flags.includes('xlAlpha18') || !flags.includes('xlBundle18'),'Choose one XL output representation')
  if(flags.includes('xlColor18'))for(const key of ['xlStem18','xlRGB18'])if(!flags.includes(key))flags.push(key)
  return {family,flags}
}

// The first XL RGB convolution is a symmetric stride-two 3 by 3.
// On an even input its rightmost and bottommost taps are always in bounds.
// Specialize the single 4 by 4 matrix at each tap. Keep the original ReLU.
function startXL18(gpu,x,layer,cfg) {
  const w=x.w/2,h=x.h/2
  check(Number.isInteger(w) && Number.isInteger(h) && x.c===4 && cfg.outChannels===4 &&
    cfg.activation==='relu' && layer.weights.length===144 && layer.bias.length===4)
  const output=gpu.tensor(h,w,4)
  const run=kernel(gpu,`
    @group(0) @binding(0) var<storage,read> src:array<V>;
    @group(0) @binding(1) var<storage,read> weights:array<mat4x4h>;
    @group(0) @binding(2) var<storage,read> bias:array<V>;
    @group(0) @binding(3) var<storage,read_write> dst:array<V>;
    @compute @workgroup_size(16,8)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      if(id.x>=${w}u || id.y>=${h}u){return;}
      let at=(id.y*${x.w}u+id.x)*2u;
      var sum=bias[0];
      ${repeat(9,k=>{
        const dx=k%3-1,dy=Math.floor(k/3)-1
        const cond=[dx<0&&'id.x!=0u',dy<0&&'id.y!=0u'].filter(Boolean)
        const index=dy*x.w+dx
        return `${cond.length?'if('+cond.join(' && ')+') ':''}{
          sum+=weights[${k}u]*src[at ${index<0?'-':'+'} ${Math.abs(index)}u];
        }`
      })}
      dst[id.y*${w}u+id.x]=max(sum,V(0));
    }`,[x.buffer,gpu.upload(layer.weights).buffer,gpu.upload(layer.bias).buffer,output.buffer],
    Math.ceil(w/16),Math.ceil(h/8))
  return operation(gpu,output,run)
}

// Both reconstruction stages resample two channels and combine them with
// spatial detail. Bring all taps into shared memory, including a zero halo.
// The RGB path computes two neighbors per lane on a 32 by 8 tile.
function tileXL18(gpu,low,detail,layer,cat) {
  const {w,h}=low
  check(low.deferred && low.c===4 && detail.w===w && detail.h===h && detail.c===4 &&
    low.buffer.size===w*h && layer.weights.length===(cat?108:72) && layer.bias.length===(cat?2:1))
  const output=cat?{w,h,c:4,pair:true,buffer:storage(gpu,w*h)}:gpu.tensor(h,w,4)
  const bias=new Uint16Array(4)
  bias.set(layer.bias)
  const lanes=cat?1:2,dx=lanes*16,dy=cat?16:8,pitch=dx+2,n=pitch*(dy+2)
  const run=kernel(gpu,`
    @group(0) @binding(0) var<storage,read> src:array<vec2h>;
    @group(0) @binding(1) var<storage,read> detail:array<V>;
    @group(0) @binding(2) var<storage,read> weights:array<${cat?'mat3x2h':'V'}>;
    @group(0) @binding(3) var<storage,read> bias:array<V>;
    @group(0) @binding(4) var<storage,read_write> dst:array<${cat?'vec2h':'V'}>;
    var<workgroup> tile:array<vec2h,${n}>;
    var<workgroup> colors:array<V,${n}>;
    @compute @workgroup_size(16,${dy})
    fn main(@builtin(workgroup_id) team:vec3u,@builtin(local_invocation_id) lane:vec3u) {
      let anchor=team.xy*vec2u(${dx}u,${dy}u);
      for(var i=lane.y*16u+lane.x;i<${n}u;i+=${16*dy}u){
        let pos=anchor+vec2u(i%${pitch}u,i/${pitch}u)-vec2u(1u);
        if(pos.x<${w}u && pos.y<${h}u) {
          let p=pos/2u;
          let q=vec2u(clamp(vec2i(p)+2*vec2i(pos%2u)-vec2i(1),vec2i(0),vec2i(${w/2-1},${h/2-1})));
          let top=.75*vec2f(src[p.y*${w/2}u+p.x])+.25*vec2f(src[p.y*${w/2}u+q.x]);
          let bottom=.75*vec2f(src[q.y*${w/2}u+p.x])+.25*vec2f(src[q.y*${w/2}u+q.x]);
          tile[i]=vec2h(.75*top+.25*bottom);
          colors[i]=detail[pos.y*${w}u+pos.x];
        } else {
          tile[i]=vec2h(0);
          colors[i]=V(0);
        }
      }
      workgroupBarrier();
      let pos=anchor+vec2u(lane.x*${lanes}u,lane.y);
      if(pos.x>=${w}u || pos.y>=${h}u){return;}
      let at=lane.y*${pitch}u+lane.x*${lanes}u;
      ${repeat(lanes,l=>`{
        var v=bias[0].${cat?'xy':'x'};
        ${repeat(9,k=>`{
          let i=at+${Math.floor(k/3)*pitch+k%3+l}u;
          ${cat?`v+=weights[${2*k}u]*vec3h(tile[i],colors[i].x);
          v+=weights[${2*k+1}u]*colors[i].yzw;`:
          `v+=dot(weights[${k}u].xy,tile[i]);
          v+=dot(weights[${9+k}u].xyz,colors[i].xyz);`}
        }`)}
        dst[pos.y*${w}u+pos.x+${l}u]=${cat?'max(v,vec2h(0))':'V(1./(1.+exp(-v)),0,0,0)'};
      }`)}
    }`,[low.buffer,detail.buffer,gpu.upload(layer.weights).buffer,gpu.upload(bias).buffer,output.buffer],
    Math.ceil(w/dx),Math.ceil(h/dy))
  return operation(gpu,output,run)
}

// Late projection inputs have 576, 816 or 1392 channels and very few pixels.
// Either distribute the reduction across four rows or use one output
// group per invocation with a two-step unroll along the reduction axis.
// Every partial sum is a signed integer. Only row zero converts it.
function projectXL18(gpu,buffers,w,h,groups,out,skip,short,output) {
  const width=w*h<=32?32:64,rows=short?1:4,channels=short?1:2
  const tile=width*rows
  check(out%channels===0 && groups%2===0)
  const run=kernel(gpu,`
    @group(0) @binding(0) var<storage,read> src:array<u32>;
    @group(0) @binding(1) var<storage,read> weights:array<vec4u>;
    @group(0) @binding(2) var<storage,read> params:array<vec4f>;
    @group(0) @binding(3) var<storage,read_write> dst:array<V>;
    ${skip?'@group(0) @binding(4) var<storage,read> residual:array<V>;':''}
    ${short?'':`var<workgroup> sums:array<vec4i,${tile*channels}>;`}
    @compute @workgroup_size(${width},${rows})
    fn main(@builtin(workgroup_id) team:vec3u,@builtin(local_invocation_id) lane:vec3u) {
      let pixel=team.x*${width}u+lane.x;
      let j=team.y*${channels}u;
      ${repeat(channels,c=>`var v${c}=vec4i(0);`)}
      if(pixel<${w*h}u) {
        for(var k=lane.y;k<${groups}u;k+=${short?2:rows}u) {
          ${repeat(short?2:1,i=>`{
            let a=src[(k+${i}u)*${w*h}u+pixel];
            ${repeat(channels,c=>`{
              let m=weights[(j+${c}u)*${groups}u+k+${i}u];
              v${c}+=${dot('a')};
            }`)}
          }`)}
        }
      }
      ${short?`if(pixel>=${w*h}u){return;}`:`
      ${repeat(channels,c=>`sums[${c*tile}u+lane.y*${width}u+lane.x]=v${c};`)}
      workgroupBarrier();
      if(lane.y!=0u || pixel>=${w*h}u){return;}
      ${repeat(channels,c=>repeat(rows-1,row=>`v${c}+=sums[${c*tile+(row+1)*width}u+lane.x];`))}`}
      ${repeat(channels,c=>`{
        let channel=j+${c}u;
        let p=channel*${w*h}u+pixel;
        let value=V(vec4f(v${c})*params[${out}u+channel]+params[channel]);
        dst[p]=${skip?'value+residual[p]':'value'};
      }`)}
    }`,buffers,Math.ceil(w*h/width),out/channels)
  return operation(gpu,output,run)
}

// Flatten the launch over adjacent pixel pairs. The optional three-row
// variant parallelizes the horizontal strips of the first decoder filter.
// The two signed branches keep separate sums through the final reduction.
function spatialXL18(gpu,w,h,a,b,out,packed,params,output,split) {
  const high=b>0,groups=a+b,plane=(w+2)*(h+2)
  check(!(w%2) && (!split || high))
  const branch=(from,to,name)=>strips18(from,to,name,groups,out,plane,true)
  const sums=['a0','a1','b0','b1']
  return kernel(gpu,`
    @group(0) @binding(0) var<storage,read> src:array<vec2u>;
    @group(0) @binding(1) var<storage,read> weights:array<vec4u>;
    @group(0) @binding(2) var<storage,read> params:array<vec4f>;
    @group(0) @binding(3) var<storage,read_write> dst:array<${high?'u32':'V'}>;
    ${split?'var<workgroup> rowsXL:array<vec4i,768>;':''}
    @compute @workgroup_size(64,${split?3:1})
    fn main(@builtin(global_invocation_id) id:vec3u,@builtin(local_invocation_id) lane:vec3u) {
      let x=(id.x%${w/2}u)*2u;
      let y=id.x/${w/2}u;
      ${sums.map(name=>`var ${name}=vec4i(0);`).join('\n')}
      if(y<${h}u) {
        for(var k=lane.y*3u;k<9u;k+=${split?9:3}u) {
          let p=(y+k/3u)*${w+2}u+x;
          let base=(k*${out}u+id.z)*${groups}u;
          ${branch(0,a,'a')}
          ${high?branch(a,groups,'b'):''}
        }
      }
      ${split?`
      ${sums.map((name,i)=>`rowsXL[${i*192}u+lane.y*64u+lane.x]=${name};`).join('\n')}
      workgroupBarrier();
      if(lane.y!=0u || y>=${h}u){return;}
      ${sums.map((name,i)=>`${name}+=rowsXL[${i*192+64}u+lane.x]+rowsXL[${i*192+128}u+lane.x];`).join('\n')}`
      :`if(y>=${h}u){return;}`}
      let i=${high?`(y+1u)*${w+2}u+x+1u+id.z*${plane}u`:`id.z*${w*h}u+y*${w}u+x`};
      ${repeat(2,j=>`{
        let result=params[id.z]+vec4f(a${j})*params[${out}u+id.z]
          ${high?`+vec4f(b${j})*params[${2*out}u+id.z]`:''};
        let channel=V(clamp(result,vec4f(0.),vec4f(6.)));
        dst[i+${j}u]=${high?'pack4xI8(vec4i(round(vec4f(channel)*42.5))-vec4i(128))':'channel'};
      }`)}
    }`,[packed,...params,output.buffer],Math.ceil(w*h/128),1,out)
}

export function applyXL18(source,flags) {
  source=applyMatrix18(source,flags)
  const has=flag=>flags.includes(flag)
  const swap=(from,to)=>{source=change(source,from,to)}
  const add=fn=>{source=fn.toString()+'\n'+source}
  if(has('xlStem18')) {
    add(startXL18)
    swap('ops.Conv2d = (x, layer, cfg) => {',`ops.Conv2d = (x, layer, cfg) => {
    if(cfg.kernel===3 && cfg.stride===2 && cfg.padding===1)return startXL18(gpu,x,layer,cfg)`)
  }
  if(has('xlCat18') || has('xlRGB18')) {
    add(tileXL18)
    if(has('xlCat18'))swap('=> catXL18(gpu,x,detail,layer)','=> tileXL18(gpu,x,detail,layer,true)')
    if(has('xlRGB18'))swap('=> head(gpu, x, layer, rgb)','=> tileXL18(gpu,x,rgb,layer,false)')
  }
  if(has('xlSplit18') || has('xlShort18')) {
    add(projectXL18)
    const site='if (expand || skip) buffers.push(expand ? packed.scales : skip.buffer)'
    swap(site,site+`
  if(!expand && groups>=128 && w*h<=256)return projectXL18(gpu,buffers,w,h,groups,out,skip,${has('xlShort18')},output)`)
  }
  if(has('xlFlat18') || has('xlStrip18')) {
    const site='const branch=(from,to,name)=>strips18(from,to,name,groups,out,plane,true)'
    swap(site,`const stripsXL=${has('xlStrip18')} && high && out===32
  if(${has('xlFlat18')} || stripsXL) {
    const run=spatialXL18(gpu,w,h,a,b,out,packed,params,output,!!stripsXL)
    return operation(gpu,output,run,pack)
  }
  `+site)
    add(spatialXL18)
  }
  return memoryXL18(source,flags)
}
