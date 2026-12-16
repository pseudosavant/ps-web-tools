import { createTemporalMatte } from './background-models.js'
import * as lib from './vendor/background-effects/longpipe/model.js'

let settings
let effect
let completion
let frames = 0
let lastWidth, lastHeight
let batchSize = 0, batchStart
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
    // Only wait for a sampled frame when the next frame arrives. This bounds
    // queued work without making normal playback wait on every GPU fence.
    let gpuMs
    if (completion) {
      gpuMs = await completion
      completion = undefined
      if (gpuMs === null) throw new Error('GPU work failed')
    }
    const changed = frame.width !== lastWidth || frame.height !== lastHeight
    if (changed) {
      lastWidth = frame.width
      lastHeight = frame.height
      frames = 0
      batchSize = 0
      gpuMs = undefined
    }
    if ((frame.width < frame.height) !== (width < height)) await prepare(height, width)
    const probe = ++frames % 4 === 0
    // A short burst amortizes differences in how each API signals completion.
    // Start at the first upload and include presentation and all queued work.
    if (settings.benchmark) {
      if (!batchSize) batchStart = performance.now()
      batchSize++
    }
    const finish = settings.benchmark && (data.finishBatch !== false || batchSize >= 8)
    const started = settings.measure && probe ? performance.now() : 0
    output = await effect.render(frame, data.strength)
    if (changed || finish) {
      await effect.sync()
      if (finish) {
        gpuMs = performance.now() - batchStart
        batchSize = 0
      }
    } else if (!settings.benchmark && probe) {
      completion = effect.sync().then(() => settings.measure ? performance.now() - started : undefined, () => null)
    }
    self.postMessage({ output, width: settings.width, height: settings.height, gpuMs }, [output])
  } catch (error) {
    self.postMessage({ error: error?.message || 'GPU composition failed' })
  } finally {
    frame?.close()
    output?.close()
  }
})
