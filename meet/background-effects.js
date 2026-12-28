import { backgroundLimits } from './mobile.js'
import { blurStrength, normalizeBlurLevel } from './background-settings.js'
import { effectResolution, matteResolution, matteLimit } from './background-models.js'
import { startCompositeWorker } from './longpipe-effects.js'
import { detectBackgroundSupport, preferredRenderer } from './longpipe-selection.js'

const modelDeadline = 30_000
const frameDeadline = 5_000
const cameraDeadline = 10_000
const startupDeadline = 40_000

// Some 30 fps sources deliver a string of 30 ms frames followed by a
// 46 ms gap. Smooth only that uneven cadence. Keep one processed frame
// at most, with no drift after a late timer or a pause in capture.
export function cameraPacer() {
  const period = 1000 / 30
  let last, start, due, count = 0, early = 0, late = 0, enabled = false
  return (sample, ready) => {
    const gap = sample - last
    last = sample
    if (!(gap >= 20 && gap <= 55)) {
      start = sample
      count = early = late = 0
      enabled = false
    } else {
      if (gap < 32) early++
      if (gap > 38) late++
      if (++count === 30) {
        enabled = early >= 5 && late >= 2 && Math.abs(sample - start - 1000) < 40
        start = sample
        count = early = late = 0
      }
    }
    due = enabled ? Math.max(ready, Math.min(due + period, ready + 12)) : ready
    return due - ready
  }
}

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

export function outputSize(width, height, shortEdge) {
  const longEdge = shortEdge * 16 / 9
  const scale = Math.min(1, shortEdge / Math.min(width, height), longEdge / Math.max(width, height))
  return {
    width: Math.max(2, Math.floor(width * scale / 2) * 2),
    height: Math.max(2, Math.floor(height * scale / 2) * 2)
  }
}

function cameraFrames() {
  const snapshot = makeCanvas()
  const canvas = document.createElement('canvas')
  const swap = typeof globalThis.ImageBitmapRenderingContext === 'function' && canvas.getContext('bitmaprenderer')
  const output = swap ? { canvas } : makeCanvas()
  return {
    canvas: output.canvas,
    manual: !!swap && typeof globalThis.CanvasCaptureMediaStreamTrack?.prototype.requestFrame === 'function',
    capture(video, limit) {
      const { width, height } = outputSize(video.videoWidth, video.videoHeight, limit)
      resize(snapshot.canvas, width, height)
      snapshot.context.globalCompositeOperation = 'copy'
      snapshot.context.drawImage(video, 0, 0, width, height)
      return snapshot.canvas
    },
    releaseSnapshot() {
      // The processor transfers VideoFrames directly. Discard the private
      // startup copy. capture() resizes it again if the reader fails.
      resize(snapshot.canvas, 0, 0)
    },
    present(bitmap) {
      resize(output.canvas, bitmap.width, bitmap.height)
      if (swap) return swap.transferFromImageBitmap(bitmap)
      output.context.globalCompositeOperation = 'copy'
      output.context.drawImage(bitmap, 0, 0)
    },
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
  mode, image, blurLevel, signal, onError, onBackend, onMaskChange, outputHeight, detail = 'auto', denoise = false,
  renderer, excludeRenderer, strictRenderer = false, fixedSize, autoContrast = false, whiteBalance = false,
  viewHeight = Infinity, onOutputResize,
} = {}) {
  const imageOnly = mode === 'off' && (denoise || autoContrast || whiteBalance)
  if (!imageOnly && mode !== 'blur' && mode !== 'replace') throw new Error('Unexpected background effect')
  if (sourceTrack?.kind !== 'video' || sourceTrack.readyState !== 'live') {
    throw effectError('camera-frame', 'No camera track is available')
  }
  if (typeof document === 'undefined' || typeof globalThis.HTMLCanvasElement?.prototype.captureStream !== 'function') {
    throw effectError('unavailable', 'This browser cannot capture the processed camera video')
  }
  signal?.throwIfAborted()
  const support = await detectBackgroundSupport()
  signal?.throwIfAborted()
  renderer ??= preferredRenderer(mode, support)
  const order = renderer === 'webgpu' ? ['webgpu', 'webgl'] : ['webgl', 'webgpu']
  const available = order.filter(name => support[name] && name !== excludeRenderer &&
    (!strictRenderer || name === renderer))
  if (!available.length) throw effectError('unavailable', 'No supported GPU renderer is available')

  // Pace segmentation itself. Limiting canvas capture alone still processes every source frame.
  const limits = backgroundLimits(720, imageOnly)
  const output = effectResolution(limits.height, outputHeight)
  // Only the final composite changes. Keep the model, worker and track alive.
  let strength = blurStrength[normalizeBlurLevel(blurLevel)]
  function setBlurLevel(level) {
    strength = blurStrength[normalizeBlurLevel(level)]
  }
  let previewOnly = false, idlePreview = false
  let refreshAt = -Infinity
  const frameCeiling = () => Math.min(idlePreview ? 5 : viewHeight <= 240 ? 10 : viewHeight <= 480 ? 15 : 30, limits.frameRate)
  function setPreviewOnly(value) {
    if (previewOnly === value) return
    previewOnly = value
    if (document.hidden) visibilityChanged()
  }
  const outputLimit = () => Math.min(viewHeight, output.height)
  function setViewHeight(value) {
    viewHeight = value
    output.restartDelivery()
    resolution.restartDelivery()
  }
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
  let worker, engine
  let reader
  let background
  let outputTrack
  // Local progress only. Never read pixels or retain a frame for diagnostics.
  const progress = { submitted: 0, presented: 0 }
  let frames
  let scheduledFrame
  let scheduledTimer
  let frameSchedule
  let lastFrameAt = -Infinity
  const canScheduleVideoFrame = typeof video.requestVideoFrameCallback === 'function' &&
    typeof video.cancelVideoFrameCallback === 'function'

  // Keep camera capture on the current worker until its replacement has
  // compiled all shaders and finished a blank frame at the target size.
  const packedXL = !imageOnly && detail === 'xl-webgpu' && !!support.packedXL && !limits.mobile
  const adaptive = size => matteResolution(limits.mobile, size, packedXL && engine === 'webgpu')
  let resolution = adaptive()
  let activeSize = fixedSize ?? resolution.size
  let standby
  let warming = false
  let supportedWidth = 1280
  // The preview and controlled benchmarks can pin the network dimensions.
  let fixed = !!fixedSize || imageOnly

  function openRenderer(backend, size, portrait, timeout) {
    return startCompositeWorker({
      backend, mode, image: background, signal: lifetime, timeout, measure: !fixed, denoise, autoContrast, whiteBalance,
      learned: !limits.mobile && detail !== 'light',
      width: portrait ? size.h : size.w, height: portrait ? size.w : size.h,
    })
  }

  function limit() {
    const selected = detail === 'xl-webgpu' && !packedXL ? 'auto' : detail
    // A temporary drop from 1080p to 720p needs headroom to recover.
    // Avoid compiling a more expensive 640 mask during that interval.
    // Choosing 720p directly still enables the larger mask.
    const height = engine === 'webgpu' && selected === 'auto' ? output.targetHeight : output.height
    return Math.min(supportedWidth, matteLimit(limits.mobile, engine, height, selected, support.packedXL))
  }

  async function considerResize(ms, frameInterval) {
    if (fixed || warming || standby || document.hidden) return
    const { width, height } = frames.canvas
    resolution.sample(ms, width, height, frameInterval, limit(), worker.packed)
    const next = resolution.size
    if (next === activeSize) return
    if (packedXL && engine === 'webgpu' && activeSize.w === 1024 && next.w < 1024 &&
        output.height === 1080 && supportedWidth >= 1024) {
      // For an explicit XL request, try keeping the current graph at 720p
      // before paying for another compilation and losing edge detail.
      const smaller = outputSize(width, height, limits.height)
      if (Math.max(smaller.width, smaller.height) >= activeSize.w && Math.min(smaller.width, smaller.height) >= activeSize.h) {
        output.preferDetail()
        resolution = adaptive(activeSize)
        return
      }
    }
    const portrait = width < height
    warming = true
    let replacement
    try {
      replacement = await openRenderer(engine, next, portrait, next.w >= 1024 ? modelDeadline : frameDeadline)
      // Compile at both model and output sizes. Never publish the warmup frame.
      const blank = document.createElement('canvas')
      blank.width = width
      blank.height = height
      const warm = await replacement.render(blank, strength, frameDeadline, true, undefined, { warmup: true })
      warm.close()
      if (lifetime.aborted) replacement.close()
      else standby = { replacement, portrait, next }
    } catch {
      replacement?.close()
      // A missing optional model must leave the current protection in place.
      // Stop retrying it for this effect, but preserve lower quality changes.
      resolution = adaptive(activeSize)
      if (packedXL && engine === 'webgpu' && next.w >= 1024) {
        // Both grids need the same optional download. Keep a working 1024
        // graph after a failed upgrade. If 1024 itself fails, try Small.
        supportedWidth = next.w === 1280 && activeSize.w === 1024 ? 1024 : 512
      } else if (next.w <= activeSize.w) fixed = true
      else supportedWidth = next.w === 1280 ? 1024 : next.w === 1024 ? 640 : next.w === 640 ? 512 : activeSize.w
    } finally {
      warming = false
    }
  }

  function switchWhenReady(width, height) {
    if (!standby) return
    const { replacement, portrait, next } = standby
    standby = undefined
    const tooSmall = Math.max(width, height) < next.w || Math.min(width, height) < next.h
    if (portrait !== (width < height) || next.w > limit() || (next.w > activeSize.w && tooSmall)) {
      replacement.close()
      resolution = adaptive(activeSize)
      return
    }
    worker.close()
    worker = replacement
    activeSize = next
  }

  function closeReader() {
    if (!reader) return
    const active = reader
    reader = undefined
    void active.cancel().catch(() => {}).finally(() => active.releaseLock())
  }

  function stop(reason) {
    if (lifetime.aborted) return
    controller.abort(reason)
    signal?.removeEventListener('abort', stopOnAbort)
    sourceTrack.removeEventListener('ended', sourceEnded)
    document.removeEventListener('visibilitychange', visibilityChanged)
    cancelScheduledFrame()
    closeReader()
    outputTrack?.stop()
    standby?.replacement.close()
    standby = undefined
    worker?.close()
    worker = undefined
    frames = undefined
    background = undefined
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
    // Keep the protected preview warm without processing every camera
    // frame while nobody can see it. Never slow a live outgoing stream.
    const idle = previewOnly && document.hidden
    if (idlePreview !== idle) {
      idlePreview = idle
      refreshAt = -Infinity
      output.restartDelivery()
      resolution.restartDelivery()
    }
    if (scheduledTimer === undefined) return
    cancelScheduledFrame()
    schedule()
  }

  function interval() {
    const ceiling = frameCeiling()
    const sourceFrameRate = Number(sourceTrack.getSettings().frameRate) || ceiling
    return 1000 / Math.max(1, Math.min(ceiling, sourceFrameRate))
  }

  function schedule() {
    if (lifetime.aborted) return
    const frameInterval = interval()
    const nextFrame = now => {
      if (frameSchedule === nextFrame) void tick(now, frameInterval)
    }
    frameSchedule = nextFrame
    if (canScheduleVideoFrame && !document.hidden) scheduledFrame = video.requestVideoFrameCallback(nextFrame)
    // A browser may suspend presentation callbacks for this private video while still capturing frames.
    const delay = scheduledFrame === undefined ? frameInterval : Math.max(125, frameInterval * 2)
    scheduledTimer = setTimeout(() => nextFrame(performance.now()), delay)
  }

  let presentedSize = activeSize, wasPortrait, measuredHeight = output.height
  function prepareSize(result) {
    if (lifetime.aborted || !onOutputResize ||
        (frames.canvas.width === result.width && frames.canvas.height === result.height)) return
    return onOutputResize(result.width, result.height)
  }

  function present(result, frameInterval) {
    frames.present(result)
    if (frames.manual) outputTrack.requestFrame()
    progress.presented++
    if (presentedSize !== activeSize) {
      presentedSize = activeSize
      onMaskChange?.(activeSize.w)
    }
    if (!document.hidden) {
      const portrait = frames.canvas.width < frames.canvas.height
      const compiling = warming || !!standby
      if (packedXL && engine === 'webgpu' && (compiling || portrait !== wasPortrait)) {
        // This cost belongs to a one-time graph build, including rotation.
        // Network and encoder pressure still apply throughout the switch.
        output.restartDelivery()
        resolution.restartDelivery()
      } else {
        // A fast small mask does not show that XL has recovered. After
        // overload let the requested model recover at 720p before spending
        // the same headroom on 1080p. Keep other renderers independent.
        const waitingForXL = packedXL && engine === 'webgpu' && !fixed && supportedWidth >= 1024 &&
          activeSize.w < 1024 && Math.max(frames.canvas.width, frames.canvas.height) >= 1024 &&
          Math.min(frames.canvas.width, frames.canvas.height) >= 640
        output.frame(frameInterval, performance.now(), !waitingForXL)
        // Give the current mask a chance at the new output resolution
        // before changing both the output and the model for one slowdown.
        if (packedXL && output.height !== measuredHeight) resolution.restartDelivery()
        if (!fixed && !compiling) resolution.frame(frameInterval)
      }
      wasPortrait = portrait
      measuredHeight = output.height
    }
    if (Number.isFinite(worker.gpuMs)) void considerResize(worker.gpuMs, frameInterval)
  }

  // Keep the same processed canvas track through every change of input path.
  // If direct reads or transfers fail, retry using the video element, which
  // still sends every image through the GPU effect before presentation.
  async function resumeVideo(reopen) {
    closeReader()
    if (lifetime.aborted) return
    lastFrameAt = -Infinity
    video.srcObject = new MediaStream([sourceTrack])
    await startCameraVideo(video, sourceTrack, lifetime)
    lifetime.throwIfAborted()
    if (reopen) {
      worker.close()
      worker = await openRenderer(engine, activeSize, video.videoWidth < video.videoHeight, frameDeadline)
    }
    schedule()
  }

  async function pump() {
    const pace = imageOnly && denoise && !limits.mobile && frames.manual ? cameraPacer() : null
    let frameInterval
    while (!lifetime.aborted) {
      let frame, result, rendering = false
      try {
        const next = await withDeadline(reader.read(), lifetime, frameDeadline, 'Camera reader stalled')
        frame = next.value
        if (lifetime.aborted) return
        if (next.done || !frame) throw new Error('Camera reader stopped')
        const now = frame.timestamp / 1000
        // Direct capture follows the source. Only the adaptive controller
        // needs its reported rate. Keep the per-frame ceiling independent.
        if (frameInterval === undefined || now >= refreshAt || now < lastFrameAt) {
          frameInterval = interval()
          refreshAt = now + 500
        }
        if (sourceTrack.muted || !frame.displayWidth || !frame.displayHeight) continue
        // A direct reader already follows capture cadence. A camera reduced
        // from 30 to 24 fps can legitimately alternate 33 and 67 ms gaps.
        // Enforce only the effect ceiling here. Keep the actual source rate
        // for delivery and adaptive quality measurements.
        const minimum = 1000 / frameCeiling()
        if (now >= lastFrameAt && now - lastFrameAt < minimum - 3) continue
        lastFrameAt = now < lastFrameAt ? now : Math.min(now, lastFrameAt + minimum)
        lastFrameAt = Math.max(now - minimum / 2, lastFrameAt)
        const size = outputSize(frame.displayWidth, frame.displayHeight, outputLimit())
        switchWhenReady(size.width, size.height)
        rendering = true
        progress.submitted++
        result = await worker.render(frame, strength, frameDeadline, true, size)
        if (pace && !document.hidden && frameInterval < 34 && Math.min(size.width, size.height) >= 1080) {
          const wait = pace(now, performance.now())
          if (wait > 1) await new Promise(resolve => setTimeout(resolve, wait))
        }
        const resizeReady = prepareSize(result)
        if (resizeReady) await resizeReady
        if (sourceTrack.muted) continue
        rendering = false
        if (!lifetime.aborted) present(result, frameInterval)
      } catch (error) {
        if (lifetime.aborted) return
        if (result) throw error
        return resumeVideo(rendering)
      } finally {
        frame?.close()
        result?.close()
      }
    }
  }

  function startReading() {
    if (typeof globalThis.MediaStreamTrackProcessor === 'function' && typeof globalThis.VideoFrame === 'function') {
      try {
        const processor = new MediaStreamTrackProcessor({ track: sourceTrack, maxBufferSize: 1 })
        reader = processor.readable.getReader()
      } catch { /* Some browsers expose the API only for certain sources. */ }
    }
    if (!reader) return schedule()
    frames.releaseSnapshot()
    video.pause()
    video.srcObject = null
    void pump().catch(error => fail(effectError('processing', 'The background effect stopped', error)))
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
    lastFrameAt = now - lastFrameAt > 2 * frameInterval ? now
      : Math.max(now - frameInterval / 2, lastFrameAt + frameInterval)
    let result
    try {
      switchWhenReady(video.videoWidth, video.videoHeight)
      progress.submitted++
      result = await worker.render(frames.capture(video, outputLimit()), strength)
      const resizeReady = prepareSize(result)
      if (resizeReady) await resizeReady
      if (!lifetime.aborted && !sourceTrack.muted) present(result, frameInterval)
    } catch (error) {
      fail(effectError('processing', 'The background effect stopped processing frames', error))
    } finally {
      result?.close()
      schedule()
    }
  }

  signal?.addEventListener('abort', stopOnAbort, { once: true })
  sourceTrack.addEventListener('ended', sourceEnded, { once: true })
  document.addEventListener('visibilitychange', visibilityChanged)
  let firstFrame
  try {
    video.srcObject = new MediaStream([sourceTrack])
    // Color and grain do not need a segmentation model or a background
    // image. Start the first renderer while the camera is producing its
    // first frame. The worker checks orientation again on every frame.
    const timeout = available.length > 1 ? 12000 : modelDeadline
    let opening
    if (imageOnly) {
      const size = sourceTrack.getSettings()
      opening = openRenderer(available[0], activeSize, size.width < size.height, startupRemaining(timeout))
      // The first frame can take longer than a failed worker startup.
      // Observe the failure now and use the ordinary fallback loop below.
      opening.catch(() => {})
    }
    const [, loadedImage] = await Promise.all([
      startCameraVideo(video, sourceTrack, lifetime),
      openImage(mode === 'replace' ? image : null, lifetime)
    ])
    background = loadedImage
    lifetime.throwIfAborted()
    frames = cameraFrames()
    let lastError
    for (const backend of available) {
      try {
        worker = await (opening ?? openRenderer(backend, activeSize, video.videoWidth < video.videoHeight, startupRemaining(timeout)))
        lifetime.throwIfAborted()
        firstFrame = await worker.render(frames.capture(video, outputLimit()), strength, startupRemaining(frameDeadline))
        lifetime.throwIfAborted()
        engine = backend
        if (packedXL) resolution = adaptive(activeSize)
        break
      } catch (error) {
        opening = undefined
        lastError = effectError(worker ? 'processing' : 'model', 'The GPU effect could not start', error)
        worker?.close()
        worker = undefined
        lifetime.throwIfAborted()
      }
    }
    if (!worker) throw lastError
    resize(frames.canvas, firstFrame.width, firstFrame.height)
    try {
      // Keep the track's ceiling independent of the current camera frame rate so quality can change mid-call.
      outputTrack = frames.canvas.captureStream(frames.manual ? 0 : limits.frameRate).getVideoTracks()[0]
    } catch (error) {
      throw effectError('unavailable', 'This browser cannot capture the processed camera video', error)
    }
    if (!outputTrack || outputTrack.readyState !== 'live') {
      throw effectError('unavailable', 'The processed camera track is unavailable')
    }
    frames.present(firstFrame)
    outputTrack.requestFrame?.()
    const { backend } = worker
    onBackend?.(backend)
    lifetime.throwIfAborted()
    startReading()
    return { track: outputTrack, stop, backend, setBlurLevel, setViewHeight, setPreviewOnly, progress,
      setOutputHeight: output.setHeight, samplePressure: output.samplePressure,
      get maskWidth() { return activeSize.w } }
  } catch (error) {
    stop(error)
    throw error?.code ? error : effectError('processing', 'The background effect could not start', error)
  } finally {
    firstFrame?.close()
  }
}
