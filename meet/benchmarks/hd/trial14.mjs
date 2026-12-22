// Exercise research candidates in the normal protected camera worker. The
// runner serves all overrides in memory and never changes application files.
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import assert from 'node:assert/strict'
import { packCompact } from './compact-pack.mjs'
import { runtime } from './motion-next-export.mjs'

export async function trialModules(config,dir) {
  const files = new Map()
  if (config.realFit) files.set('longpipe-history.js',runtime(config.temporal, config.realFit))
  if (config.xl && config.shape[0] < 1024) {
    const worker = await readFile(resolve(dir,'longpipe-worker.js'),'utf8')
    const variant = worker.replace(/const xl = .*/, 'const xl = true')
    assert.notEqual(worker,variant)
    files.set('longpipe-worker.js',variant)
  }
  if (config.xl || Math.max(...config.shape) < 576) return files
  let worker = await readFile(resolve(dir,'longpipe-worker.js'),'utf8')
  const sub = (from,to)=>{
    const changed = worker.replace(from,to)
    assert.notEqual(changed,worker)
    worker=changed
  }
  sub('long === 640 && short === 384','long >= 576 && long < 1024')
  if (config.compact) {
    const precision = /(?:QAT|PTQ)([46]?)$/.exec(config.compactId)
    const bits = precision ? Number(precision[1] || 8) : 16
    const {packed} = packCompact(config.compact,bits)
    const digest = createHash('sha256').update(Buffer.from(packed)).digest('hex')
    files.set('vendor/background-effects/longpipe/experiment.bin',Buffer.from(packed))
    sub(/modelBytes\('model_hd\.f16\.bin', '[0-9a-f]+'\)/, "modelBytes('experiment.bin', '"+digest+"')")
    sub(/if \(parameters\) \{[\s\S]*?\n  \}\n  return weights/, `if (parameters) {
    const {unpackWeights} = await import('./longpipe-packed.js')
    const {base,wrapper} = unpackWeights(parameters)
    weights.base.bottleneck = base.bottleneck
    Object.assign(weights.base.decoder,base.decoder)
    Object.assign(weights.wrapper,wrapper)
  }
  return weights`)
    let network = await readFile(resolve(dir,'longpipe-network.js'),'utf8')
    const marker = '  const backend = Object.create(gpu)'
    assert.ok(network.includes(marker))
    network = network.replace(marker,`  const {bottleneck,decoder:{blocks}} = weights.base
  const small = new Set([bottleneck,...blocks.map(x=>x.conv2)])
  const narrow = ops.Conv2d, join = ops.ConcatConv2d
  ops.Conv2d = (x,w,c)=>narrow(x,w,small.has(w)?{...c,outChannels:w.bias.length}:c)
  ops.ConcatConv2d = (a,b,w,c)=>join(a,b,w,{...c,outChannels:w.bias.length})
`+marker)
    // Never silently compare an unmodified or generic model.
    network = network.replaceAll('return stock()', "throw Error('Compact fallback')")
    files.set('longpipe-network.js',network)
  }
  files.set('longpipe-worker.js',worker)
  return files
}
