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
  const tier = config.xl ? 'xl' : 'small'
  const src = config.xl ? '../../fixture/xl.bin' : '../../vendor/background-effects/longpipe/model_small.f16.bin'
  if (!weights || weights.tier !== tier) {
    const response = await fetch(src)
    if (!response.ok) throw Error('Missing ' + tier + ' weights')
    weights = { tier, data: lib.loadWeightsFromBinary(await response.arrayBuffer()) }
  }
  const [w, h] = config.shape ?? (config.xl ? [1280,768] : config.lite ? [384,224] : [448,256])
  effect = await createGpuEffect({
    mode: 'blur', width: portrait ? h : w, height: portrait ? w : h, lib,
    weights: weights.data, config: lib.TIER_CONFIG[tier], createTemporalMatte, options
  })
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
    if (data.reset) effect.reset()
    let source = frame
    if (data.size && (frame.displayWidth !== data.size.width || frame.displayHeight !== data.size.height)) {
      const { width, height } = data.size
      if (!resize || resize.canvas.width !== width || resize.canvas.height !== height) {
        resize = new OffscreenCanvas(width, height).getContext('2d', { alpha: false })
      }
      resize.drawImage(frame, 0, 0, width, height)
      source = resize.canvas
    }
    output = await effect.render(source, data.strength, data.now)
    if (++frameCount % 4 === 0) {
      pending = effect.sync()
      pending.catch(() => {})
    }
    self.postMessage({ output, inferences: effect.inferences }, output ? [output] : [])
  } catch (error) {
    self.postMessage({ error: String(error.stack || error) })
  } finally {
    output?.close()
    frame?.close()
  }
}
