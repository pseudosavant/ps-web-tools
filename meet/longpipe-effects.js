// The compositor receives only a borrowed source. Camera capture and the
// outgoing track stay on the page, so a failed worker cannot expose raw video.
export async function startCompositeWorker({
  backend, mode, image, width, height, signal, timeout = 30000, measure = false, benchmark = false, learned = false, denoise = false,
  autoContrast = false, whiteBalance = false, temporalDenoise = false,
}) {
  signal.throwIfAborted()
  const imageOnly = mode === 'off' && (denoise || autoContrast || whiteBalance)
  if (!['webgl', 'webgpu'].includes(backend) || (!imageOnly && !['blur', 'replace'].includes(mode))) {
    throw new Error('Unsupported GPU effect')
  }
  const worker = new Worker(new URL('./longpipe-worker.js', import.meta.url), { type: 'module' })
  let pending
  let failure
  let gpuMs
  let busy = false

  function close(reason) {
    if (failure) return
    failure = reason || new Error('Background worker stopped')
    signal.removeEventListener('abort', abort)
    worker.terminate()
    pending?.reject(failure)
    pending = null
  }
  const abort = () => close(signal.reason)
  signal.addEventListener('abort', abort, { once: true })
  worker.addEventListener('error', event => {
    event.preventDefault()
    close(new Error(event.message || 'Background worker failed'))
  })
  worker.addEventListener('messageerror', () => close(new Error('Could not transfer background frame')))
  worker.addEventListener('message', ({ data }) => {
    if (!pending) { data.output?.close(); return }
    const { output } = data
    const valid = pending.startup ? data.ready && !output :
      output?.width && output.height && output.width === pending.width && output.height === pending.height
    if (data.error || !valid) {
      output?.close()
      close(new Error(data.error || 'Invalid background frame'))
      return
    }
    if ((measure || benchmark) && Number.isFinite(data.gpuMs) && data.gpuMs >= 0) gpuMs = data.gpuMs
    pending.resolve(output)
    pending = null
  })

  // One deadline covers creating the bitmap as well as the worker round trip.
  // A late browser conversion still owns a bitmap that needs to be released.
  function exchange(message, source, deadline) {
    if (failure) throw failure
    const timer = setTimeout(() => close(new Error('GPU worker timed out')), deadline)
    return new Promise((resolve, reject) => {
      const startup = !!message.backend
      pending = { resolve, reject, startup }
      if (!source && startup) return worker.postMessage(message)
      if (!startup && message.size) {
        // Transfer ownership directly. The caller closes any frame left behind
        // if the browser cannot transfer this type of camera frame.
        pending.width = message.size.width
        pending.height = message.size.height
        return worker.postMessage({ ...message, frame: source }, [source])
      }
      Promise.resolve(createImageBitmap(source)).then(bitmap => {
        try {
          if (failure) return
          pending.width = bitmap.width
          pending.height = bitmap.height
          message[startup ? 'background' : 'frame'] = bitmap
          worker.postMessage(message, [bitmap])
        } finally {
          bitmap.close()
        }
      }).catch(reject)
    }).finally(() => clearTimeout(timer))
  }

  // Benchmarks can defer completion until the last frame of a burst of up to
  // eight frames. The final gpuMs covers the entire burst, including transfers.
  async function render(source, strength, deadline = 5000, finishBatch = true, size, { warmup = false } = {}) {
    if (failure) throw failure
    if (busy) throw new Error('Previous frame is still processing')
    busy = true
    gpuMs = undefined
    try {
      const output = await exchange({ strength, finishBatch, size, warmup }, source, deadline)
      if (failure) {
        output.close()
        throw failure
      }
      return output
    } catch (error) {
      close(error)
      throw error
    } finally {
      busy = false
    }
  }

  try {
    if (mode === 'replace' && !image) {
      image = document.createElement('canvas')
      image.width = width
      image.height = height
      const ctx = image.getContext('2d')
      const gradient = ctx.createLinearGradient(0, 0, width, height)
      gradient.addColorStop(0, '#23354b')
      gradient.addColorStop(1, '#647b94')
      ctx.fillStyle = gradient
      ctx.fillRect(0, 0, width, height)
    }
    await exchange({ backend, mode, width, height, measure, benchmark, learned, denoise, autoContrast, whiteBalance,
      temporalDenoise: imageOnly && backend === 'webgpu' && denoise && temporalDenoise === true },
      mode === 'replace' ? image : null, timeout)
    if (failure) throw failure
    return { backend: 'longpipe-' + backend, render, close, get gpuMs() { return gpuMs } }
  } catch (error) {
    close(error)
    throw error
  }
}
