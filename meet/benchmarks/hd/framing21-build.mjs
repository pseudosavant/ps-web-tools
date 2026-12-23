// Local build only. YuNet belongs to Shiqi Yu and uses the MIT license.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join, relative, isAbsolute, resolve } from 'node:path'
import { kernels, variants } from './framing21-kernels.mjs'
import { layers, weightBytes } from './framing21-network.js'

const {HD,LAB} = process.env
const old=join(HD,'round20framing')
const outside=relative(fileURLToPath(new URL('../../../',import.meta.url)),resolve(LAB))
assert.ok(isAbsolute(outside)||outside.startsWith('../')||outside.startsWith('..\\'))
const input=await readFile(join(old,'detect.onnx'))
const digest=bytes=>createHash('sha256').update(bytes).digest('hex')
assert.equal(digest(input),'ebafce4e3c118d6554634be5c27ab333b4c047a9a8c3faf1d7cf93101c22f0f0')
const require=createRequire(import.meta.url)
const {onnx}=require(join(old,'node_modules/onnxruntime-web/lib/onnxjs/ort-schema/protobuf/onnx.js'))
const wabt=await require(join(LAB,'node_modules/wabt'))()
const graph=onnx.ModelProto.decode(input).graph
const tensors=new Map(graph.initializer.map(t=>[t.name,t]))
const packed=[]
const put=(values,Type=Float32Array)=>packed.push(Buffer.from(new Type(values).buffer))
function conv(key,filters,channels,kernel) {
  const node=graph.node[key]
  assert.equal(node.opType,'Conv')
  const read=(index,shape)=>{
    const value=tensors.get(node.input[index])
    assert.deepEqual(value.dims.map(Number),shape)
    const floats=new Float32Array(Uint8Array.from(value.rawData).buffer)
    assert.equal(floats.length,shape.reduce((a,b)=>a*b,1))
    assert.ok(floats.every(Number.isFinite))
    return floats
  }
  return { weights:read(1,[filters,channels,kernel,kernel]),bias:read(2,[filters]) }
}
function stem() {
  const {weights,bias}=conv(0,16,3,3)
  const block=[...bias]
  for(let k=0;k<9;k++) for(let i=0;i<3;i++) for(let o=0;o<16;o++) block.push(weights[27*o+9*i+k])
  put(block)
}
// Keep score, box and the two horizontal eye coordinates. Other landmarks
// cannot influence those channels because the final 3 × 3 reads one at a time.
function head(key,depth) {
  const values=[], bias=[]
  for(const [index,channels,keep] of [[key,1,[0]],[key+12,1,[0]],[key+6,4,[0,1,2,3]],[key+18,10,[0,2]]]) {
    const {weights,bias:b}=conv(index+Number(depth),channels,depth?1:64,depth?3:1)
    const count=depth?9:64
    for (const ch of keep) {
      values.push(...weights.subarray(ch*count,(ch+1)*count))
      bias.push(b[ch])
    }
  }
  return {weights:values,bias}
}
// A single signed dot product accumulates a pair of inputs. At most
// 64 × 32,768 × 1,023 fits inside one signed 32-bit accumulator.
function integer(point,cin,g,bits) {
  const limit=bits===16?1023:127
  const scales=[]
  for(let j=0;j<16;j++) {
    const start=cin*(g+j)
    let max=0
    for(let i=0;i<cin;i++) max=Math.max(max,Math.abs(point.weights[start+i]))
    scales.push(max?max/limit:1)
  }
  put(scales.map(s=>s/2048))
  const interleaved=[]
  for(let i=0;i<cin;i+=2) for(let j=0;j<16;j++) for(let k=0;k<2;k++) {
    interleaved.push(Math.round(point.weights[cin*(g+j)+i+k]/scales[j]))
  }
  put(interleaved,bits===16?Int16Array:Int8Array)
}
function layer(bits,key,cin,cout) {
  const point=cout===8?head(key,false):conv(key,cout,cin,1)
  const depth=cout===8?head(key,true):conv(key+1,cout,1,3)
  const lanes=Math.min(cout,16)
  for(let g=0;g<cout;g+=lanes) {
    put(point.bias.slice(g,g+lanes))
    if (bits!==32 && cout!==8) integer(point,cin,g,bits)
    else {
      const values=[]
      for(let i=0;i<cin;i++) for(let j=0;j<lanes;j++) values.push(point.weights[cin*(g+j)+i])
      put(values)
    }
  }
  for(let g=0;g<cout;g+=4) {
    const values=[...depth.bias.slice(g,g+4)]
    for(let k=0;k<9;k++) for(let j=0;j<4;j++) values.push(depth.weights[9*(g+j)+k])
    put(values)
  }
}
for(const bits of [32,16,8]) {
  packed.length=0
  stem()
  for(const block of layers) layer(bits,...block)
  const weights=Buffer.concat(packed)
  assert.equal(weights.byteLength,weightBytes(bits))
  await writeFile(join(LAB,'framing'+(bits===32?'':bits)+'.bin'),weights)
  console.log('MODEL',bits,weights.length,digest(weights))
}
for(const [id,options] of Object.entries(variants)) {
  const module=wabt.parseWat('framing.wat',kernels(options),{simd:true,bulk_memory:true,relaxed_simd:true})
  module.validate()
  const {buffer}=module.toBinary({})
  module.destroy()
  if (!options.fused) assert.ok(WebAssembly.validate(buffer))
  await writeFile(join(LAB,'framing'+id+'.wasm'),buffer)
  console.log('SIMD',id,buffer.length,digest(buffer))
}
