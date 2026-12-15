// A classic worker is required for the MediaPipe WASM loader's importScripts.
let model
let bitmapMasks = false

self.addEventListener('message', async event => {
  const { backend, frame } = event.data
  try {
    if (backend) {
      const { loadForegroundModel } = await import('./background-models.js')
      model = await loadForegroundModel(backend)
      bitmapMasks = backend === 'longpipe-webgl' && event.data.bitmapMasks === true
      self.postMessage({ ready: true })
      return
    }
    let mask = await model.segment(frame, bitmapMasks)
    if (mask.bitmap) {
      try {
        // Successful transfer gives the compositor ownership of the bitmap.
        self.postMessage({ mask }, [mask.bitmap])
        return
      } catch {
        // Some browsers can create the bitmap but cannot transfer it.
        mask.bitmap.close()
        bitmapMasks = false
        mask = await model.segment(frame)
      }
    }
    self.postMessage({ mask }, [mask.alpha.buffer])
  } catch (error) {
    self.postMessage({
      error: error?.message || 'Background processing failed',
      code: error?.code
    })
  } finally {
    frame?.close()
  }
})
