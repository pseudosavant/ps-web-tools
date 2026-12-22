// Generate the two on-demand WebGL assets. Never modifies vendor weights.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile,writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { loadWeightsFromBinary } from '../../vendor/background-effects/longpipe/model.js'
import { readCheckpoint } from './checkpoints.mjs'
import { packWeights } from './quant.js'

const target = resolve(process.env.PACKED_OUT)
const hd = await readCheckpoint('deep')
const {bottleneck,decoder} = hd.base
const stages = [bottleneck,...decoder.blocks.flatMap(b=>[b.conv1,b.conv2]), decoder.finalUpsample,
  hd.wrapper.expandFeat,hd.wrapper.upCombine]
const decoderBytes = Buffer.from(Uint16Array.from(stages.flatMap(s=>[...s.weights,...s.bias])).buffer)
assert.equal(decoderBytes.length,(184528+27)*2 /* includes channel padding */)
const xl = await readFile(process.env.XL_WEIGHTS)
const hash = bytes=>createHash('sha256').update(bytes).digest('hex')
assert.equal(hash(xl),'4f25cb0c267d8966329ea7882afd42a64856786d5de1a276b67eb20f42043fe4')
const packed = Buffer.from(packWeights(loadWeightsFromBinary(xl.buffer.slice(xl.byteOffset,xl.byteOffset+xl.length)), 'q8'))
for(const [name,data] of [['model_hd.f16.bin',decoderBytes],['model_xl.packed.bin',packed]]) {
  console.log(name,data.length,hash(data))
  await writeFile(resolve(target,name),data)
}
