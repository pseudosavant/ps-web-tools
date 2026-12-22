import {readFile} from 'node:fs/promises'
import assert from 'node:assert/strict'
import test from 'node:test'
import {TierModel,TIER_CONFIG,loadWeightsFromBinary} from '../../vendor/background-effects/longpipe/model.js'
import {kernel18,kernelModes18,baseline18,dispatchProfile18} from './kernel18.mjs'

const reference=await baseline18()

// Replay graph construction with the actual Small weights. Capture generated
// WGSL and dispatch dimensions in memory. No browser, adapter or camera.
async function trace(mode,width,height) {
  let graphSource=kernel18(reference,mode)
  // Quantize real weights on the control and the two reordered layouts.
  // For dispatch-only tests keep shapes but skip identical CPU conversions.
  if(mode!=='int' && !mode.includes('order18'))graphSource=graphSource
    .replace('const weights = floats(layer.weights)',
      'return [upload(gpu,new Int8Array(layer.weights.length)),upload(gpu,new Float32Array(channels*3))]')
    .replace('const raw = floats(layer.weights), packed = new Int8Array(length)',
      'return {packed:new Int8Array(length),params:new Float32Array(channels*2)}')
  const lines=`
    const GPUBufferUsage={STORAGE:1}
    const globalThis={Float16Array,navigator:{gpu:{wgslLanguageFeatures:new Set(['packed_4x8_integer_dot_product'])}}}
    ${graphSource}
  `
  const graph=await import('data:text/javascript;base64,'+Buffer.from(lines).toString('base64'))
  const calls=[]
  calls.allocations=[]
  const pass={
    setPipeline(p){this.shader=p.shader},
    setBindGroup(){},
    dispatchWorkgroups(x,y,z){
      assert.ok([x,y,z].every(v=>Number.isInteger(v) && v>0 && v<=65535))
      calls.push(this.shader)
    }
  }
  const device={
    features:new Set(['shader-f16']),
    createBuffer:({size,mappedAtCreation})=>{
      if(!mappedAtCreation)calls.allocations.push(size)
      return {size,getMappedRange:()=>new ArrayBuffer(size),unmap(){}}
    },
    createShaderModule:({code})=>({code}),
    createComputePipeline:({compute})=>({shader:compute.module.code,getBindGroupLayout(){}}),
    createBindGroup:({entries})=>{
      for(const item of entries)assert.ok(item.resource.buffer.size>0)
      assert.equal(new Set(entries.map(item=>item.resource.buffer)).size,entries.length)
      return {}
    }
  }
  const tensor=(h,w,c)=>({h,w,c,buffer:{size:h*w*c*2}})
  const stub=(v,c)=>({output:tensor(v.h/2,v.w/2,c),run(){calls.push('vendor')}})
  const gpu={device,canvas:{width,height},dtype:'f16',tensor,upload:v=>({buffer:{size:v.byteLength}}),
    ops:{DownAdapter:x=>stub(x,4),Conv2d:x=>stub(x,32)},computePass:()=>pass,batch:f=>f()}
  assert.equal(graph.installIntegerKernels(gpu),true)
  const bin=await readFile(new URL('../../vendor/background-effects/longpipe/model_small.f16.bin',import.meta.url))
  const weights=loadWeightsFromBinary(bin.buffer.slice(bin.byteOffset,bin.byteOffset+bin.byteLength))
  const cfg=TIER_CONFIG.small
  const model=new TierModel(gpu,tensor(height,width,4),weights.base,weights.wrapper,cfg.wrapper,cfg.base)
  assert.deepEqual([model.output.w,model.output.h],[width,height])
  model.run()
  for(const code of calls) {
    assert.doesNotMatch(code,/\$\{|undefined|NaN/)
    assert.equal(code.split('{').length,code.split('}').length)
  }
  return calls
}

test('profile queries split packing from convolution only during the diagnostic',async()=>{
  const stamps=new BigUint64Array(1024)
  const resource={destroy(){},async mapAsync(){},unmap(){},getMappedRange:()=>stamps.buffer}
  const device={
    features:new Set(['timestamp-query']),createQuerySet:()=>resource,createBuffer:()=>resource,
    createCommandEncoder:()=>({resolveQuerySet(){},copyBufferToBuffer(){},finish(){}}),
    queue:{submit(){}}
  }
  let normal=0
  const gpu={
    device,batchState:{},computePass(){normal++},
    batchEncoder:()=>({beginComputePass({timestampWrites:t}) {
      const index=t.endOfPassWriteIndex
      stamps[index]=index%4===1?500000n:1000000n
    }}),
    ops:{Conv2d:x=>({output:x,run(){gpu.computePass('prepare18'); gpu.computePass()}})}
  }
  const profiler=dispatchProfile18(gpu,{GPUBufferUsage:{QUERY_RESOLVE:1,COPY_SRC:2,COPY_DST:4,MAP_READ:8},GPUMapMode:{READ:1}})
  const model=gpu.ops.Conv2d({w:2,h:4,c:6},{kernel:1,activation:'relu6'})
  model.run()
  await profiler.measure(model,false)
  await profiler.measure(model,true)
  model.run()
  assert.equal(normal,4)
  const result=profiler.result()
  assert.equal(result.frames,8)
  assert.equal(result.passes,2)
  assert.equal(result.total.median,1.5)
  assert.equal(result.stages.packDynamic.mean,.5)
  assert.equal(result.stages.expand.mean,1)
})

test('integer trial mode parsing rejects ambiguous or missing transformations',()=>{
  assert.equal(kernel18(reference,'int'),reference)
  for(const invalid of ['','int+plan18','slide18+slide18','plan18+pair18','slide18+pair18','unused',
    'box18','duo18','planes18+pair18','cols18+join18+line18','pair18+quart18+box18','cols18+duo18+line18']) {
    assert.throws(()=>kernel18(reference,invalid))
  }
  assert.throws(()=>kernel18(reference.replace('feature[i]=word;',''),'bank18'))
  assert.equal(kernel18(reference,'join18+cols18'),kernel18(reference,['cols18','join18']))
})

test('decoder pair reads cover both halos and all 3×3 taps',()=>{
  for(const [width,height] of [[24,14],[14,24],[40,24],[80,48]]) {
    const plane=(width+2)*(height+2)
    for(const group of [0,7,21,41])for(let y=0;y<height;y++)for(let x=0;x<width;x+=2) {
      for(let row=0;row<3;row++) {
        const i=group*plane+(width+2)*(y+row)+x
        assert.equal(i%2,0)
        const pair=[i,i+1,i+2,i+3]
        assert.ok(pair[3]<(group+1)*plane)
        for(let lane=0;lane<2;lane++)for(let tap=0;tap<3;tap++) {
          const p=pair[tap+lane]-plane*group
          assert.equal(Math.floor(p/(width+2)),y+row)
          assert.equal(p%(width+2),x+lane+tap)
        }
      }
    }
  }
})

test('decoder weight order keeps all rows and signed coefficient words intact',async()=>{
  const source=kernel18(reference,'pair18+order18')
  const {reorder18}=await import('data:text/javascript;base64,'+Buffer.from(source+'\nexport {reorder18}').toString('base64'))
  for(const [groups,out] of [[42,16],[16,16],[22,8],[8,8]])for(const box of [false,true]) {
    const words=Uint32Array.from({length:groups*out*9*4},(_,i)=>Math.imul(0x9e3779b1,i+1))
    const original=words.slice()
    reorder18(new Int8Array(words.buffer),groups,out,box)
    for(let z=0;z<out;z++)for(let ky=0;ky<3;ky++)for(let g=0;g<groups;g++) {
      const base=(z*9+(box?0:ky*3))*groups
      for(let kx=0;kx<3;kx++)for(let c=0;c<4;c++) {
        const tap=ky*3+kx
        const at=base+g*(box?9:3)+(box?tap:kx)
        assert.equal(words[at*4+c],original[((tap*out+z)*groups+g)*4+c])
      }
    }
  }
})

test('depthwise interleaving preserves all four signed byte rows',()=>{
  for(let i=0;i<256;i++) {
    const word=Array.from({length:4},(_,j)=>Math.imul(0x2718723b,i*4+j))
    const even=j=>(word[j]&0x00ff00ff)|((word[j+1]&0x00ff00ff)<<8)
    const odd=j=>((word[j]&0xff00ff00)>>>8)|(word[j+1]&0xff00ff00)
    const rows=[(even(0)&65535)|(even(2)<<16),(odd(0)&65535)|(odd(2)<<16),
      (even(0)>>>16)|(even(2)&0xffff0000),(odd(0)>>>16)|(odd(2)&0xffff0000)]
    for(let k=0;k<4;k++)for(let j=0;j<4;j++) {
      assert.equal(((rows[k]^0x80808080)>>>8*j)&255,((word[j]>>>8*k)&255)^128)
    }
  }
})

test('four-output patches use complete pairs and address the original neighborhoods',()=>{
  for(const [w,h] of [[14,24],[20,12],[24,14],[28,16],[40,24],[48,80],[80,48]]) {
    const stride=w+2
    for(const [wide,rows] of [[w%4===0?4:2,1],[2,2]]) {
      const pairs=wide/2+1
      // Corners of each tile grid include both padded edges and adjacent rows.
      for(const x of [0,w-wide])for(const y of [0,h-rows]) {
        for(let k=0;k<9;k++)for(let lane=0;lane<wide*rows;lane++) {
          const dx=lane%wide+k%3,dy=Math.floor(lane/wide)+Math.floor(k/3)
          const i=(y*stride+x)/2+Math.floor(dx/2)+dy*stride/2
          assert.ok(Number.isInteger(i) && i>=0 && 2*i+1<stride*(h+2))
          assert.ok(Math.floor(dx/2)<pairs)
          assert.equal(2*i+dx%2,(y+dy)*stride+x+dx)
        }
      }
    }
  }
})

test('feature slice addresses agree with the original tiled convolution',()=>{
  const words=new Uint32Array(2592)
  for(let i=0;i<words.length;i++)words[(i%8)*324+Math.floor(i/8)]=i
  for(let y=0;y<16;y++)for(let x=0;x<16;x++)for(let k=0;k<9;k++)for(let g=0;g<8;g++) {
    const p=(y+Math.floor(k/3))*18+x+k%3
    assert.equal(words[p+g*324],p*8+g)
  }
})

test('the two-pixel halo handles the asymmetric stride-two edges',()=>{
  for(const width of [7,8,9,12,14,16,20,24,28,32,48,56,80,96,112,160]) {
    for(const side of [3,5])for(const stride of [1,2]){
      const out=Math.ceil(width/stride)
      const offset=Math.floor(((out-1)*stride+side-width)/2)
      const padded=new Uint8Array(width+4)
      for(let i=0;i<width;i++)padded[i+2]=i+1
      for(let x=0;x<out;x++)for(let tap=0;tap<side;tap++) {
        const old=x*stride-offset+tap
        assert.equal(padded[x*stride+(2-offset)+tap],old>=0 && old<width?old+1:0)
      }
    }
  }
})

test('the graph retains the expected private scratch allocation when planes are transposed',
  {skip:!globalThis.Float16Array},async()=>{
    for(const [w,h,initial,reused,padded] of [
      [384,224,2438688,817152,1440384],[256,448,3251584,1089536,1872128],
      [512,288,4180608,1400832,2360448],[384,640,6967680,2334720,3801600]
    ]){
      for(const [suffix,count,bytes] of [['',43,initial],['+reuse18',4,reused],['+pad18+reuse18',8,padded]]) {
        const calls=await trace('plan18+cols18+planes18'+suffix,w,h)
        const alloc=calls.allocations
        // Decoder packing and the half-size pair head are allocated last.
        assert.equal(alloc.length,count+3)
        assert.equal(alloc.slice(0,count).reduce((a,b)=>a+b,0),bytes)
        assert.equal(calls.filter(s=>s.includes('let g = pos /') && s.includes('dst[pos]')).length,2)
        assert.equal(calls.filter(s=>s.includes('vec4f(src[i*') && s.includes('scales[id.x] = scale')).length,11)
      }
    }
  })

test('beta 17 and transformed graphs build at supported resolutions and orientations',
  {skip:!globalThis.Float16Array},async()=>{
    const control=await trace('int',448,256)
    assert.equal(control.length,55)
    const combinations=[...kernelModes18.map((m,i)=>i<8?m:'pair18+cols18+'+m),
      'plan18+slide18','pair18+cols18+join18+bank18','pad18+cols18+reuse18',
      'plan18+cols18+planes18+reuse18','plan18+cols18+planes18+stemFold18',
      'pair18+cols18+join18+bank18+pad18+reuse18',
      'pair18+cols18+box18+order18+line18+planes18',
      'pair18+cols18+quart18+order18+duo18+planes18+pad18+reuse18+bank18+tilePair18+rgbTile18+swizzle18+stemFold18']
    for(const [i,mode] of combinations.entries()) {
      const [size,short]=[[384,224],[448,256],[512,288],[640,384]][(i>>1)%4]
      const calls=await trace(mode,i%2?short:size,i%2?size:short)
      const n=part=>calls.filter(s=>s.includes(part)).length
      const joined=mode.includes('join18')
      assert.equal(calls.length,(joined?44:55)-(mode.includes('stemFold18')?1:0))
      assert.equal(n('var<workgroup> stemTile'),mode.includes('stemFold18')?1:0)
      assert.equal(n('var<workgroup> peaks'),joined?11:0)
      assert.equal(n('src:array<vec2u>'),(mode.includes('pair18')?4:0)+(mode.includes('duo18')?22:0))
      assert.equal(n(mode.includes('box18')?'k+=9u':'k+=3u'),mode.includes('pair18')||mode.includes('slide18')?4:0)
      assert.equal(n('feature[p+j*324u]'),mode.includes('bank18')?1:0)
      assert.equal(n('rows18='),mode.includes('swizzle18')?10:0)
      assert.equal(n('var<workgroup> colors18'),mode.includes('rgbTile18')?1:0)
      assert.equal(n('src:array<mat2x4h>'),mode.includes('tilePair18')?1:0)
      assert.equal(n('src:array<vec4u>'),mode.includes('line18')?22:0)
      if(!mode.includes('duo18') && !mode.includes('line18'))assert.equal(n('let at18='),mode.includes('pad18')?10:0)
      if(joined)for(const code of calls.filter(s=>s.includes('var<workgroup> peaks'))) {
        assert.doesNotMatch(code,/return;/)
        assert.equal(code.split('workgroupBarrier();').length,2)
      }
    }
  })
