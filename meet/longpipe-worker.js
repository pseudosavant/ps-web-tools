import { readAsset } from './resources.js'
import { createTemporalMatte } from './background-models.js'
import { createColorMeter } from './camera-color.js'

let settings
let effect
let completion
let frames = 0
let lastWidth, lastHeight
let batchSize = 0, batchStart
let resize

function cameraSource(frame, size) {
  if (!size) return frame
  const { width, height } = size
  // Preserve the sensor orientation correction. On larger WebGL models the
  // network and the compositor can sample a single original camera texture.
  if (!frame.rotation && !frame.flip) {
    const w = frame.displayWidth, h = frame.displayHeight
    if (w === width && h === height) return frame
    if (settings.backend === 'webgl' && (settings.mode === 'off' || Math.max(settings.width, settings.height) >= 640) &&
        Math.max(w, h) <= 1920 && Math.min(w, h) <= 1080) return frame
  }
  if (!resize || resize.canvas.width !== width || resize.canvas.height !== height) {
    resize = new OffscreenCanvas(width, height).getContext('2d', { alpha: false })
  }
  resize.drawImage(frame, 0, 0, width, height)
  return resize.canvas
}

async function modelBytes(file, expected) {
  const response = await readAsset('vendor/background-effects/longpipe/' + file)
  if (!response.ok) throw new Error('The background model could not load')
  const bytes = await response.arrayBuffer()
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  const hex = Array.from(digest, n => n.toString(16).padStart(2, '0')).join('')
  if (hex !== expected) throw new Error('Unexpected background model')
  return bytes
}

async function loadModel(xl, hd, library) {
  if (xl) {
    const [bytes, { unpackWeights }] = await Promise.all([
      modelBytes('model_xl.packed.bin', '4c5dd0c85a8f09847621dc9d495747c6d7fe45ddaeaecf185b4ba23b2ee9c9f0'),
      import('./longpipe-packed.js')
    ])
    return unpackWeights(bytes)
  }
  const [small, parameters] = await Promise.all([
    modelBytes('model_small.f16.bin', '8fea35e96ee8e37d1b2b6e901a2a7f8df1ce2ec14e1a1227636df6b410e2c11f'),
    hd && modelBytes('model_hd.f16.bin', 'd774e0ff9293793e72eefe94aa0875dab39412efa30d787310ce44a1810895a7')
  ])
  const weights = (await library).loadWeightsFromBinary(small)
  if (parameters) {
    // The 640 model reuses the Small encoder. Only the trained decoder
    // parameters are different, in the order from package-models.mjs.
    const { bottleneck, decoder } = weights.base
    const layers = [bottleneck, ...decoder.blocks.flatMap(b => [b.conv1, b.conv2]),
      decoder.finalUpsample, weights.wrapper.expandFeat, weights.wrapper.upCombine]
    let offset = 0
    for (const layer of layers) {
      for (const name of ['weights', 'bias']) {
        layer[name] = new Uint16Array(parameters, offset, layer[name].length)
        offset += layer[name].byteLength
      }
    }
    if (offset !== parameters.byteLength) throw new Error('Invalid decoder size')
  }
  return weights
}

// Compile one orientation at a time. Reuse downloaded weights after rotation.
async function prepare(width, height) {
  effect?.close()
  try {
    effect = await settings.createGpuEffect({ ...settings, width, height })
  } catch (error) {
    if (!settings.noise || settings.mode === 'off') throw error
    // A driver may reject vertex texture access. Retry the same protected
    // effect with its original compositor. Never send unprocessed video.
    settings.noise = undefined
    effect = await settings.createGpuEffect({ ...settings, width, height })
  }
  settings.width = width
  settings.height = height
}

self.addEventListener('message', async ({ data }) => {
  const { frame } = data
  let output
  try {
    if (!frame) {
      const long = Math.max(data.width, data.height), short = Math.min(data.width, data.height)
      const xl = (long === 1024 && short === 640) || (long === 1280 && short === 768)
      if (xl && data.backend === 'webgpu' && !data.learned) throw new Error('XL requires packed inference')
      const hd = long === 640 && short === 384
      // Fetch only the requested renderer. Its module tree and optional
      // history shader can load while the model bytes are still arriving.
      const useHistory = data.backend === 'webgl' && (hd || xl || (data.learned && long >= 448))
      const imageOnly = data.mode === 'off'
      const library = imageOnly ? null : import('./vendor/background-effects/longpipe/model.js')
      const [weights, { createGpuEffect }, { createCameraHistory }, filters, lib] = await Promise.all([
        imageOnly ? null : loadModel(xl, hd, library),
        data.backend === 'webgpu' ? import('./longpipe-webgpu.js') : import('./longpipe-webgl.js'),
        useHistory && !imageOnly ? import('./longpipe-history.js').catch(() => ({})) : {},
        data.denoise === true ? import('./longpipe-noise.js').catch(() => ({})) : {},
        library
      ])
      let history = createTemporalMatte
      if (createCameraHistory) history = (gpu, rgb, alpha) => {
        try { return createCameraHistory(gpu, rgb, alpha) }
        catch { return createTemporalMatte(gpu, rgb, alpha) }
      }
      const noise = data.backend === 'webgpu' ? filters.noiseWGSL : filters.noiseGLSL
      if (imageOnly && !noise && !data.autoContrast && !data.whiteBalance) throw Error('Grain filter unavailable')
      settings = { ...data, noise, weights, lib, meter: createColorMeter(data), createGpuEffect, createTemporalMatte: history,
        config: imageOnly ? null : xl ? lib.TIER_CONFIG.xl : lib.TIER_CONFIG.small }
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
    const w = data.size?.width ?? source.displayWidth ?? source.width
    const h = data.size?.height ?? source.displayHeight ?? source.height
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
    // A driver can reject a shader on first dispatch. Retry each optional
    // step once, staying on the same protected effect until a frame passes.
    const levels = !data.warmup && settings.meter ? settings.meter.read(source, effect.asyncLevels) : undefined
    for (;;) {
      try {
        output = await effect.render(source, data.strength, data.size, levels)
        if (changed || finish) await effect.sync()
        break
      } catch (error) {
        if (!changed || settings.mode === 'off') throw error
        if (settings.noise) settings.noise = undefined
        else if (settings.learned && effect.integer && settings.config !== settings.lib.TIER_CONFIG.xl) settings.learned = false
        else throw error
        output?.close()
        output = undefined
        await prepare(settings.width, settings.height)
      }
    }
    if (data.warmup) effect.resetHistory()
    if (changed || finish) {
      if (finish) {
        gpuMs = performance.now() - batchStart
        batchSize = 0
      }
    } else if (!settings.benchmark && probe) {
      completion = effect.sync().then(() => settings.measure ? performance.now() - started : undefined, () => null)
    }
    // A driver may have fallen back after compilation or rotation. Report
    // the graph that produced the frame, independent of advertised support.
    self.postMessage({ output, width: settings.width, height: settings.height, gpuMs,
      packed: effect.integer === true }, [output])
    // Specialize during steady playback, never during startup or a probe.
    if (!settings.benchmark && frames > 4 && !probe && effect.optimize) {
      try { if (!effect.optimize()) effect.optimize = undefined } catch { effect.optimize = undefined }
    }
  } catch (error) {
    self.postMessage({ error: error?.message || 'GPU composition failed' })
  } finally {
    frame?.close()
    output?.close()
  }
})
