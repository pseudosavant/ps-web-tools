// The compositor receives only a borrowed source. Camera capture and the
// outgoing track stay on the page, so a failed worker cannot expose raw video.
export async function startCompositeWorker({ backend, mode, image, width, height, signal, timeout = 30000 }) {
  signal.throwIfAborted()
  if (!['webgl', 'webgpu'].includes(backend) || !['blur', 'replace'].includes(mode)) {
    throw new Error('Unsupported GPU effect')
  }
  const worker = new Worker(new URL('./longpipe-worker.js', import.meta.url), { type: 'module' })
  let pending
  let failure
  let busy = false

  function close(reason = new Error('Background worker stopped')) {
    if (failure) return
    failure = reason
    signal.removeEventListener('abort', abort)
    worker.terminate()
    pending?.reject(reason)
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
    if (data.error || (!data.ready && !data.output)) {
      close(new Error(data.error || 'Empty GPU worker response'))
      return
    }
    pending.resolve(data.output)
    pending = null
  })

  function exchange(message, transfers, deadline) {
    if (failure) throw failure
    const timer = setTimeout(() => close(new Error('GPU worker timed out')), deadline)
    return new Promise((resolve, reject) => {
      pending = { resolve, reject }
      worker.postMessage(message, transfers)
    }).finally(() => clearTimeout(timer))
  }

  async function render(source, strength, deadline = 5000) {
    if (failure) throw failure
    if (busy) throw new Error('Previous frame is still processing')
    busy = true
    let frame
    try {
      frame = await createImageBitmap(source)
      const { width, height } = frame
      const output = await exchange({ frame, strength }, [frame], deadline)
      if (!output || output.width !== width || output.height !== height || !width || !height) {
        output?.close?.()
        throw new Error('Invalid background frame')
      }
      return output
    } catch (error) {
      close(error)
      throw error
    } finally {
      frame?.close()
      busy = false
    }
  }

  let background
  try {
    if (mode === 'replace') {
      if (!image) {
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
      background = await createImageBitmap(image)
    }
    await exchange({ backend, mode, width, height, background }, background ? [background] : [], timeout)
    return { backend: 'longpipe-' + backend, render, close }
  } catch (error) {
    close(error)
    throw error
  } finally {
    background?.close()
  }
}
