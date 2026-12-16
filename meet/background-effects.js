import { backgroundLimits } from './mobile.js'
import { blurStrength, normalizeBlurLevel } from './background-settings.js'
import { matteResolution } from './background-models.js'
import { startCompositeWorker } from './longpipe-effects.js'
import { detectBackgroundSupport, preferredRenderer } from './longpipe-selection.js'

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
  const output = makeCanvas()
  return {
    canvas: output.canvas,
    capture(video, limit) {
      const { width, height } = outputSize(video.videoWidth, video.videoHeight, limit)
      resize(snapshot.canvas, width, height)
      snapshot.context.globalCompositeOperation = 'copy'
      snapshot.context.drawImage(video, 0, 0, width, height)
      return snapshot.canvas
    },
    present(bitmap) {
      resize(output.canvas, bitmap.width, bitmap.height)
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
  mode, image, blurLevel, signal, onError, onBackend,
  renderer = preferredRenderer(mode), excludeRenderer, strictRenderer = false, fixedSize,
} = {}) {
  if (mode !== 'blur' && mode !== 'replace') throw new Error('Unexpected background effect')
  if (sourceTrack?.kind !== 'video' || sourceTrack.readyState !== 'live') {
    throw effectError('camera-frame', 'No camera track is available')
  }
  if (typeof document === 'undefined' || typeof globalThis.HTMLCanvasElement?.prototype.captureStream !== 'function') {
    throw effectError('unavailable', 'This browser cannot capture the processed camera video')
  }
  signal?.throwIfAborted()
  const support = await detectBackgroundSupport()
  signal?.throwIfAborted()
  const order = renderer === 'webgpu' ? ['webgpu', 'webgl'] : ['webgl', 'webgpu']
  const available = order.filter(name => support[name] && name !== excludeRenderer &&
    (!strictRenderer || name === renderer))
  if (!available.length) throw effectError('unavailable', 'No supported GPU renderer is available')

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
  let worker, engine
  let background
  let outputTrack
  let frames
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
  let fixed = !!fixedSize

  function openRenderer(backend, size, portrait, timeout) {
    return startCompositeWorker({
      backend, mode, image: background, signal: lifetime, timeout, measure: !fixed,
      width: portrait ? size.h : size.w, height: portrait ? size.w : size.h,
    })
  }

  async function considerResize(ms, frameInterval) {
    if (fixed || warming || standby || document.hidden) return
    const { width, height } = frames.canvas
    resolution.sample(ms, width, height, frameInterval)
    const next = resolution.size
    if (next === activeSize) return
    const portrait = width < height
    warming = true
    let replacement
    try {
      replacement = await openRenderer(engine, next, portrait, frameDeadline)
      // Compile at both model and output sizes. Never publish the warmup frame.
      const blank = document.createElement('canvas')
      blank.width = width
      blank.height = height
      const warm = await replacement.render(blank, strength, frameDeadline)
      warm.close()
      if (lifetime.aborted) replacement.close()
      else standby = { replacement, portrait, next }
    } catch {
      replacement?.close()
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
      replacement.close()
      resolution = matteResolution(limits.mobile, activeSize)
      return
    }
    worker.close()
    worker = replacement
    activeSize = next
  }

  function stop(reason) {
    if (lifetime.aborted) return
    controller.abort(reason)
    signal?.removeEventListener('abort', stopOnAbort)
    sourceTrack.removeEventListener('ended', sourceEnded)
    document.removeEventListener('visibilitychange', visibilityChanged)
    cancelScheduledFrame()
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
    lastFrameAt = now - lastFrameAt > 2 * frameInterval ? now
      : Math.max(now - frameInterval / 2, lastFrameAt + frameInterval)
    let result
    try {
      switchWhenReady()
      result = await worker.render(frames.capture(video, limits.height), strength)
      if (!lifetime.aborted) {
        frames.present(result)
        if (Number.isFinite(worker.gpuMs)) void considerResize(worker.gpuMs, frameInterval)
      }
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
        const timeout = available.length > 1 ? 12000 : modelDeadline
        worker = await openRenderer(backend, activeSize, video.videoWidth < video.videoHeight, startupRemaining(timeout))
        lifetime.throwIfAborted()
        firstFrame = await worker.render(frames.capture(video, limits.height), strength, startupRemaining(frameDeadline))
        lifetime.throwIfAborted()
        engine = backend
        break
      } catch (error) {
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
      outputTrack = frames.canvas.captureStream(maxOutputFrameRate).getVideoTracks()[0]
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
    schedule()
    return { track: outputTrack, stop, backend, setBlurLevel }
  } catch (error) {
    stop(error)
    throw error?.code ? error : effectError('processing', 'The background effect could not start', error)
  } finally {
    firstFrame?.close()
  }
}
