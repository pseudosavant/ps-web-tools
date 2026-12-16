const assetRoot = new URL('./vendor/background-effects/', import.meta.url)
let mediaPipeLibrary
let mediaPipeAttempts = 0

// Longpipe Small uses identical weights at each shape. Resize the camera
// before inference. Keep each dimension divisible by the network stride.
const matteSizes = [{ w: 384, h: 224 }, { w: 448, h: 256 }, { w: 512, h: 288 }]

export const detailedMatte = matteSizes[1]

export function matteResolution(mobile, initialSize = mobile ? matteSizes[0] : detailedMatte) {
  let level = matteSizes.indexOf(initialSize)
  let slow = 0
  let fast = 0
  let recovery = 0
  return {
    get size() { return matteSizes[level] },
    sample(ms, width, height, frameInterval = 1000 / 30) {
      if (!Number.isFinite(ms) || ms <= 0) return
      // Reserve headroom for the compositor and encoder before stepping
      // up. Drop quality only when inference repeatedly misses a full frame.
      // On a phone, leave more of the frame budget for capture and encoding.
      const budget = mobile ? frameInterval * .6 : frameInterval
      slow = ms > budget ? slow + 1 : Math.max(0, slow - 1)
      fast = ms < 13 ? fast + 1 : 0
      if (recovery) recovery--
      if (slow >= 6 && level > 0) {
        level--
        // A camera or GPU under pressure needs a longer steady period
        // before we spend time compiling another set of shaders.
        recovery = 60
      } else if (fast >= (mobile ? 24 : 12) && !recovery && level < matteSizes.length - 1) {
        const next = matteSizes[level + 1]
        if (Math.max(width, height) < next.w || Math.min(width, height) < next.h) return
        level++
      } else return
      slow = fast = 0
    }
  }
}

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

// Keep history in this model's GPU context. A new source or orientation
// creates a fresh context. Long gaps and scene changes discard its influence.
export function createTemporalMatte(gpu, rgb, alpha) {
  const { gl } = gpu
  const { w, h } = alpha
  const program = gl.createProgram()
  function shader(type, code) {
    const handle = gl.createShader(type)
    gl.shaderSource(handle, '#version 300 es\n' + code)
    gl.compileShader(handle)
    gl.attachShader(program, handle)
    gl.deleteShader(handle)
  }
  shader(gl.VERTEX_SHADER, `
    uniform highp sampler2D video, prior;
    uniform float weight;
    flat out float history;
    void main() {
      // Check the same nine locations across the frame for a scene cut.
      ivec2 size = textureSize(video, 0);
      float scene = 0.;
      for (int i = 0; i < 9; i++) {
        ivec2 q = size * (2 * ivec2(i % 3, i / 3) + 1) / 6;
        vec3 d = abs(texelFetch(video, q, 0).rgb - texelFetch(prior, q, 0).gba);
        scene += max(d.r, max(d.g, d.b));
      }
      history = weight * (1. - smoothstep(.35, .70, scene));
      gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0., 1.);
    }`)
  shader(gl.FRAGMENT_SHADER, `
    precision highp float;
    uniform highp sampler2D video, matte, prior;
    flat in float history;
    out vec4 result;
    void main() {
      ivec2 p = ivec2(gl_FragCoord.xy);
      vec3 color = texelFetch(video, p, 0).rgb;
      float a = texelFetch(matte, p, 0).r;
      vec4 old = texelFetch(prior, p, 0);
      vec3 diff = abs(color - old.gba);
      float change = max(diff.r, max(diff.g, diff.b));
      float gate = 1. - smoothstep(.025, .09, change);
      float stepSize = old.r - a;
      gate *= 1. - smoothstep(.12,.38,abs(stepSize));
      // Only damp uncertain edges. History can never raise foreground opacity.
      gate *= smoothstep(.05, .12, min(a, 1.-a));
      result = vec4(a + clamp(stepSize * gate * history, -.08, 0.), color);
    }`)
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program)
    throw new Error('The mask smoothing shader could not start')
  }
  gl.useProgram(program)
  for (const [index, key] of ['video', 'matte', 'prior'].entries()) {
    gl.uniform1i(gl.getUniformLocation(program, key), index)
  }
  const weight = gl.getUniformLocation(program, 'weight')
  // Alternate between the previous and current mask. Color is used only
  // for motion detection. The presenter exports just the new alpha value.
  const slots = [0, 1].map(() => {
    const tensor = gpu.tensor(h, w, 4)
    return { texture: tensor.texture, presenter: gpu.presenters.CompositeMatte(tensor) }
  })
  let current = 0
  let last = -Infinity
  return {
    run(warmup = false, present = true) {
      const time = performance.now()
      const dst = slots[current]
      current = 1 - current
      gl.useProgram(program)
      gl.uniform1f(weight, time - last < 125 ? 0.58 : 0)
      last = warmup ? -Infinity : time
      const textures = [rgb.texture, alpha.texture, slots[current].texture]
      for (let i = 0; i < 3; i++) {
        gl.activeTexture(gl.TEXTURE0 + i)
        gl.bindTexture(gl.TEXTURE_2D, textures[i])
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, gpu.fbo)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst.texture, 0)
      gl.viewport(0, 0, w, h)
      gl.bindVertexArray(null)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.activeTexture(gl.TEXTURE0)
      if (present) dst.presenter.run()
      return dst.texture
    }
  }
}

async function createLongpipeModel(signal, adaptive) {
  const asset = path => new URL('longpipe/' + path, assetRoot).href
  const { WebGLBackend, TierModel, TIER_CONFIG, loadWeightsFromBinary } = await import(asset('model.js'))
  const response = await fetch(asset('model_small.f16.bin'), { signal })
  if (!response.ok) throw new Error('The background model could not load')
  const weights = loadWeightsFromBinary(await response.arrayBuffer())
  const config = TIER_CONFIG.small
  let variant

  function release() {
    if (variant?.fence) variant.gpu.gl.deleteSync(variant.fence)
    variant?.gpu.destroy()
    variant = undefined
  }

  function forFrame(frame, bitmapMasks) {
    const portrait = frame.height > frame.width
    const size = bitmapMasks && matteSizes.find(({ w, h }) =>
      Math.max(frame.width, frame.height) === w && Math.min(frame.width, frame.height) === h) || config.canvasRes
    const width = portrait ? size.h : size.w
    const height = portrait ? size.w : size.h
    if (variant && variant.width === width && variant.height === height) return variant
    release()
    const canvas = createInferenceCanvas(width, height)
    const gpu = WebGLBackend.create({ canvas, dtype: 'f16' })
    try {
      const input = gpu.ops.Input(height, width)
      const network = new TierModel(gpu, input.output, weights.base, weights.wrapper, config.wrapper, config.base)
      variant = { width, height, gpu, input, network, frames: 0 }
      return variant
    } catch (error) {
      gpu.destroy()
      throw error
    }
  }

  return {
    async segment(frame, bitmapMasks = false, warmup = false) {
      const { gpu, input, network, width, height } = forFrame(frame, bitmapMasks)
      const { gl } = gpu
      if (gl.isContextLost()) throw new Error('The graphics context was lost')
      // ImageBitmap transfer can finish before the GPU does. Check once at
      // the next frame and wait only if the previous inference is still busy.
      let gpuMs
      if (variant.completion) {
        // Keep the previous matte's completion off the main thread. Consume
        // its time only on a later frame at this exact network shape.
        gpuMs = await variant.completion
        variant.completion = undefined
        if (gpuMs === null || gl.isContextLost()) throw new Error('The graphics context was lost')
      } else if (variant.fence) {
        const status = gl.clientWaitSync(variant.fence, 0, 0)
        gl.deleteSync(variant.fence)
        variant.fence = null
        if (status === gl.TIMEOUT_EXPIRED) await gpu.sync()
        if (status === gl.WAIT_FAILED || gl.isContextLost()) throw new Error('The graphics context was lost')
      }
      const bitmap = frame instanceof ImageBitmap ? frame : await createImageBitmap(frame)
      try {
        // Ignore first-use shader work. Sample one frame in four, with a
        // real GPU completion fence instead of timing command submission.
        const probe = adaptive && !warmup && bitmapMasks && ++variant.frames > 4 && variant.frames % 4 === 0
        const started = probe ? performance.now() : 0
        input.setSource(bitmap)
        input.run()
        network.run()
        if (bitmapMasks && variant.matte !== null) {
          // Draw only the alpha texture. CompositeMatte flips WebGL's Y axis
          // and writes premultiplied white for the compositor's destination-in.
          let mask
          try {
            if (variant.matte || (gpu.canvas.transferToImageBitmap && gl.getContextAttributes()?.alpha)) {
              if (!variant.matte) {
                try {
                  variant.matte = createTemporalMatte(gpu, input.output, network.output)
                } catch {
                  // Keep the original matte if extra textures or shaders are unavailable.
                  variant.matte = gpu.presenters.CompositeMatte(network.output)
                }
              }
              variant.matte.run(warmup)
              if (warmup) await gpu.sync()
              else if (probe) variant.completion = gpu.sync().then(() => performance.now() - started, () => null)
              else variant.fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
              mask = gpu.canvas.transferToImageBitmap()
              if (!gl.isContextLost() && mask.width === width && mask.height === height) {
                return { width, height, bitmap: mask, gpuMs }
              }
            }
          } catch { /* Fall back to reading this same inference result. */ }
          mask?.close()
          variant.matte = null
          if (gl.isContextLost()) throw new Error('The graphics context was lost')
        }
        const rgba = await gpu.readback(network.output)
        if (gl.isContextLost() || rgba.length !== width * height * 4) {
          throw new Error('No foreground mask was returned')
        }
        const alpha = new Float32Array(width * height)
        for (let i = 0; i < alpha.length; i++) alpha[i] = rgba[i * 4]
        return { width, height, alpha, soft: true }
      } finally {
        if (bitmap !== frame) bitmap.close()
      }
    },
    close: release
  }
}

export function loadForegroundModel(backend, signal, adaptive = false) {
  return backend === 'longpipe-webgl' ? createLongpipeModel(signal, adaptive) : createMediaPipeModel(backend, signal)
}
