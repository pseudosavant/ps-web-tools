// A classic worker is required for the MediaPipe WASM loader's importScripts.
let model
let bitmapMasks = false

self.addEventListener('message', async event => {
  const { backend, frame } = event.data
  try {
    if (backend) {
      const { loadForegroundModel } = await import('./background-models.js')
      model = await loadForegroundModel(backend, undefined, event.data.adaptive)
      bitmapMasks = backend === 'longpipe-webgl' && event.data.bitmapMasks === true
      const { warmup } = event.data
      if (warmup) {
        const canvas = new OffscreenCanvas(warmup.w, warmup.h)
        canvas.getContext('2d').fillRect(0, 0, canvas.width, canvas.height)
        const blank = canvas.transferToImageBitmap()
        try {
          const test = await model.segment(blank, bitmapMasks, true)
          if (!test.bitmap) throw new Error('Fast mask transfer is unavailable')
          test.bitmap.close()
        } finally {
          blank.close()
        }
      }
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
