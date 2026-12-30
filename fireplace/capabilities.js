const sentinel = 0x46495245
const shader = `
  @group(0) @binding(0) var<storage, read_write> result: u32;
  @compute @workgroup_size(1) fn main() {
    result = ${sentinel}u;
  }
`

const failure = message => ({ ok: false, message })

// Use an isolated device. The fireplace keeps its current renderer throughout.
export async function checkCompute() {
  let stop, request, device
  const expired = Symbol()
  const interrupted = new Promise((_, reject) => { stop = reject })
  const timer = setTimeout(() => stop(expired), 8000)
  const wait = operation => Promise.race([operation, interrupted])
  let message = 'WebGPU is unavailable in this browser.'
  try {
    const gpu = globalThis.navigator?.gpu
    if (!gpu?.requestAdapter) return failure(message)

    message = 'WebGPU could not access an adapter.'
    let adapter = await wait(gpu.requestAdapter())
    const compatibility = !adapter
    if (compatibility) adapter = await wait(gpu.requestAdapter({ featureLevel: 'compatibility' }))
    if (!adapter) return failure('WebGPU found no compatible adapter.')
    if (adapter.info?.isFallbackAdapter ?? adapter.isFallbackAdapter) {
      return failure('WebGPU offered a fallback adapter that may run in software. Hardware check skipped.')
    }

    message = 'WebGPU could not start a device.'
    request = adapter.requestDevice()
    device = await wait(request)
    device.lost.then(() => stop())
    message = 'The WebGPU compute check failed.'
    device.pushErrorScope('validation')
    const module = device.createShaderModule({ code: shader })
    const pipeline = await wait(device.createComputePipelineAsync({
      layout: 'auto', compute: { module, entryPoint: 'main' }
    }))
    const output = device.createBuffer({
      size: 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
    })
    const readback = device.createBuffer({
      size: 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST
    })
    const group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: [{ binding: 0, resource: { buffer: output } }]
    })
    const encoder = device.createCommandEncoder()
    const pass = encoder.beginComputePass()
    pass.setPipeline(pipeline)
    pass.setBindGroup(0, group)
    pass.dispatchWorkgroups(1)
    pass.end()
    encoder.copyBufferToBuffer(output, 0, readback, 0, 4)
    device.queue.submit([encoder.finish()])

    const [error] = await wait(Promise.all([device.popErrorScope(), readback.mapAsync(GPUMapMode.READ)]))
    if (error) return failure(message)
    const value = new Uint32Array(readback.getMappedRange())[0]
    readback.unmap()
    if (value !== sentinel) return failure('WebGPU compute returned an unexpected result.')
    return { ok: true, message: compatibility
      ? 'WebGPU compute passed after requesting compatibility mode.'
      : 'WebGPU compute passed on this browser.' }
  } catch (error) {
    return failure(error === expired ? 'The WebGPU check timed out. Try again.' : message)
  } finally {
    clearTimeout(timer)
    // Destroying the device also releases its buffers. A timed-out request
    // can still produce a device later, even after the caller has returned.
    if (device) device.destroy()
    else request?.then(late => late.destroy(), () => {})
  }
}
