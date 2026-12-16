import { backgroundLimits } from './mobile.js'
import { blurStrength, normalizeBlurLevel } from './background-settings.js'
import { detailedMatte, matteResolution, loadForegroundModel } from './background-models.js'
import { startCompositeWorker } from './longpipe-effects.js'
import { preferredRenderer } from './longpipe-selection.js'

const modelDeadline = 30_000
const frameDeadline = 5_000
const cameraDeadline = 10_000
const startupDeadline = 40_000

function effectError(code, message, cause) {
  const error = new Error(message, { cause })
  error.code = code
  return error
}

function withDeadline(work, signal, milliseconds, message) {
  let abort
  let timer
  return new Promise((resolve, reject) => {
    abort = () => reject(signal.reason)
    timer = setTimeout(() => reject(new Error(message)), milliseconds)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, { once: true })
    Promise.resolve(work).then(resolve, reject)
  }).finally(() => {
    clearTimeout(timer)
    signal.removeEventListener('abort', abort)
  })
}

function makeCanvas() {
  const canvas = document.createElement('canvas')
  const context = canvas.getContext('2d', { alpha: true })
  if (!context) throw new Error('Canvas drawing is unavailable')
  return { canvas, context }
}

function resize(canvas, width, height) {
  if (canvas.width !== width) canvas.width = width
  if (canvas.height !== height) canvas.height = height
}

function outputSize(width, height, shortEdge) {
  const longEdge = shortEdge * 16 / 9
  const scale = Math.min(1, shortEdge / Math.min(width, height), longEdge / Math.max(width, height))
  return {
    width: Math.max(2, Math.floor(width * scale / 2) * 2),
    height: Math.max(2, Math.floor(height * scale / 2) * 2)
  }
}

function drawCover(context, image, width, height) {
  const sourceWidth = image.naturalWidth
  const sourceHeight = image.naturalHeight
  const scale = Math.max(width / sourceWidth, height / sourceHeight)
  const w = sourceWidth * scale
  const h = sourceHeight * scale
  context.drawImage(image, (width - w) / 2, (height - h) / 2, w, h)
}

function validateMask(mask) {
  const { width, height, alpha, bitmap } = mask || {}
  if (!width || !height || (bitmap
    ? bitmap.width !== width || bitmap.height !== height
    : alpha?.length !== width * height)) throw new Error('Invalid foreground mask')
  return mask
}

function makeCompositor(mode, image, limits) {
  const output = makeCanvas()
  const snapshot = makeCanvas()
  const input = makeCanvas()
  const mask = makeCanvas()
  const background = makeCanvas()
  let isolated
  let alphaPixels
  let replacementReady = false

  function prepareOutput() {
    resize(output.canvas, snapshot.canvas.width, snapshot.canvas.height)
  }

  function capture(video, backend, bitmapMasks = true, selectedSize = limits.mobile ? { w: 384, h: 224 } : detailedMatte, fullFrame = false) {
    const { width, height } = outputSize(video.videoWidth, video.videoHeight, limits.height)
    resize(snapshot.canvas, width, height)
    snapshot.context.globalCompositeOperation = 'copy'
    snapshot.context.drawImage(video, 0, 0, width, height)
    if (fullFrame) return snapshot.canvas
    let modelWidth, modelHeight
    if (backend === 'longpipe-webgl') {
      // Resize straight to the network's input shape, including after rotation.
      const size = bitmapMasks ? selectedSize : { w: 384, h: 224 }
      modelWidth = width < height ? size.h : size.w
      modelHeight = width < height ? size.w : size.h
    } else {
      // Limit the MediaPipe mask's longer edge on phones.
      const portraitMask = limits.mobile && width < height
      modelWidth = portraitMask ? Math.max(1, Math.round(width * 256 / height)) : 256
      modelHeight = portraitMask ? 256 : Math.min(384, Math.max(1, Math.round(height * modelWidth / width)))
    }
    resize(input.canvas, modelWidth, modelHeight)
    input.context.globalCompositeOperation = 'copy'
    input.context.drawImage(snapshot.canvas, 0, 0, modelWidth, modelHeight)
    return input.canvas
  }

  function prepareMask(result) {
    const { width, height, alpha, soft, bitmap } = validateMask(result)
    if (bitmap) return bitmap
    if (!alphaPixels || alphaPixels.width !== width || alphaPixels.height !== height) {
      resize(mask.canvas, width, height)
      alphaPixels = mask.context.createImageData(width, height)
    }
    const pixels = alphaPixels.data
    for (let i = 0; i < alpha.length; i++) {
      // Ramp soft confidence values into opacity while preserving hair and fine edges.
      pixels[i * 4 + 3] = soft ? alpha[i] * 255 : (alpha[i] - 0.2) * 425
    }
    mask.context.putImageData(alphaPixels, 0, 0)
    return mask.canvas
  }

  function drawBlur(width, height, strength, matte) {
    const ctx = background.context
    const hasFilter = 'filter' in ctx
    // Resampling a very small image gives older Canvas implementations a soft blur too.
    const scale = hasFilter ? 4 : Math.round(40 * strength)
    const w = Math.max(2, Math.round(width / scale))
    const h = Math.max(2, Math.round(height / scale))
    resize(background.canvas, w, h)
    ctx.globalCompositeOperation = 'copy'
    ctx.imageSmoothingQuality = 'high'
    if (!hasFilter) {
      ctx.drawImage(snapshot.canvas, 0, 0, w, h)
      output.context.drawImage(background.canvas, 0, 0, width, height)
      return
    }

    // Exclude the person before blurring. Two passes weight background
    // samples by (1 - alpha)² to suppress color spill from soft edges.
    isolated ??= makeCanvas()
    resize(isolated.canvas, w, h)
    const layer = isolated.context
    layer.globalCompositeOperation = 'copy'
    layer.drawImage(snapshot.canvas, 0, 0, w, h)
    layer.globalCompositeOperation = 'destination-out'
    layer.drawImage(matte, 0, 0, w, h)
    layer.drawImage(matte, 0, 0, w, h)
    const radius = Math.max(2, Math.round(Math.min(w, h) / 24)) * strength
    ctx.filter = 'blur(' + radius + 'px)'
    ctx.drawImage(isolated.canvas, 0, 0)
    ctx.filter = 'none'

    // Canvas blurs premultiplied color and coverage together. Layering
    // identical samples on this small surface brings coverage back toward
    // opaque without pixel readback or enlarging the background.
    layer.globalCompositeOperation = 'copy'
    layer.drawImage(background.canvas, 0, 0)
    layer.globalCompositeOperation = 'source-over'
    for (let i = 1; i < 10; i++) layer.drawImage(background.canvas, 0, 0)
    output.context.drawImage(isolated.canvas, 0, 0, width, height)
  }

  function replacementBackground(width, height) {
    const { canvas, context: ctx } = background
    if (replacementReady && canvas.width === width && canvas.height === height) return canvas

    resize(canvas, width, height)
    if (image) {
      ctx.fillStyle = '#31435e'
      ctx.fillRect(0, 0, width, height)
      drawCover(ctx, image, width, height)
    } else {
      const gradient = ctx.createLinearGradient(0, 0, width, height)
      gradient.addColorStop(0, '#23354b')
      gradient.addColorStop(1, '#647b94')
      ctx.fillStyle = gradient
      ctx.fillRect(0, 0, width, height)
    }
    replacementReady = true
    return canvas
  }

  function render(result, strength) {
    const { width, height } = snapshot.canvas
    prepareOutput()
    const ctx = output.context
    if (result.fullFrame) {
      ctx.globalCompositeOperation = 'copy'
      ctx.drawImage(result.bitmap, 0, 0)
      return
    }
    const matte = prepareMask(result)
    if (mode === 'blur') {
      ctx.fillStyle = '#31435e'
      ctx.fillRect(0, 0, width, height)
      drawBlur(width, height, strength, matte)
    } else {
      ctx.globalCompositeOperation = 'copy'
      ctx.drawImage(replacementBackground(width, height), 0, 0)
      ctx.globalCompositeOperation = 'source-over'
    }
    snapshot.context.globalCompositeOperation = 'destination-in'
    snapshot.context.drawImage(matte, 0, 0, width, height)
    ctx.drawImage(snapshot.canvas, 0, 0)
  }

  return { canvas: output.canvas, capture, prepareOutput, render }
}

function safeClose(model) {
  try { model.close() } catch { /* Release the remaining camera resources even if the GPU context was lost. */ }
}

async function startLocalModel(backend, signal, deadline) {
  const setup = new AbortController()
  let canceled = false
  let currentFrame
  signal.throwIfAborted()
  const starting = loadForegroundModel(backend, setup.signal)
    .then(model => {
      if (canceled) safeClose(model)
      return model
    })
  try {
    const model = await withDeadline(starting, signal, deadline, 'The background model took too long to load')
    return {
      bitmapMasks: false,
      segment(frame, timeout = frameDeadline) {
        signal.throwIfAborted()
        currentFrame = Promise.resolve().then(() => model.segment(frame)).finally(() => { currentFrame = null })
        return withDeadline(currentFrame, signal, timeout, 'Background processing stopped responding')
      },
      close() {
        if (currentFrame) currentFrame.then(() => safeClose(model), () => safeClose(model))
        else safeClose(model)
      }
    }
  } catch (error) {
    canceled = true
    setup.abort(error)
    throw error
  }
}

async function startWorkerModel(backend, signal, deadline, { warmup, adaptive = false } = {}) {
  const worker = new Worker(new URL('./background-effects-worker.js', import.meta.url))
  let pending
  let failure
  worker.addEventListener('message', event => {
    if (!pending || signal.aborted) event.data.mask?.bitmap?.close()
    else if (event.data.error) pending.reject(effectError(event.data.code, event.data.error))
    else pending.resolve(event.data)
  })
  function workerFailed(message) {
    failure = new Error(message)
    pending?.reject(failure)
  }
  worker.addEventListener('error', event => {
    event.preventDefault()
    workerFailed(event.message || 'The background worker stopped')
  })
  worker.addEventListener('messageerror', () => workerFailed('The background worker response could not be read'))

  function exchange(message, transfer, deadline, reason) {
    signal.throwIfAborted()
    if (failure) throw failure
    const work = new Promise((resolve, reject) => {
      pending = { resolve, reject }
      worker.postMessage(message, transfer)
    })
    return withDeadline(work, signal, deadline, reason).finally(() => { pending = null })
  }

  try {
    const bitmapMasks = backend === 'longpipe-webgl' &&
      typeof OffscreenCanvas.prototype.transferToImageBitmap === 'function'
    await exchange({ backend, bitmapMasks, warmup, adaptive }, [], deadline, 'The background worker took too long to load')
    return {
      bitmapMasks,
      async segment(frame, timeout = frameDeadline) {
        const bitmap = await createImageBitmap(frame)
        try {
          const result = await exchange({ frame: bitmap }, [bitmap], timeout, 'The background worker stopped responding')
          return result.mask
        } finally {
          bitmap.close()
        }
      },
      close: () => worker.terminate()
    }
  } catch (error) {
    worker.terminate()
    throw error
  }
}

function hasCameraFrame(video) {
  return video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0
}

async function startCameraVideo(video, track, signal) {
  let poll
  const firstFrame = new Promise((resolve, reject) => {
    // Some browsers omit loadeddata on media streams or deliver it before playback resolves.
    function check() {
      if (video.error || track.readyState !== 'live') reject(new Error('The camera feed stopped'))
      else if (!track.muted && hasCameraFrame(video)) resolve()
      else poll = setTimeout(check, 40)
    }
    check()
  })
  try {
    await withDeadline(Promise.all([Promise.resolve().then(() => video.play()), firstFrame]),
      signal, cameraDeadline, 'No camera frame was received')
  } catch (error) {
    if (signal.aborted) throw signal.reason
    throw effectError('camera-frame', 'No camera frame was received', error)
  } finally {
    clearTimeout(poll)
  }
}

async function openImage(file, signal) {
  if (!file) return null
  if (!/^image\/(jpe?g|png|webp|avif|gif|bmp)$/i.test(file.type)) {
    throw effectError('image', 'Unsupported background image')
  }
  const url = URL.createObjectURL(file)
  const image = new Image()
  const loading = new Promise((resolve, reject) => {
    image.onload = resolve
    image.onerror = () => reject(new Error('The background image could not be decoded'))
    image.src = url
  })
  try {
    await withDeadline(loading, signal, cameraDeadline, 'The background image did not load')
    return image
  } catch (error) {
    if (signal.aborted) throw signal.reason
    throw effectError('image', 'The background image did not load', error)
  } finally {
    image.onload = null
    image.onerror = null
    URL.revokeObjectURL(url)
  }
}

/**
 * Capture a locally composited camera track. The input track belongs to the caller.
 * A requested effect never returns the input track, including while loading or after a failure.
 */
export async function createBackgroundEffect(sourceTrack, {
  mode, gpu = true, image, blurLevel, signal, onError, onBackend,
  renderer = preferredRenderer(mode), composite, fixedSize, canvasOnly = false,
} = {}) {
  if (mode !== 'blur' && mode !== 'replace') throw new Error('Unexpected background effect')
  if (sourceTrack?.kind !== 'video' || sourceTrack.readyState !== 'live') {
    throw effectError('camera-frame', 'No camera track is available')
  }
  if (typeof document === 'undefined' || typeof globalThis.HTMLCanvasElement?.prototype.captureStream !== 'function') {
    throw effectError('unavailable', 'This browser cannot capture the processed camera video')
  }
  signal?.throwIfAborted()

  // Pace segmentation itself. Limiting canvas capture alone still processes every source frame.
  const limits = backgroundLimits()
  // Only the final composite changes. Keep the model, worker and track alive.
  let strength = blurStrength[normalizeBlurLevel(blurLevel)]
  function setBlurLevel(level) {
    strength = blurStrength[normalizeBlurLevel(level)]
  }
  const maxOutputFrameRate = limits.frameRate
  const startupEnds = performance.now() + startupDeadline
  function startupRemaining(maximum) {
    const remaining = startupEnds - performance.now()
    if (remaining <= 0) throw effectError('model', 'Camera effects took too long to start')
    return Math.min(maximum, remaining)
  }

  const controller = new AbortController()
  const lifetime = controller.signal
  const video = document.createElement('video')
  video.defaultMuted = true
  video.muted = true
  video.playsInline = true
  video.tabIndex = -1
  video.setAttribute('aria-hidden', 'true')
  // Keep the internal video in the viewport for browsers that suspend hidden video elements.
  Object.assign(video.style, {
    position: 'fixed', top: '0', left: '0', width: '1px', height: '1px', opacity: '0', pointerEvents: 'none'
  })
  document.body.append(video)
  let adapter
  let background
  let outputTrack
  let compositor
  let scheduledFrame
  let scheduledTimer
  let frameSchedule
  let lastFrameAt = -Infinity
  const canScheduleVideoFrame = typeof video.requestVideoFrameCallback === 'function' &&
    typeof video.cancelVideoFrameCallback === 'function'

  // Keep camera capture on the current worker until its replacement has
  // compiled all shaders and finished a blank frame at the target size.
  let resolution = matteResolution(limits.mobile)
  let activeSize = fixedSize ?? resolution.size
  let standby
  let warming = false
  // The preview and controlled benchmarks can pin the network dimensions.
  let fixed = !!fixedSize || !!composite

  function capture() {
    return compositor.capture(video, adapter.backend, adapter.bitmapMasks, activeSize, adapter.fullFrame)
  }

  async function openComposite(backend, size, portrait, timeout) {
    const worker = await (composite || startCompositeWorker)({
      backend, mode, image: background, signal: lifetime, timeout, measure: !fixed,
      width: portrait ? size.h : size.w, height: portrait ? size.w : size.h,
    })
    return {
      backend: worker.backend, renderer: backend, fullFrame: true, close: worker.close,
      async segment(source, deadline) {
        const bitmap = await worker.render(source, strength, deadline)
        return { bitmap, fullFrame: true, gpuMs: worker.gpuMs }
      },
    }
  }

  async function considerResize(result, frameInterval) {
    if (!result.bitmap || fixed || warming || standby || document.hidden) return
    const { width, height } = compositor.canvas
    resolution.sample(result.gpuMs, width, height, frameInterval)
    const next = resolution.size
    if (next === activeSize) return
    const portrait = width < height
    const size = portrait ? { w: next.h, h: next.w } : next
    warming = true
    let replacement
    try {
      if (adapter.fullFrame) {
        replacement = await openComposite(adapter.renderer, next, portrait, frameDeadline)
        // First use compiles shaders at both model and output sizes. Keep
        // the existing stream active and never display this warmup frame.
        const blank = document.createElement('canvas')
        blank.width = width
        blank.height = height
        const warm = await replacement.segment(blank, frameDeadline)
        warm.bitmap.close()
      } else {
        replacement = await startWorkerModel('longpipe-webgl', lifetime, frameDeadline, { warmup: size, adaptive: true })
      }
      if (lifetime.aborted) safeClose(replacement)
      else standby = { replacement, portrait, next }
    } catch {
      if (replacement) safeClose(replacement)
      // A device without room for a second GPU context can keep the first.
      fixed = true
    } finally {
      warming = false
    }
  }

  function switchWhenReady() {
    if (!standby) return
    const { replacement, portrait, next } = standby
    standby = undefined
    if (portrait !== (video.videoWidth < video.videoHeight)) {
      safeClose(replacement)
      resolution = matteResolution(limits.mobile, activeSize)
      return
    }
    const previous = adapter
    adapter = replacement
    adapter.backend = previous.backend
    activeSize = next
    safeClose(previous)
  }

  function stop(reason) {
    if (lifetime.aborted) return
    controller.abort(reason)
    signal?.removeEventListener('abort', stopOnAbort)
    sourceTrack.removeEventListener('ended', sourceEnded)
    document.removeEventListener('visibilitychange', visibilityChanged)
    cancelScheduledFrame()
    outputTrack?.stop()
    if (standby) safeClose(standby.replacement)
    standby = undefined
    if (adapter) safeClose(adapter)
    adapter = undefined
    compositor = undefined
    video.pause()
    video.srcObject = null
    video.remove()
  }

  function fail(error) {
    if (lifetime.aborted) return
    stop(error)
    onError?.(error)
  }

  function stopOnAbort() {
    stop(signal.reason)
  }

  function sourceEnded() {
    const error = effectError('camera-frame', 'The camera stopped')
    if (outputTrack) fail(error)
    else stop(error)
  }

  function cancelScheduledFrame() {
    frameSchedule = undefined
    if (scheduledFrame !== undefined) video.cancelVideoFrameCallback(scheduledFrame)
    clearTimeout(scheduledTimer)
    scheduledFrame = undefined
    scheduledTimer = undefined
  }

  function visibilityChanged() {
    if (scheduledTimer === undefined) return
    cancelScheduledFrame()
    schedule()
  }

  function schedule() {
    if (lifetime.aborted) return
    const sourceFrameRate = Number(sourceTrack.getSettings().frameRate) || maxOutputFrameRate
    const frameInterval = 1000 / Math.max(1, Math.min(maxOutputFrameRate, sourceFrameRate))
    const nextFrame = now => {
      if (frameSchedule === nextFrame) void tick(now, frameInterval)
    }
    frameSchedule = nextFrame
    if (canScheduleVideoFrame && !document.hidden) scheduledFrame = video.requestVideoFrameCallback(nextFrame)
    // A browser may suspend presentation callbacks for this private video while still capturing frames.
    const delay = scheduledFrame === undefined ? frameInterval : Math.max(125, frameInterval * 2)
    scheduledTimer = setTimeout(() => nextFrame(performance.now()), delay)
  }

  async function tick(now, frameInterval) {
    cancelScheduledFrame()
    if (lifetime.aborted) return
    if (video.paused && !document.hidden && !sourceTrack.muted) {
      try {
        await withDeadline(video.play(), lifetime, cameraDeadline, 'Camera playback stopped')
      } catch (error) {
        fail(effectError('camera-frame', 'Camera playback stopped', error))
        return
      }
    }
    if (lifetime.aborted) return
    if (now - lastFrameAt < frameInterval - 3 || !hasCameraFrame(video) || sourceTrack.muted) {
      schedule()
      return
    }
    // Browser video callbacks land on display refreshes. Allow a late one
    // to recover up to half a frame, without running a queue of stale frames.
    lastFrameAt = !(adapter.fullFrame || fixedSize) || now - lastFrameAt > 2 * frameInterval ? now
      : Math.max(now - frameInterval / 2, lastFrameAt + frameInterval)
    let result
    try {
      switchWhenReady()
      result = await adapter.segment(capture())
      if (!lifetime.aborted) {
        compositor.render(result, strength)
        if (Number.isFinite(result.gpuMs)) void considerResize(result, frameInterval)
      }
    } catch (error) {
      fail(effectError('processing', 'The background effect stopped processing frames', error))
    } finally {
      result?.bitmap?.close()
      schedule()
    }
  }

  signal?.addEventListener('abort', stopOnAbort, { once: true })
  sourceTrack.addEventListener('ended', sourceEnded, { once: true })
  document.addEventListener('visibilitychange', visibilityChanged)
  let firstMask
  try {
    video.srcObject = new MediaStream([sourceTrack])
    const [, loadedImage] = await Promise.all([
      startCameraVideo(video, sourceTrack, lifetime),
      openImage(mode === 'replace' ? image : null, lifetime)
    ])
    background = loadedImage
    compositor = makeCompositor(mode, background, limits)
    const canUseWorker = typeof Worker === 'function' && typeof OffscreenCanvas === 'function' &&
      typeof createImageBitmap === 'function'
    const fullFrame = canUseWorker && typeof OffscreenCanvas.prototype.transferToImageBitmap === 'function'
    if (composite || (gpu && !canvasOnly && fullFrame)) {
      const order = renderer === 'webgpu' ? ['webgpu', 'webgl'] : ['webgl', 'webgpu']
      for (const backend of order) {
        if (!composite && backend === 'webgpu' && !globalThis.navigator?.gpu) continue
        try {
          lifetime.throwIfAborted()
          adapter = await openComposite(backend, activeSize, video.videoWidth < video.videoHeight,
            startupRemaining(composite ? modelDeadline : 10000))
          lifetime.throwIfAborted()
          firstMask = await adapter.segment(capture(), startupRemaining(frameDeadline))
          lifetime.throwIfAborted()
          break
        } catch (error) {
          firstMask?.bitmap?.close()
          firstMask = undefined
          if (adapter) safeClose(adapter)
          adapter = undefined
          lifetime.throwIfAborted()
          // Explicit benchmark choices must never silently measure a fallback.
          if (composite) throw error
        }
      }
    }
    const backends = adapter ? [] : gpu ? ['longpipe-webgl', 'mediapipe-gpu', 'mediapipe-cpu'] : ['mediapipe-cpu']
    // Keep the lighter, single-context limits for legacy mobile renderers.
    if (!adapter && limits.mobile) fixed = true
    const factories = canUseWorker ? [startWorkerModel, startLocalModel] : [startLocalModel]
    let lastError
    for (const backend of backends) {
      const fastBlur = backend === 'longpipe-webgl' && mode === 'blur'
      for (const makeAdapter of factories) {
        // With a full GPU readback, MediaPipe is faster for blur. Keep the
        // existing Longpipe fallback for replacement on these devices.
        if (fastBlur && (makeAdapter !== startWorkerModel ||
            typeof OffscreenCanvas.prototype.transferToImageBitmap !== 'function')) continue
        const deadline = startupRemaining(modelDeadline)
        try {
          lifetime.throwIfAborted()
          adapter = await makeAdapter(backend, lifetime, deadline, { adaptive: !limits.mobile })
          lifetime.throwIfAborted()
          adapter.backend = backend
          firstMask = await adapter.segment(capture(), startupRemaining(frameDeadline))
          validateMask(firstMask)
          if (fastBlur && !firstMask.bitmap) throw new Error('Fast mask transfer is unavailable')
          lifetime.throwIfAborted()
          break
        } catch (error) {
          firstMask?.bitmap?.close()
          firstMask = undefined
          if (adapter) safeClose(adapter)
          adapter = undefined
          lifetime.throwIfAborted()
          lastError = error
        }
      }
      if (adapter) break
    }
    if (!adapter) throw effectError(lastError?.code || 'model', 'The background model did not start', lastError)
    compositor.prepareOutput()
    try {
      // Keep the track's ceiling independent of the current camera frame rate so quality can change mid-call.
      outputTrack = compositor.canvas.captureStream(maxOutputFrameRate).getVideoTracks()[0]
    } catch (error) {
      throw effectError('unavailable', 'This browser cannot capture the processed camera video', error)
    }
    if (!outputTrack || outputTrack.readyState !== 'live') {
      throw effectError('unavailable', 'The processed camera track is unavailable')
    }
    compositor.render(firstMask, strength)
    outputTrack.requestFrame?.()
    const backend = !adapter.fullFrame && adapter.backend === 'longpipe-webgl' ? 'longpipe-canvas' : adapter.backend
    onBackend?.(backend)
    lifetime.throwIfAborted()
    schedule()
    return { track: outputTrack, stop, backend, setBlurLevel }
  } catch (error) {
    stop(error)
    throw error?.code ? error : effectError('processing', 'The background effect could not start', error)
  } finally {
    firstMask?.bitmap?.close()
  }
}
