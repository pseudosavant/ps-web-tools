// Replace selected residual blocks with lightweight learned updates.
// Coefficients stay in the local benchmark and use FP16 matrix storage.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'

export const ridgeModes18=['xlRidge','xlHalo'].flatMap(s=>[1,3,6,10,17].map(n=>s+n))

export function ridgeXL18(gpu,input,fit) {
  const {w,h,c}=input,groups=c/4
  const bits=Uint8Array.from(atob(fit.payload),ch=>ch.charCodeAt(0))
  check(fit.c===c && bits.length===2*(c*c+3*c) && Number.isInteger(groups))
  const data=new Uint16Array(bits.buffer)
  const params=gpu.upload(data.subarray(c*c))
  const matrix=gpu.upload(data.subarray(0,c*c))
  const output=gpu.tensor(h,w,c)
  const run=kernel(gpu,`
    @group(0) @binding(0) var<storage,read> src:array<V>;
    @group(0) @binding(1) var<storage,read> matrixXL:array<mat4x4h>;
    @group(0) @binding(2) var<storage,read> params:array<V>;
    @group(0) @binding(3) var<storage,read_write> dst:array<V>;
    @compute @workgroup_size(64)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      if(id.x>=${w*h}u){return;}
      let j=id.y;
      let p=j*${w*h}u+id.x;
      let point=vec4f(src[p]);
      var value=vec4f(params[j]);
      for(var k=0u;k<${groups}u;k++) {
        value+=vec4f(matrixXL[j*${groups}u+k]*src[k*${w*h}u+id.x]);
      }
      ${fit.halo?`
      let left=vec4f(src[select(p,p-1u,id.x%${w}u!=0u)]);
      let right=vec4f(src[select(p,p+1u,id.x%${w}u<${w-1}u)]);
      let top=vec4f(src[select(p,p-${w}u,id.x>=${w}u)]);
      let bottom=vec4f(src[select(p,p+${w}u,id.x<${w*(h-1)}u)]);
      let surround=(left+right+top+bottom)*.25-point;
      value+=vec4f(params[j+${groups}u])*surround;`:''}
      let bound=vec4f(params[j+${groups*2}u]);
      dst[p]=V(point+clamp(value,-bound,bound));
    }`,[input.buffer,matrix.buffer,params.buffer,output.buffer],Math.ceil(w*h/64),groups)
  return operation(gpu,output,run)
}

export async function addRidge18(plan,method,fit) {
  const data=fit.ridge??JSON.parse(await readFile(process.env.XL18_RIDGE,'utf8'))
  assert.ok(data.width===fit.width && data.height===fit.height && Array.isArray(data.blocks))
  for(const [index,entry] of plan.entries()) {
    if(!entry.skip)continue
    const item=data.blocks.find(b=>b.index===index)
    assert.ok(item && [32,48,96,136,232].includes(item.c))
    const {c,payload}=item
    assert.ok(typeof payload==='string' && /^[A-Za-z0-9+/]+={0,2}$/.test(payload))
    assert.equal(Buffer.from(payload,'base64').length,2*(c*c+3*c))
    entry.fit={c,payload,halo:method.startsWith('xlHalo')}
  }
}
