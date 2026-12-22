// Pack fitted decoder overlays with the existing RTM1 format. Only the
// decoder is present. The worker supplies the unchanged Small encoder.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { performance } from 'node:perf_hooks'
import { unpackWeights } from '../../longpipe-packed.js'
import { packWeights } from './quant.js'

function arrays(value) {
  if (value.weights) {
    const bits = data => {
      assert.ok(Array.isArray(data) && data.every(n => Number.isInteger(n) && n >= 0 && n <= 65535 &&
        (n & 0x7c00) !== 0x7c00))
      return Uint16Array.from(data)
    }
    return {weights:bits(value.weights), bias:bits(value.bias)}
  }
  if (Array.isArray(value)) return value.map(arrays)
  return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,arrays(v)]))
}

function stages(model) {
  const {bottleneck,decoder:{blocks,finalUpsample}} = model.base
  const {expandFeat,upCombine} = model.wrapper
  return [bottleneck,...blocks.flatMap(b=>[b.conv1,b.conv2]),finalUpsample,expandFeat,upCombine]
}

export function packCompact(data, bits) {
  assert.ok([4,6,8,16].includes(bits))
  const {base,wrapper} = arrays(data)
  assert.deepEqual(Object.keys(base).sort(),['bottleneck','decoder'])
  const weights = {base:{encoder:{},...base},wrapper}
  const packed = packWeights(weights,bits===16 ? 'fp16' : 'compact'+bits)
  const restored = unpackWeights(packed)
  let differences = 0
  let peakError = 0
  const target = stages(restored)
  for (const [i,entry] of stages(weights).entries()) {
    assert.deepEqual(target[i].bias,entry.bias)
    const expected = new Float16Array(entry.weights.buffer)
    const actual = new Float16Array(target[i].weights.buffer)
    assert.equal(expected.length, actual.length)
    for(let k=0;k<actual.length;k++) {
      if (expected[k] !== actual[k]) differences++
      peakError = Math.max(peakError,Math.abs(expected[k]-actual[k]))
    }
    if (i >= 6) assert.deepEqual(expected,actual)
  }
  return {packed,restored,differences,peakError}
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , folder, ...names] = process.argv
  assert.ok(folder && names.length,'Specify a private output folder and checkpoint names')
  for (const name of names) {
    assert.match(name,/^[a-zA-Z0-9]+$/)
    const checkpoint = JSON.parse(await readFile(resolve(folder,name+'.json'),'utf8'))
    const match = /(?:QAT|PTQ)([46]?)$/.exec(name)
    const bits = match ? Number(match[1] || 8) : 16
    const {packed,restored,differences,peakError} = packCompact(checkpoint,bits)
    await writeFile(resolve(folder,name+'.bin'),Buffer.from(packed))
    delete restored.base.encoder
    const json=JSON.stringify(restored,(_,v)=>ArrayBuffer.isView(v)?[...v]:v)
    await writeFile(resolve(folder,name+'Decoded.json'),json)
    const times = []
    for(let j=0;j<31;j++) {
      const t0 = performance.now()
      unpackWeights(packed)
      if (j) times.push(performance.now()-t0)
    }
    times.sort((a,b)=>a-b)
    const digest = createHash('sha256').update(Buffer.from(packed)).digest('hex')
    console.log(JSON.stringify({name,bits,bytes:packed.byteLength,sha256:digest,differences,
      peakError,unpackMedianMs:+((times[14]+times[15])/2).toFixed(4)}))
  }
}
