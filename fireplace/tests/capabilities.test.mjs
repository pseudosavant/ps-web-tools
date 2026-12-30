import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkCompute } from '../capabilities.js'

function install(t, name, value) {
  const saved = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { configurable: true, value })
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, name, saved)
    else delete globalThis[name]
  })
}

function mockGPU(t) {
  const calls = []
  const output = {}
  const readback = {
    mapAsync(mode) { assert.equal(mode, 1); calls.push('map') },
    getMappedRange() { return Uint32Array.of(0x46495245).buffer },
    unmap() { calls.push('unmap') }
  }
  const pipeline = { getBindGroupLayout: index => index }
  const pass = {
    setPipeline(value) { assert.equal(value, pipeline) },
    setBindGroup(index, group) { assert.equal(index, 0); assert.equal(group, output) },
    dispatchWorkgroups(count) { assert.equal(count, 1); calls.push('dispatch') },
    end() { calls.push('end') }
  }
  const encoder = {
    beginComputePass: () => pass,
    copyBufferToBuffer(...args) {
      assert.deepEqual(args, [output, 0, readback, 0, 4])
      calls.push('copy')
    },
    finish: () => 'commands'
  }
  const device = {
    lost: new Promise(() => {}),
    pushErrorScope(filter) { assert.equal(filter, 'validation') },
    popErrorScope: async () => null,
    createShaderModule: ({ code }) => code,
    async createComputePipelineAsync({ compute }) {
      assert.equal(compute.entryPoint, 'main')
      assert.match(compute.module, /@compute\s+@workgroup_size\(1\)/)
      assert.ok(compute.module.includes(`${0x46495245}u`))
      return pipeline
    },
    createBuffer({ size, usage }) {
      assert.equal(size, 4)
      assert.ok(usage === 132 || usage === 9)
      return usage === 132 ? output : readback
    },
    createBindGroup: ({ entries }) => entries[0].resource.buffer,
    createCommandEncoder: () => encoder,
    queue: { submit(commands) { assert.deepEqual(commands, ['commands']); calls.push('submit') } },
    destroy() { calls.push('destroy') }
  }
  const adapter = {
    info: { isFallbackAdapter: false },
    async requestDevice() { calls.push('device'); return device }
  }
  const gpu = {
    async requestAdapter(options) {
      calls.push(options?.featureLevel ?? 'core')
      return adapter
    }
  }
  install(t, 'navigator', { gpu })
  install(t, 'GPUBufferUsage', { STORAGE: 128, COPY_SRC: 4, COPY_DST: 8, MAP_READ: 1 })
  install(t, 'GPUMapMode', { READ: 1 })
  return { gpu, adapter, device, readback, calls }
}

test('absence of WebGPU and absence of an adapter give distinct results', async t => {
  const { gpu } = mockGPU(t)
  const requests = []
  gpu.requestAdapter = async options => {
    requests.push(options?.featureLevel ?? 'core')
    return null
  }
  const none = await checkCompute()
  assert.equal(none.ok, false)
  assert.match(none.message, /adapter/)
  assert.deepEqual(requests, ['core', 'compatibility'])
  delete gpu.requestAdapter
  const unavailable = await checkCompute()
  assert.equal(unavailable.ok, false)
  assert.match(unavailable.message, /unavailable/)
})

test('a single core dispatch copies the result, reads it and releases the device', async t => {
  const { calls, adapter } = mockGPU(t)
  adapter.info = new Proxy(adapter.info, {
    get(target, key) {
      assert.equal(key, 'isFallbackAdapter')
      return target[key]
    }
  })
  const result = await checkCompute()
  assert.equal(result.ok, true)
  assert.deepEqual(Object.keys(result).sort(), ['message', 'ok'])
  assert.deepEqual(calls, ['core', 'device', 'dispatch', 'end', 'copy', 'submit', 'map', 'unmap', 'destroy'])
})

test('a compatibility request can succeed without a core adapter', async t => {
  const { gpu, adapter } = mockGPU(t)
  gpu.requestAdapter = async options => options?.featureLevel === 'compatibility' ? adapter : null
  const result = await checkCompute()
  assert.equal(result.ok, true)
  assert.match(result.message, /compatibility/)
})

test('fallback flags on current and older adapters skip the device request', async t => {
  const { adapter, calls } = mockGPU(t)
  adapter.info.isFallbackAdapter = true
  for (let i = 0; i < 2; i++) {
    const result = await checkCompute()
    assert.equal(result.ok, false)
    assert.match(result.message, /fallback/)
    delete adapter.info
    adapter.isFallbackAdapter = true
  }
  assert.deepEqual(calls, ['core', 'core'])
})

test('a failed device request does not expose the driver error', async t => {
  const { adapter } = mockGPU(t)
  adapter.requestDevice = async () => { throw Error('private details') }
  const result = await checkCompute()
  assert.equal(result.ok, false)
  assert.match(result.message, /device/)
  assert.doesNotMatch(result.message, /private/)
})

for (const [name, fail] of Object.entries({
  validation: ({ device }) => { device.popErrorScope = async () => new Error() },
  compilation: ({ device }) => { device.createComputePipelineAsync = async () => { throw Error() } },
  mapping: ({ readback }) => { readback.mapAsync = async () => { throw Error() } },
  mismatch: ({ readback }) => { readback.getMappedRange = () => new ArrayBuffer(4) },
  loss: ({ device }) => { device.lost = Promise.resolve() }
})) {
  test(`compute failure releases the device on ${name}`, async t => {
    const mock = mockGPU(t)
    fail(mock)
    const result = await checkCompute()
    assert.equal(result.ok, false)
    assert.match(result.message, /compute/)
    assert.equal(mock.calls.at(-1), 'destroy')
  })
}

for (const stage of ['request', 'readback']) {
  test(`timeout during ${stage} releases even a late device`, async t => {
    const { adapter, device, readback, calls } = mockGPU(t)
    let expire, finish
    t.mock.method(globalThis, 'setTimeout', callback => { expire = callback })
    const pending = new Promise(resolve => { finish = resolve })
    if (stage === 'request') adapter.requestDevice = () => pending
    else readback.mapAsync = () => pending
    const check = checkCompute()
    await new Promise(resolve => setImmediate(resolve))
    expire()
    const result = await check
    assert.equal(result.ok, false)
    assert.match(result.message, /timed out/)
    if (stage === 'request') assert.deepEqual(calls, ['core'])
    else assert.equal(calls.at(-1), 'destroy')
    finish(device)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(calls.filter(c => c === 'destroy').length, 1)
  })
}
