import { createTemporalMatte } from './background-models.js'
import * as lib from './vendor/background-effects/longpipe/model.js'

let settings
let effect
let completion
let frames = 0
let lastWidth, lastHeight
let batchSize = 0, batchStart
let resize
const config = lib.TIER_CONFIG.small

function cameraSource(frame, size) {
  if (!size) return frame
  const { width, height } = size
  // Leave native frames on the fast upload path. Scale in this worker only
  // when the camera exceeds the active output budget or needs orientation.
  if (frame.displayWidth === width && frame.displayHeight === height && !frame.rotation && !frame.flip) return frame
  if (!resize || resize.canvas.width !== width || resize.canvas.height !== height) {
    resize = new OffscreenCanvas(width, height).getContext('2d', { alpha: false })
  }
  resize.drawImage(frame, 0, 0, width, height)
  return resize.canvas
}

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
    const source = cameraSource(frame, data.size)
    const w = source.displayWidth ?? source.width
    const h = source.displayHeight ?? source.height
    const changed = w !== lastWidth || h !== lastHeight
    if (changed) {
      lastWidth = w
      lastHeight = h
      frames = 0
      batchSize = 0
      gpuMs = undefined
    }
    if ((w < h) !== (width < height)) await prepare(height, width)
    const probe = ++frames % 4 === 0
    // A short burst amortizes differences in how each API signals completion.
    // Start at the first upload and include presentation and all queued work.
    if (settings.benchmark) {
      if (!batchSize) batchStart = performance.now()
      batchSize++
    }
    const finish = settings.benchmark && (data.finishBatch !== false || batchSize >= 8)
    const started = settings.measure && probe ? performance.now() : 0
    output = await effect.render(source, data.strength)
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
