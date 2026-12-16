// Older installed releases cache a copy without the shared matte shader.
import { createTemporalMatte } from './background-models.js?preview=1'
import * as lib from './vendor/background-effects/longpipe/model.js'

let settings
let effect
const config = lib.TIER_CONFIG.small

// Compile one orientation at a time. Reuse downloaded weights after rotation.
async function prepare(width, height) {
  effect?.close()
  const { createGpuEffect } = settings.backend === 'webgpu'
    ? await import('./longpipe-webgpu.js') : await import('./longpipe-webgl.js')
  effect = await createGpuEffect({ ...settings, width, height, lib, config, createTemporalMatte })
  settings.width = width
  settings.height = height
}

self.addEventListener('message', async ({ data }) => {
  const { frame } = data
  let output
  try {
    if (!frame) {
      const response = await fetch('./vendor/background-effects/longpipe/model_small.f16.bin')
      if (!response.ok) throw new Error('The background model could not load')
      const weights = lib.loadWeightsFromBinary(await response.arrayBuffer())
      settings = { ...data, weights }
      await prepare(data.width, data.height)
      self.postMessage({ ready: true })
      return
    }
    const { width, height } = settings
    if ((frame.width < frame.height) !== (width < height)) await prepare(height, width)
    output = await effect.render(frame, data.strength)
    self.postMessage({ output, width: settings.width, height: settings.height }, [output])
  } catch (error) {
    self.postMessage({ error: error?.message || 'GPU composition failed' })
  } finally {
    frame?.close()
    output?.close()
  }
})
