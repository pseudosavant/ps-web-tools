// A classic worker is required for the MediaPipe WASM loader's importScripts.
let model

self.addEventListener('message', async event => {
  const { backend, frame } = event.data
  try {
    if (backend) {
      const { loadForegroundModel } = await import('./background-models.js')
      model = await loadForegroundModel(backend)
      self.postMessage({ ready: true })
      return
    }
    const mask = await model.segment(frame)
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
