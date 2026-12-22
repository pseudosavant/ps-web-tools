// Lab-only WebGPU kernels. All operators retain Longpipe's interleaved
// [y, x, groups of four] tensor ABI so an entire network can be compared.
function upload(device, data) {
  const buffer = device.createBuffer({ size: data.byteLength, usage: GPUBufferUsage.STORAGE, mappedAtCreation: true })
  new Uint8Array(buffer.getMappedRange()).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength))
  buffer.unmap()
  return buffer
}

function kernel(device, code, buffers, x, y = 1) {
  const module = device.createShaderModule({ code })
  const pipeline = device.createComputePipeline({ layout: 'auto', compute: { module, entryPoint: 'main' } })
  const bind = device.createBindGroup({
    layout: pipeline.getBindGroupLayout(0),
    entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } }))
  })
  return pass => {
    pass.setPipeline(pipeline)
    pass.setBindGroup(0, bind)
    pass.dispatchWorkgroups(x, y)
  }
}

const floats = data => data instanceof Uint16Array
  ? new Float16Array(data.buffer, data.byteOffset, data.length) : data

// Convert Longpipe's column-major 4 x 4 blocks into signed byte rows.
// Quantization uses a distinct scale for every output channel.
export function quantizeRows(layer, activationBound = 0) {
  const w = floats(layer.weights)
  const bias = Float32Array.from(floats(layer.bias))
  const output = bias.length
  const input = w.length / output
  const scales = new Float32Array(output)
  const packed = new Int8Array(w.length)
  for (let o = 0; o < output; o++) {
    const base = (o >> 2) * 4 * input + (o & 3)
    let peak = 0
    for (let k = 0; k < input; k++) peak = Math.max(peak, Math.abs(w[base + 4 * k]))
    const scale = (peak || 1) / 127
    let sum = 0
    for (let k = 0; k < input; k++) {
      const value = Math.round(w[base + 4 * k] / scale)
      packed[(o >> 2) * 4 * input + (k >> 2) * 16 + (o & 3) * 4 + (k & 3)] = value
      sum += value
    }
    // Inputs to the projection are known to be ReLU6. Use all 256 codes
    // by centering the byte range and folding the offset into the bias.
    scales[o] = scale * (activationBound ? activationBound / 255 : 1)
    if (activationBound) bias[o] += 128 * sum * scales[o]
  }
  return { packed, scales, bias }
}

const definitions = gpu => gpu.dtype === 'f16' ? 'enable f16; alias V=vec4h;' : 'alias V=vec4f;'
function packInputs(gpu, input, bounded) {
  const { device } = gpu
  const pixels = input.w * input.h, groups = input.c / 4
  const allocate = size => device.createBuffer({ size, usage: GPUBufferUsage.STORAGE })
  const packed = allocate(pixels * input.c)
  const scales = bounded ? null : allocate(pixels * 4)
  const total = bounded ? pixels * groups : pixels
  const run = kernel(device, `${definitions(gpu)}
    @group(0) @binding(0) var<storage,read> src:array<V>;
    @group(0) @binding(1) var<storage,read_write> dst:array<u32>;
    ${bounded ? '' : '@group(0) @binding(2) var<storage,read_write> scales:array<f32>;'}
    @compute @workgroup_size(64)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      if (id.x >= ${total}u) { return; }
      ${bounded ? `
      dst[id.x] = pack4xI8(vec4i(round(vec4f(src[id.x]) * 42.5)) - vec4i(128));` : `
      let base = id.x * ${groups}u;
      var peak = vec4f(0.00001);
      for(var i=0u; i<${groups}u; i++) { peak = max(peak, abs(vec4f(src[base+i]))); }
      let scale = max(max(peak.r,peak.g),max(peak.b,peak.a)) / 127.;
      scales[id.x] = scale;
      let inverse = 1. / scale;
      for(var i=0u; i<${groups}u; i++) {
        dst[base+i] = pack4xI8(vec4i(round(vec4f(src[base+i]) * inverse)));
      }`}
    }`, [input.buffer, packed, ...(bounded ? [] : [scales])], Math.ceil(total / 64))
  return { run, packed, scales }
}

function pointwise(gpu, input, layer, skip, relu, integer, options, dst) {
  const { device } = gpu
  const n = input.w * input.h, c = input.c, o = layer.bias.length
  const g = c / 4, h = o / 4
  const output = dst ?? gpu.tensor(input.h, input.w, o)
  const pack = integer && (input.packed ? { packed:input.buffer } : packInputs(gpu, input, !relu))
  const quant = integer && quantizeRows(layer, relu ? 0 : 6)
  if (integer && options.correction) {
    const { bias, c:cin, o:cout } = options.correction
    if (c !== cin || o !== cout) throw Error('Mismatched calibration shape')
    for(let j=0;j<o;j++) quant.bias[j]+=bias[j]
  }
  const resources = [
    integer ? pack.packed : input.buffer,
    integer ? upload(device, quant.packed) : gpu.upload(layer.weights).buffer,
    integer ? upload(device, quant.bias) : gpu.upload(layer.bias).buffer,
    output.buffer
  ]
  const bind = (name, type, buffer) => buffer
    ? `@group(0) @binding(${resources.push(buffer)-1}) var<storage,read> ${name}:array<${type}>;` : ''
  const blocks = h % (options.blocks || 2) === 0 ? (options.blocks || 2) : 1
  const repeat = body => Array.from({length:blocks},(_,i)=>body(i)).join('\n')
  const add = i => {
    const m = `weights[(j+${i}u)*${g}u+k]`
    return integer ? `let w${i} = ${m};
      v${i} += vec4i(dot4I8Packed(a,w${i}.x),dot4I8Packed(a,w${i}.y),
                   dot4I8Packed(a,w${i}.z),dot4I8Packed(a,w${i}.w));`
      : `v${i} += ${m} * a;`
  }
  const store = i => {
    const index = `id.x * ${h}u + j + ${i}u`
    const value = integer
      ? `V(vec4f(v${i}) * ws[j+${i}u] ${relu ? '* xs[id.x]' : ''} + b[j+${i}u])` : `v${i}`
    const activated = relu ? `clamp(${value},V(0),V(6))` : value
    return `dst[${index}] = ${activated}${skip ? ' + residual['+index+']' : ''};`
  }
  const code = `${definitions(gpu)}
    @group(0) @binding(0) var<storage,read> src:array<${integer ? 'u32':'V'}>;
    @group(0) @binding(1) var<storage,read> weights:array<${integer ? 'vec4u' : 'mat4x4<'+gpu.dtype+'>'}>;
    @group(0) @binding(2) var<storage,read> b:array<${integer ? 'vec4f':'V'}>;
    @group(0) @binding(3) var<storage,read_write> dst:array<V>;
    ${bind('ws','vec4f',integer && upload(device,quant.scales))}
    ${bind('xs','f32',pack.scales)}
    ${bind('residual','V',skip?.buffer)}
    @compute @workgroup_size(64)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      if (id.x >= ${n}u) { return; }
      let j=id.y*${blocks}u;
      ${repeat(i=>`var v${i}=${integer ? 'vec4i(0)' : 'b[j+'+i+'u]'};`)}
      for (var k=0u; k<${g}u; k++) {
        let a=src[id.x*${g}u+k];
        ${repeat(add)}
      }
      ${repeat(store)}
    }`
  const run = kernel(device, code, resources, Math.ceil(n / 64), h / blocks)
  return { output, run() {
    const pass = gpu.computePass()
    if (pack.run) pack.run(pass)
    run(pass)
  } }
}

// Inverted residual blocks use each depthwise result exactly once. Quantize
// to the projection's packed layout during the depthwise write itself.
function depthwise(gpu, x, layer, config, packed) {
  const { kernel: side, stride, padding } = config
  const h = Math.ceil(x.h / stride), w = Math.ceil(x.w / stride)
  const groups = x.c / 4, count = h*w*groups
  const inset = (n, out) => padding === 'same' ? Math.floor(((out-1)*stride + side-n)/2) : padding
  const output = packed ? { h,w,c:x.c,packed,buffer:gpu.device.createBuffer({
    size:count*4,usage:GPUBufferUsage.STORAGE
  }) } : gpu.tensor(h,w,x.c)
  const code = `${definitions(gpu)}
    @group(0) @binding(0) var<storage,read> src:array<V>;
    @group(0) @binding(1) var<storage,read> weights:array<V>;
    @group(0) @binding(2) var<storage,read> bias:array<V>;
    @group(0) @binding(3) var<storage,read_write> outputData:array<${packed?'u32':'V'}>;
    @compute @workgroup_size(64) fn main(@builtin(global_invocation_id) id:vec3u) {
      if (id.x >= ${count}u) { return; }
      let g = id.x % ${groups}u;
      let p = id.x / ${groups}u;
      let x = p % ${w}u * ${stride}u - ${inset(x.w,w)}u;
      let y = p / ${w}u * ${stride}u - ${inset(x.h,h)}u;
      var v = bias[g];
      for(var j=0u; j<${side}u; j++) {
        if(y+j >= ${x.h}u) { continue; }
        for(var i=0u; i<${side}u; i++) {
          if(x+i >= ${x.w}u) { continue; }
          v += src[((y+j)*${x.w}u+x+i)*${groups}u+g]*weights[(j*${side}u+i)*${groups}u+g];
        }
      }
      let r = clamp(v,V(0),V(6));
      outputData[id.x] = ${packed ? 'pack4xI8(vec4i(round(vec4f(r)*42.5))-vec4i(128))' : 'r'};
    }`
  const run = kernel(gpu.device,code,[x.buffer,gpu.upload(layer.weights).buffer,gpu.upload(layer.bias).buffer,
    output.buffer],Math.ceil(count/64))
  return { output,run() { run(gpu.computePass()) } }
}

const selected = [1,3,5,7,8,9,11,12,13,14,15,17,18,19]

export function tuneBackend(gpu, options = {}) {
  const { mode = 'stock' } = options
  const layers = []
  if (mode === 'stock') return layers
  const fused = ['fused','fusedSelect','fusedFloat'].includes(mode)
  if (!fused && !['float','int','late','expand','project','select'].includes(mode)) throw Error('Unknown network mode ' + mode)
  if (mode !== 'float' && mode !== 'fusedFloat' && !navigator.gpu.wgslLanguageFeatures.has('packed_4x8_integer_dot_product'))
    throw Error('WebGPU packed integer dot unavailable')
  const ops = gpu.ops
  const { Conv2d } = ops
  if (fused) {
    if (options.inspect || options.indices) throw Error('Fused mode expects the Small tier without per-layer overrides')
    ops.DepthwiseConv2d = (x,layer,cfg) => depthwise(gpu,x,layer,cfg,
      mode === 'fused' || mode === 'fusedSelect' && selected.includes(layers.length))
  }
  const build = (x, layer, residual, relu) => {
    const c = x.c, o = layer.bias.length, index = layers.length
    const integer = options.indices ? options.indices.includes(index) :
      (mode === 'select' || mode === 'fusedSelect') && selected.includes(index) || mode === 'fused' ||
      mode === 'int' || mode === 'late' && Math.min(c,o) >= 80 ||
      mode === 'expand' && relu || mode === 'project' && !relu
    layers.push({ index, c, o, relu, n:x.h*x.w, residual:!!residual, integer })
    const fast = pointwise(gpu, x, layer, residual, relu, integer, { ...options, correction:options.calibration?.[index] })
    if (options.inspect) {
      const exact = pointwise(gpu, x, layer, residual, relu, false, options, fast.output)
      options.inspect.push({ x, layer, relu })
      return { output:fast.output, run() { (options.active.has(index) ? fast : exact).run() } }
    }
    return fast
  }
  ops.Conv2d = (x, layer, config) => {
    if (config.kernel !== 1 || config.stride !== 1 || config.padding !== 0 ||
        config.outChannels < 8 || !['relu6','none'].includes(config.activation)) return Conv2d(x,layer,config)
    return build(x, layer, null, config.activation === 'relu6')
  }
  ops.ProjResidual = (x, residual, layer) => build(x, layer, residual, false)
  return layers
}
