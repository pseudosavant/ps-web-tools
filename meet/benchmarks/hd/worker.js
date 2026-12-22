// Only the private benchmark runner instantiates this worker. Transfer VideoFrames
// instead of bringing the finished picture through two page canvases.
import { createTemporalMatte } from '../../background-models.js'
import * as lib from '../../vendor/background-effects/longpipe/model.js'
import { createGpuEffect } from './renderer.js'

let effect, options, weights, frameCount = 0
let pending, resize
async function prepare({ config, portrait }) {
  effect?.close()
  pending = undefined
  frameCount = 0
  options = config
  const tier = config.selfie || config.tier || (config.xl ? 'xl' : 'small')
  const encoder = config.study16?.encoder
  const src = encoder ? '../../fixture/encoder-'+encoder+'.bin' : tier !== 'small' ? '../../fixture/'+tier+'.bin' : '../../vendor/background-effects/longpipe/model_small.f16.bin'
  if (!weights || weights.tier !== tier || weights.encoder!==encoder) {
    const response = await fetch(src)
    if (!response.ok) throw Error('Missing ' + tier + ' weights')
    weights = { tier, encoder, data: lib.loadWeightsFromBinary(await response.arrayBuffer()) }
  }
  const [w, h] = config.shape ?? (config.xl ? [1280,768] : config.lite ? [384,224] : [448,256])
  let modelWeights = weights.data
  if (config.compact) {
    const { base:{bottleneck, decoder} } = config.compact
    const reserve = layer => ({weights:new Uint16Array(layer.weights.length),bias:new Uint16Array(layer.bias.length)})
    const blocks = decoder.blocks.map(({conv1,conv2})=>({conv1:reserve(conv1),conv2:reserve(conv2)}))
    const base = {...modelWeights.base,bottleneck:reserve(bottleneck),
      decoder:{...modelWeights.base.decoder,blocks,finalUpsample:reserve(decoder.finalUpsample)}}
    modelWeights = overlay({...modelWeights,base},config.compact)
  }
  if (config.point) {
    const {base,wrapper} = config.point
    const {blocks} = base.decoder
    // A converted 1x1 layer has one ninth as many coefficients as its
    // 3x3 counterpart. Adapt only those specific parameter slots.
    const orig = modelWeights.base.decoder
    const maps = orig.blocks.map((block,i)=>Object.fromEntries(Object.entries(block).map(([key,v])=>{
      const n = blocks[i][key].weights.length
      return [key,n*9===v.weights.length ? {...v,weights:new Uint16Array(n)} : v]
    })))
    const template = {...modelWeights,base:{...modelWeights.base,decoder:{...orig,blocks:maps}}}
    modelWeights=overlay(template,{base,wrapper})
  }
  if (config.deep) modelWeights = overlay(modelWeights, config.deep)
  if (config.quant) modelWeights = (await import('./quant.js')).quantize(modelWeights, config.quant)
  if (config.decoder) {
    const wrapper = { ...modelWeights.wrapper }
    for (const name of ['expandFeat','upCombine']) {
      const params = {}
      for (const type of ['weights','bias']) {
        const numbers = config.decoder[name][type]
        if (numbers.length !== wrapper[name][type].length ||
            numbers.some(n => !Number.isInteger(n) || n < 0 || n > 65535 || (n & 0x7c00) === 0x7c00)) {
          throw Error('Invalid half-precision parameters for '+name)
        }
        params[type] = new Uint16Array(numbers)
      }
      wrapper[name] = params
    }
    modelWeights = { ...modelWeights, wrapper }
  }
  if (config.webgpu && (config.surface || config.videoOutput)) throw Error('Select WebGPU for bitmap speed comparisons only')
  if (config.study16?.dual) {
    const {anchorWeights}=await import('./dual16.js')
    options.keyWeights=await anchorWeights()
  }
  const create = config.webgpu ? (await import('../../longpipe-webgpu.js')).createGpuEffect : createGpuEffect
  const next = config.motionNext && (await import('./motion-next.js')).createMotionHistory
  effect = await create({
    createStudent: config.student ? (await import('./student.js')).createStudent : undefined,
    historyFactory: next ? (...args)=>next(...args,config.realFit) :
      config.temporal ? (await import('./temporal.js')).createLearnedHistory : undefined,
    learned: !!config.verifyInteger,
    mode: 'blur', width: portrait ? h : w, height: portrait ? w : h, lib,
    weights: modelWeights, config: lib.TIER_CONFIG[tier], createTemporalMatte, options
  })
  if (config.verifyInteger && !effect.integer) throw Error('Production integer network did not activate')
}

function overlay(base, params) {
  if (base instanceof Uint16Array) {
    if (!Array.isArray(params) || params.length !== base.length ||
        params.some(n => !Number.isInteger(n) || n < 0 || n > 65535 || (n & 0x7c00) === 0x7c00)) {
      throw Error('Invalid decoder weight array')
    }
    return new Uint16Array(params)
  }
  const copy = Array.isArray(base) ? [...base] : { ...base }
  for (const [key,value] of Object.entries(params)) {
    if (!Object.hasOwn(base,key)) throw Error('Unexpected decoder layer '+key)
    copy[key] = overlay(base[key],value)
  }
  return copy
}

self.onmessage = async ({ data }) => {
  const { frame } = data
  let output
  try {
    if (data.config) {
      await prepare(data)
      self.postMessage({ ready: true })
      return
    }
    if (pending) { await pending; pending = undefined }
    if (data.reset) options.webgpu ? effect.resetHistory() : effect.reset()
    let source = frame
    if (data.size && !options.directInput && (frame.displayWidth !== data.size.width || frame.displayHeight !== data.size.height)) {
      const { width, height } = data.size
      if (!resize || resize.canvas.width !== width || resize.canvas.height !== height) {
        resize = new OffscreenCanvas(width, height).getContext('2d', { alpha: false })
      }
      resize.drawImage(frame, 0, 0, width, height)
      source = resize.canvas
    }
    output = await effect.render(source, data.strength, data.now, options.directInput ? data.size : undefined)
    if (++frameCount % 8 === 0 && options.waitForGpu) {
      await effect.sync()
    } else if (frameCount % 4 === 0) {
      pending = effect.sync()
      pending.catch(() => {})
    }
    self.postMessage({ output, profile: effect.profile, inferences: effect.inferences ?? frameCount }, output ? [output] : [])
  } catch (error) {
    self.postMessage({ error: String(error.stack || error) })
  } finally {
    output?.close()
    frame?.close()
  }
}
