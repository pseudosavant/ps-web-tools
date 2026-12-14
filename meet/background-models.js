const assetRoot = new URL('./vendor/background-effects/', import.meta.url)
let mediaPipeLibrary
let mediaPipeAttempts = 0

function loadMediaPipeLibrary(signal) {
  if (!mediaPipeLibrary) {
    const url = new URL('mediapipe/vision_bundle.js', assetRoot)
    if (mediaPipeAttempts) url.searchParams.set('retry', String(mediaPipeAttempts))
    mediaPipeAttempts++
    const loading = import(url.href).catch(error => {
      // A failed module URL can stay in the browser's module map for this page.
      if (mediaPipeLibrary === loading) mediaPipeLibrary = undefined
      throw error
    })
    mediaPipeLibrary = loading
  }
  const request = mediaPipeLibrary
  const abandon = () => {
    if (mediaPipeLibrary === request) mediaPipeLibrary = undefined
  }
  signal?.addEventListener('abort', abandon, { once: true })
  return request.finally(() => signal?.removeEventListener('abort', abandon))
}

function createInferenceCanvas(width, height) {
  // If worker WebGL fails, use the document's WebGL implementation for the fallback.
  if (typeof document === 'undefined') return new OffscreenCanvas(width, height)
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  return canvas
}

async function createMediaPipeModel(backend, signal) {
  const asset = path => new URL('mediapipe/' + path, assetRoot).href
  const canvas = createInferenceCanvas(1, 1)
  // MediaPipe uploads camera frames through WebGL even when inference runs on the CPU.
  const gpu = backend === 'mediapipe-gpu'
  const context = canvas.getContext('webgl2') || (!gpu && canvas.getContext('webgl'))
  if (!context) {
    const error = new Error('WebGL is unavailable for camera background effects')
    error.code = 'unavailable'
    throw error
  }
  function releaseContext() {
    context.getExtension('WEBGL_lose_context')?.loseContext()
  }
  let segmenter
  try {
    signal?.throwIfAborted()
    const { FilesetResolver, ImageSegmenter } = await loadMediaPipeLibrary(signal)
    signal?.throwIfAborted()
    const fileset = await FilesetResolver.forVisionTasks(asset('wasm'))
    const response = await fetch(asset('selfie_segmenter_landscape.tflite'), { signal })
    if (!response.ok) throw new Error('The background model could not load')
    const modelAssetBuffer = new Uint8Array(await response.arrayBuffer())
    signal?.throwIfAborted()
    segmenter = await ImageSegmenter.createFromOptions(fileset, {
      baseOptions: { modelAssetBuffer, delegate: gpu ? 'GPU' : 'CPU' },
      canvas,
      runningMode: 'VIDEO',
      outputCategoryMask: false,
      outputConfidenceMasks: true
    })
  } catch (error) {
    releaseContext()
    throw error
  }
  let timestamp = 0
  return {
    segment(frame) {
      let mask
      timestamp = Math.max(timestamp + 1, performance.now())
      segmenter.segmentForVideo(frame, timestamp, result => {
        const masks = result.confidenceMasks
        // The selfie model can expose one person mask or a background/person pair.
        const foreground = masks?.[masks.length === 1 ? 0 : 1]
        if (!foreground) return
        mask = {
          width: foreground.width,
          height: foreground.height,
          alpha: new Float32Array(foreground.getAsFloat32Array())
        }
      })
      if (!mask) throw new Error('No foreground mask was returned')
      return mask
    },
    close() {
      try { segmenter.close() } finally { releaseContext() }
    }
  }
}

async function createLongpipeModel(signal) {
  const asset = path => new URL('longpipe/' + path, assetRoot).href
  const { WebGLBackend, TierModel, TIER_CONFIG, loadWeightsFromBinary } = await import(asset('model.js'))
  const response = await fetch(asset('model_small.f16.bin'), { signal })
  if (!response.ok) throw new Error('The background model could not load')
  const weights = loadWeightsFromBinary(await response.arrayBuffer())
  const config = TIER_CONFIG.small
  let variant
  function forOrientation(portrait) {
    if (variant && variant.portrait === portrait) return variant
    variant?.gpu.destroy()
    variant = undefined
    const width = portrait ? config.canvasRes.h : config.canvasRes.w
    const height = portrait ? config.canvasRes.w : config.canvasRes.h
    const canvas = createInferenceCanvas(width, height)
    const gpu = WebGLBackend.create({ canvas, dtype: 'f16' })
    try {
      const input = gpu.ops.Input(height, width)
      const network = new TierModel(gpu, input.output, weights.base, weights.wrapper, config.wrapper, config.base)
      variant = { portrait, width, height, gpu, input, network }
      return variant
    } catch (error) {
      gpu.destroy()
      throw error
    }
  }

  return {
    async segment(frame) {
      const { gpu, input, network, width, height } = forOrientation(frame.height > frame.width)
      if (gpu.gl.isContextLost()) throw new Error('The graphics context was lost')
      const bitmap = frame instanceof ImageBitmap ? frame : await createImageBitmap(frame)
      try {
        input.setSource(bitmap)
        input.run()
        network.run()
        const rgba = await gpu.readback(network.output)
        if (gpu.gl.isContextLost() || rgba.length !== width * height * 4) {
          throw new Error('No foreground mask was returned')
        }
        const alpha = new Float32Array(width * height)
        for (let i = 0; i < alpha.length; i++) alpha[i] = rgba[i * 4]
        return { width, height, alpha, soft: true }
      } finally {
        if (bitmap !== frame) bitmap.close()
      }
    },
    close() {
      variant?.gpu.destroy()
      variant = undefined
    }
  }
}

export function loadForegroundModel(backend, signal) {
  return backend === 'longpipe-webgl' ? createLongpipeModel(signal) : createMediaPipeModel(backend, signal)
}
