// Check the same worker graphics and bitmap operations used during a call.
// No camera, model, stored image or device identifiers are needed.
function checkWebGL() {
  const canvas = new OffscreenCanvas(2, 2)
  const gl = canvas.getContext('webgl2', {
    antialias: false, depth: false, alpha: false, failIfMajorPerformanceCaveat: true
  })
  if (!gl) return false
  try {
    if (!gl.getExtension('EXT_color_buffer_float')) return false
    const texture = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, 2, 2)
    gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer())
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) return false
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    gl.clear(gl.COLOR_BUFFER_BIT)
    canvas.transferToImageBitmap().close()
    return !gl.isContextLost() && gl.getError() === gl.NO_ERROR
  } finally {
    gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}

async function checkWebGPU() {
  const adapter = await navigator.gpu?.requestAdapter()
  if (!adapter || adapter.info?.isFallbackAdapter || adapter.isFallbackAdapter) return false
  const canvas = new OffscreenCanvas(2, 2)
  const context = canvas.getContext('webgpu')
  if (!context) return false
  const device = await adapter.requestDevice()
  try {
    if (typeof device.queue.copyExternalImageToTexture !== 'function') return false
    device.pushErrorScope('validation')
    context.configure({ device, format: navigator.gpu.getPreferredCanvasFormat() })
    const encoder = device.createCommandEncoder()
    encoder.beginRenderPass({
      colorAttachments: [{ view: context.getCurrentTexture().createView(),
        clearValue: [0, 0, 0, 1], loadOp: 'clear', storeOp: 'store' }]
    }).end()
    device.queue.submit([encoder.finish()])
    canvas.transferToImageBitmap().close()
    if (await device.popErrorScope()) return false
    const packedXL = typeof Float16Array === 'function' && adapter.features?.has('shader-f16') &&
      navigator.gpu.wgslLanguageFeatures?.has('packed_4x8_integer_dot_product')
    return packedXL ? { webgpu: true, packedXL: true } : { webgpu: true }
  } finally {
    device.destroy()
  }
}

async function check() {
  let webgl = false, capabilities
  try { webgl = checkWebGL() } catch { /* Still try WebGPU. */ }
  self.postMessage({ webgl, pending: true })
  try { capabilities = await checkWebGPU() } catch { /* WebGL may work independently. */ }
  self.postMessage({ webgl, ...(capabilities || { webgpu: false }) })
}

void check()
