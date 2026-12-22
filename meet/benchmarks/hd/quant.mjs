// Run with Node 25. To save local model files set QUANT_OUT.
import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { loadWeightsFromBinary } from '../../vendor/background-effects/longpipe/model.js'
import { readCheckpoint } from './checkpoints.mjs'
import { packWeights } from './quant.js'
import { unpackWeights } from '../../longpipe-packed.js'

function overlay(x, patch) {
  if (x instanceof Uint16Array) {
    assert.equal(x.length,patch.length)
    return Uint16Array.from(patch)
  }
  const copy = Array.isArray(x) ? [...x] : { ...x }
  for (const [k,v] of Object.entries(patch)) copy[k] = overlay(x[k],v)
  return copy
}
const hash = x => createHash('sha256').update(new Uint8Array(x)).digest('hex')
function compare(a,b) {
  let power = 0, error = 0, max = 0
  function walk(x,y) {
    if (!(x instanceof Uint16Array)) {
      assert.deepEqual(Object.keys(x),Object.keys(y))
      for (const k of Object.keys(x)) walk(x[k],y[k])
      return
    }
    assert.equal(x.length,y.length)
    const p = new Float16Array(x.buffer,x.byteOffset,x.length)
    const q = new Float16Array(y.buffer,y.byteOffset,y.length)
    for (let i=0;i<x.length;i++) {
      const d = p[i]-q[i]
      max = Math.max(max,Math.abs(d))
      power += p[i]*p[i]
      error += d*d
    }
  }
  walk(a,b)
  const relative = Math.sqrt(error/power)
  assert.ok(relative < .2)
  return { relativeRMS:+relative.toFixed(6), maxDelta:+max.toFixed(6) }
}

const folder = process.env.QUANT_OUT
if (folder) await mkdir(folder,{recursive:true})
const small = new URL('../../vendor/background-effects/longpipe/model_small.f16.bin', import.meta.url)
const names = process.env.QUANT_MODELS?.split(',') || ['small','deep','xl']
const modes = process.env.QUANT_CASES?.split(',') || ['fp16','q8','q6','q4','mixed','tight','selective']
const rounds = Number(process.env.QUANT_ROUNDS || 11)
assert.ok(rounds >= 1 && Number.isInteger(rounds))
const summaries = []
for (const name of names) {
  assert.ok(['small','deep','deepLabels','deepNative','nativeLabels','xl'].includes(name))
  if (name==='xl' && !process.env.XL_WEIGHTS) continue
  const file = await readFile(name==='xl' ? process.env.XL_WEIGHTS : small)
  const original = file.buffer.slice(file.byteOffset,file.byteOffset+file.length)
  if (name==='xl') assert.equal(hash(original),'4f25cb0c267d8966329ea7882afd42a64856786d5de1a276b67eb20f42043fe4')
  const {base,wrapper} = loadWeightsFromBinary(original)
  const clean = {base,wrapper}
  const model = ['small','xl'].includes(name) ? clean : overlay(clean,await readCheckpoint(name))
  for (const mode of modes) {
    const start = performance.now()
    const packed = packWeights(model, mode)
    const packMs = +(performance.now()-start).toFixed(2)
    const candidate = unpackWeights(packed)
    const diff = compare(model,candidate)
    if (mode==='fp16') assert.deepEqual(model,candidate)
    const times = []
    for (let i=-2;i<rounds;i++) {
      const t = performance.now()
      const result = unpackWeights(packed)
      if (i>=0) times.push(performance.now()-t)
      assert.equal(result.base.encoder.stem.weights.length,model.base.encoder.stem.weights.length)
    }
    times.sort((a,b)=>a-b)
    const unpackMs = +times[Math.floor(times.length/2)].toFixed(2)
    const gzipBytes = gzipSync(new Uint8Array(packed),{level:6}).length
    const row = {name,mode,originalBytes:file.length,packedBytes:packed.byteLength,gzipBytes,packMs,unpackMs,...diff,sha256:hash(packed)}
    summaries.push(row)
    console.log(JSON.stringify(row))
    if (folder) await writeFile(resolve(folder,name+'.'+mode+'.bin'),new Uint8Array(packed))
  }
}
if (folder) await writeFile(resolve(folder,'results.json'),JSON.stringify(summaries,null,2))
