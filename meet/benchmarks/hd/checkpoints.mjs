// Offline only. Each checkpoint contains FP16 bit differences from the
// decoder in the shipped Small model. Never include source frames or masks.
import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { gzipSync, gunzipSync } from 'node:zlib'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadWeightsFromBinary } from '../../vendor/background-effects/longpipe/model.js'

const here = fileURLToPath(new URL('.', import.meta.url))
const output = resolve(here,'students')
const models = ['deep','deepLabels','deepNative','nativeLabels']
async function parameters() {
  const orig = await readFile(resolve(here,'../../vendor/background-effects/longpipe/model_small.f16.bin'))
  const {base,wrapper} = loadWeightsFromBinary(orig.buffer.slice(orig.byteOffset,orig.byteOffset+orig.length))
  const {bottleneck,decoder:{blocks,finalUpsample}} = base
  const {expandFeat,upCombine} = wrapper
  return {base:{bottleneck,decoder:{blocks,finalUpsample}},wrapper:{expandFeat,upCombine}}
}
function layers(x) {
  const {bottleneck,decoder:{blocks,finalUpsample}} = x.base
  return [bottleneck, ...blocks.flatMap(b=>[b.conv1,b.conv2]), finalUpsample,
    x.wrapper.expandFeat,x.wrapper.upCombine]
}
function size(model) {
  return layers(model).reduce((n,p)=>n+2*(p.weights.length+p.bias.length),0)
}
function transform(source, data, fitted) {
  assert.equal(data.length,size(source))
  const prior = layers(source)
  const weights = fitted && layers(fitted)
  let i = 0
  for (const [index,layer] of prior.entries()) {
    for (const kind of ['weights','bias']) {
      const previous = layer[kind]
      if (fitted) assert.equal(previous.length,weights[index][kind].length)
      const values = []
      for (let j=0;j<previous.length;j++,i+=2) {
        if (fitted) data.writeUInt16LE(weights[index][kind][j]^previous[j],i)
        else values.push(data.readUInt16LE(i)^previous[j])
      }
      if (!fitted) layer[kind] = values
    }
  }
  return source
}
export async function readCheckpoint(name) {
  assert.ok(models.includes(name))
  const source = await parameters()
  const bytes = await readFile(resolve(output,name+'.xor.gz'))
  return transform(source,gunzipSync(bytes,{maxOutputLength:size(source)}))
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  for (const name of models) {
    const dir = name==='deep' || name==='deepLabels' ? process.env.DEEP : process.env.DEEP_NATIVE
    const checkpoint = JSON.parse(await readFile(resolve(dir,name+'.json'),'utf8'))
    const source = await parameters()
    const bytes = Buffer.alloc(size(source))
    transform(source,bytes,checkpoint)
    const packed = gzipSync(bytes,{level:6})
    await writeFile(resolve(output,name+'.xor.gz'),packed)
    assert.deepEqual(await readCheckpoint(name),checkpoint)
    console.log(name,bytes.length,packed.length)
  }
}
