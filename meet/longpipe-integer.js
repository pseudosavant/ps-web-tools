// Longpipe Small on WebGPU. The encoder packs four channels per word, with
// one scale per output row. The decoder keeps a separate scale for each
// input branch. Only the layout inside a depthwise / projection pair changes.
function check(condition) {
  if (!condition) throw new Error('Unexpected Small network layout')
}

const variants = new Map([[384, 224], [448, 256], [512, 288], [640, 384]])
const repeat = (n, fn) => Array.from({ length: n }, (_, i) => fn(i)).join('\n')
const storage = (gpu, words) => gpu.device.createBuffer({ size: 4 * words, usage: GPUBufferUsage.STORAGE })
const floats = bits => new Float16Array(bits.buffer, bits.byteOffset, bits.length)

function upload(gpu, data) {
  const buffer = gpu.device.createBuffer({
    size: data.byteLength, usage: GPUBufferUsage.STORAGE, mappedAtCreation: true
  })
  new data.constructor(buffer.getMappedRange()).set(data)
  buffer.unmap()
  return buffer
}

function kernel(gpu, source, buffers, x, y = 1, z = 1) {
  const { device, pipelines, pending } = gpu
  // Repeated blocks share code and layout. Their buffers and dispatches
  // remain separate. The cache lives only on this graph and GPU device.
  let compiled = pipelines.get(source)
  if (!compiled) {
    const module = device.createShaderModule({ code: 'enable f16; alias V = vec4h;\n' + source })
    const descriptor = { layout: 'auto', compute: { module, entryPoint: 'main' } }
    compiled = pending ? device.createComputePipelineAsync(descriptor) : device.createComputePipeline(descriptor)
    pipelines.set(source, compiled)
  }
  let pipeline, group
  function bind(result) {
    pipeline = result
    group = device.createBindGroup({
      layout: pipeline.getBindGroupLayout(0),
      entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } }))
    })
  }
  if (pending) pending.push(compiled.then(bind))
  else bind(compiled)
  return pass => {
    pass.setPipeline(pipeline)
    pass.setBindGroup(0, group)
    pass.dispatchWorkgroups(x, y, z)
  }
}

function operation(gpu, output, run, prepare) {
  return { output, run() {
    const pass = gpu.computePass()
    prepare?.(pass)
    run(pass)
  } }
}

// Convert 4x4 column-major blocks to signed byte rows. All channel counts
// below are groups of four. A bounded ReLU6 uses all 256 signed codes by
// subtracting 128 on input and adding the exact row offset to its bias.
// The optional skip tensor has signed values with a wider calibrated range.
function coefficients(gpu, layer, a, b, taps, dynamic = false) {
  const groups = a + b, channels = layer.bias.length, out = channels / 4
  check(Number.isInteger(a) && a > 0 && Number.isInteger(b) && b >= 0 &&
    Number.isInteger(out) && out > 0 && layer.weights.length === taps * groups * out * 16 &&
    layer.weights instanceof Uint16Array && layer.bias instanceof Uint16Array)
  const weights = floats(layer.weights)
  const packed = new Int8Array(weights.length)
  const params = new Float32Array(channels * (b ? 3 : 2))
  params.set(floats(layer.bias))
  const branches = [[0, a, dynamic ? 1 : 6 / 255, channels]]
  if (b) branches.push([a, groups, (b === 6 ? 42 : 36) / 127, 2 * channels])
  for (const [start, end, step, offset] of branches) {
    for (let c = 0; c < channels; c++) {
      const row = c & 3, base = c >> 2
      let peak = 0, sum = 0
      for (let k = 0; k < taps; k++) {
        const at = (k * out + base) * groups
        for (let j = (at + start) * 16 + row; j < (at + end) * 16; j += 4) {
          peak = Math.max(peak, Math.abs(weights[j]))
        }
      }
      check(Number.isFinite(peak) && Number.isFinite(params[c]))
      const scale = (peak || 1) / 127
      for (let k = 0; k < taps; k++) {
        const at = (k * out + base) * groups
        for (let g = start; g < end; g++) {
          const p = (at + g) * 16
          for (let j = 0; j < 4; j++) {
            const q = Math.round(weights[p + j * 4 + row] / scale)
            packed[p + row * 4 + j] = q
            sum += q
          }
        }
      }
      params[offset + c] = step * scale
      if (!start && !dynamic) {
        // Match the trained graph's FP32 scale rounding for 1x1 kernels.
        params[c] += taps === 1 ? 128 * sum * params[offset + c] : 128 * step * scale * sum
      }
    }
  }
  return [upload(gpu, packed), upload(gpu, params)]
}

const dot = a => `vec4i(dot4I8Packed(${a}, m.x), dot4I8Packed(${a}, m.y),
                        dot4I8Packed(${a}, m.z), dot4I8Packed(${a}, m.w))`

// Unbounded expansion inputs share a scale across channels at each pixel.
// Keep the maximum reduction local to one invocation.
function packDynamic(gpu, input) {
  const pixels = input.w * input.h, groups = input.c / 4
  const buffer = storage(gpu, pixels * groups), scales = storage(gpu, pixels)
  const run = kernel(gpu, `
    @group(0) @binding(0) var<storage,read> src:array<V>;
    @group(0) @binding(1) var<storage,read_write> dst:array<u32>;
    @group(0) @binding(2) var<storage,read_write> scales:array<f32>;
    @compute @workgroup_size(64)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      if (id.x >= ${pixels}u) { return; }
      let base = id.x * ${groups}u;
      var peak = vec4f(0.00001);
      for (var i=0u; i<${groups}u; i++) { peak = max(peak, abs(vec4f(src[base+i]))); }
      let scale = max(max(peak.r, peak.g), max(peak.b, peak.a)) / 127.;
      scales[id.x] = scale;
      let inverse = 1. / scale;
      for (var i=0u; i<${groups}u; i++) {
        dst[base+i] = pack4xI8(vec4i(round(vec4f(src[base+i]) * inverse)));
      }
    }`, [input.buffer, buffer, scales], Math.ceil(pixels / 64))
  return { run, buffer, scales }
}

// Two output groups share the same packed activation in each thread.
function pointwise(gpu, x, layer, skip, expand) {
  const { w, h } = x, groups = x.c / 4, out = layer.bias.length / 4
  check(out % 2 === 0 && !!x.packed !== expand)
  if (skip) check(!expand && skip.w === w && skip.h === h && skip.c === out * 4)
  const params = coefficients(gpu, layer, groups, 0, 1, expand)
  const output = gpu.tensor(h, w, out * 4)
  const packed = expand ? packDynamic(gpu, x) : x
  const buffers = [packed.buffer, ...params, output.buffer]
  if (expand || skip) buffers.push(expand ? packed.scales : skip.buffer)
  const run = kernel(gpu, `
    @group(0) @binding(0) var<storage,read> src:array<u32>;
    @group(0) @binding(1) var<storage,read> weights:array<vec4u>;
    @group(0) @binding(2) var<storage,read> params:array<vec4f>;
    @group(0) @binding(3) var<storage,read_write> dst:array<V>;
    ${expand ? '@group(0) @binding(4) var<storage,read> scales:array<f32>;' : ''}
    ${skip ? '@group(0) @binding(4) var<storage,read> residual:array<V>;' : ''}
    @compute @workgroup_size(64)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      if (id.x >= ${w*h}u) { return; }
      let j = id.y * 2u;
      var v0 = vec4i(0);
      var v1 = vec4i(0);
      for (var k=0u; k<${groups}u; k++) {
        let a = src[id.x*${groups}u+k];
        ${repeat(2, i => `{
          let m = weights[(j+${i}u)*${groups}u+k];
          v${i} += ${dot('a')};
        }`)}
      }
      ${repeat(2, i => `{
        let c = j + ${i}u;
        let p = id.x*${out}u + c;
        let value = V(vec4f(v${i})*params[${out}u+c] ${expand ? '* scales[id.x]' : ''} + params[c]);
        dst[p] = ${expand ? 'clamp(value,V(0),V(6))' : skip ? 'value + residual[p]' : 'value'};
      }`)}
    }`, buffers, Math.ceil(w * h / 64), out / 2)
  return operation(gpu, output, run, packed.run)
}

// Every Small depthwise result feeds a single projection. Emit the packed
// activation directly to avoid another read, conversion and full-size write.
function depthwise(gpu, x, layer, config) {
  const { kernel: side, stride, padding } = config
  check((side === 3 || side === 5) && (stride === 1 || stride === 2) &&
    (padding === 'same' || (stride === 1 && padding === (side - 1) / 2)) &&
    config.activation === 'relu6' && !x.packed && x.c % 4 === 0 &&
    layer.weights.length === side * side * x.c && layer.bias.length === x.c)
  const w = Math.ceil(x.w / stride), h = Math.ceil(x.h / stride)
  const groups = x.c / 4, count = h * w * groups
  const inset = (n, out) => Math.floor(((out - 1) * stride + side - n) / 2)
  const output = { w, h, c: x.c, packed: true, buffer: storage(gpu, count) }
  const run = kernel(gpu, `
    @group(0) @binding(0) var<storage,read> src:array<V>;
    @group(0) @binding(1) var<storage,read> weights:array<V>;
    @group(0) @binding(2) var<storage,read> bias:array<V>;
    @group(0) @binding(3) var<storage,read_write> dst:array<u32>;
    @compute @workgroup_size(64)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      if (id.x >= ${count}u) { return; }
      let g = id.x % ${groups}u;
      let p = id.x / ${groups}u;
      let x = p % ${w}u * ${stride}u - ${inset(x.w, w)}u;
      let y = p / ${w}u * ${stride}u - ${inset(x.h, h)}u;
      var v = bias[g];
      for (var j=0u; j<${side}u; j++) {
        if (y+j >= ${x.h}u) { continue; }
        for (var i=0u; i<${side}u; i++) {
          if (x+i >= ${x.w}u) { continue; }
          v += src[((y+j)*${x.w}u+x+i)*${groups}u+g]*weights[(j*${side}u+i)*${groups}u+g];
        }
      }
      dst[id.x] = pack4xI8(vec4i(round(vec4f(clamp(v,V(0),V(6))) * 42.5)) - vec4i(128));
    }`, [x.buffer, gpu.upload(layer.weights).buffer, gpu.upload(layer.bias).buffer, output.buffer],
    Math.ceil(count / 64))
  return operation(gpu, output, run)
}

// The first convolution in each decoder block merges a ReLU6 tensor and
// a signed skip tensor. The second convolution has only the first branch.
// Border entries encode zero in each branch's own integer format.
function decoder(gpu, low, high, layer) {
  const { w, h } = low, a = low.c / 4, b = high ? high.c / 4 : 0
  const groups = a + b, out = layer.bias.length / 4
  check(w % 2 === 0 && !low.packed && (out === 8 || out === 16))
  if (high) {
    check(low.w === high.w && low.h === high.h && !high.packed &&
      (out === 8 ? a === 16 && b === 6 : a === 32 && b === 10))
  } else check(a === out)
  const params = coefficients(gpu, layer, a, b, 9)
  const count = (w + 2) * (h + 2) * groups
  const packed = storage(gpu, count)
  const output = gpu.tensor(h, w, out * 4)
  const pack = kernel(gpu, `
    @group(0) @binding(0) var<storage,read> lo:array<V>;
    @group(0) @binding(1) var<storage,read_write> dst:array<u32>;
    ${high ? '@group(0) @binding(2) var<storage,read> hi:array<V>;' : ''}
    @compute @workgroup_size(128)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      let pos = id.x;
      if (pos >= ${count}u) { return; }
      let g = pos % ${groups}u;
      let x = (pos / ${groups}u) % ${w+2}u - 1u;
      let y = pos / ${(w+2)*groups}u - 1u;
      let p = y * ${w}u + x;
      let inside = x < ${w}u && y < ${h}u;
      if (g < ${a}u) {
        var u = vec4i(-128);
        if (inside) { u += vec4i(round(vec4f(lo[p*${a}u+g])*42.5)); }
        dst[pos] = pack4xI8(u);
      }${high ? ` else {
        var u = vec4i(0);
        if (inside) {
          let v = vec4f(hi[p*${b}u+g-${a}u]) * ${127 / (b === 6 ? 42 : 36)};
          u = vec4i(round(clamp(v, vec4f(-127.), vec4f(127.))));
        }
        dst[pos] = pack4xI8(u);
      }` : ''}
    }`, [low.buffer, packed, ...(high ? [high.buffer] : [])], Math.ceil(count / 128))
  const branch = (from, to, name) => `
    for (var g=${from}u; g<${to}u; g++) {
      let m = weights[base+g];
      ${repeat(2, i => `{
        let t = src[p+g+${i*groups}u];
        ${name}${i} += ${dot('t')};
      }`)}
    }`
  const run = kernel(gpu, `
    @group(0) @binding(0) var<storage,read> src:array<u32>;
    @group(0) @binding(1) var<storage,read> weights:array<vec4u>;
    @group(0) @binding(2) var<storage,read> params:array<vec4f>;
    @group(0) @binding(3) var<storage,read_write> dst:array<V>;
    @compute @workgroup_size(8,8)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      let x = id.x * 2u;
      let y = id.y;
      if (x >= ${w}u || y >= ${h}u) { return; }
      ${repeat(2, i => `var a${i}=vec4i(0); var b${i}=vec4i(0);`)}
      for (var k=0u; k<9u; k++) {
        let p = ((y+k/3u)*${w+2}u+x+k%3u)*${groups}u;
        let base = (k*${out}u+id.z)*${groups}u;
        ${branch(0, a, 'a')}
        ${high ? branch(a, groups, 'b') : ''}
      }
      let i = (y*${w}u+x)*${out}u+id.z;
      ${repeat(2, j => `{
        let result = params[id.z] + vec4f(a${j})*params[${out}u+id.z]
          ${high ? `+ vec4f(b${j})*params[${2*out}u+id.z]` : ''};
        dst[i+${j*out}u] = V(clamp(result,vec4f(0.),vec4f(6.)));
      }`)}
    }`, [packed, ...params, output.buffer], Math.ceil(w / 16), Math.ceil(h / 8), out)
  return operation(gpu, output, run, pack)
}

// At exactly 2x, the interpolation weights are always 3/4 and 1/4.
// The final upsampling convolution shares each sample across 16 outputs.
function upsample(gpu, input, cfg, layer) {
  const { w, h, c } = input, groups = c / 4
  check(!input.packed && cfg.outH === h * 2 && cfg.outW === w * 2)
  const output = gpu.tensor(2 * h, 2 * w, c)
  const buffers = [input.buffer]
  if (layer) {
    check(c === 32 && cfg.outChannels === c && cfg.activation === 'relu6' &&
      layer.bias.length === c && layer.weights.length === c * c)
    buffers.push(gpu.upload(layer.weights).buffer, gpu.upload(layer.bias).buffer)
  }
  const run = kernel(gpu, `
    @group(0) @binding(0) var<storage,read> src:array<V>;
    ${layer ? `
    @group(0) @binding(1) var<storage,read> weights:array<mat4x4h>;
    @group(0) @binding(2) var<storage,read> bias:array<V>;` : ''}
    @group(0) @binding(${buffers.length}) var<storage,read_write> dst:array<V>;
    @compute @workgroup_size(8,8)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      if (id.x >= ${2*w}u || id.y >= ${2*h}u) { return; }
      let p = id.xy / 2u;
      let q = vec2u(clamp(vec2i(p)+2*vec2i(id.xy%2u)-vec2i(1),vec2i(0),vec2i(${w-1},${h-1})));
      let a = (p.y*${w}u+p.x)*${groups}u;
      let b = (p.y*${w}u+q.x)*${groups}u;
      let d = (q.y*${w}u+p.x)*${groups}u;
      let e = (q.y*${w}u+q.x)*${groups}u;
      let g = id.z * ${layer ? 4 : 1}u;
      let pixel = (id.y*${w*2}u+id.x)*${groups}u+g;
      ${layer ? repeat(4, i => `var v${i}=bias[g+${i}u];`) : ''}
      ${layer ? `for(var i=0u; i<${groups}u; i++) {` : '{ let i=g;'}
        let lo = 0.75*vec4f(src[a+i]) + 0.25*vec4f(src[b+i]);
        let hi = 0.75*vec4f(src[d+i]) + 0.25*vec4f(src[e+i]);
        let t = V(0.75*lo + 0.25*hi);
        ${layer ? repeat(4, i => `v${i}+=weights[(g+${i}u)*${groups}u+i]*t;`) : 'dst[pixel]=t;'}
      }
      ${layer ? repeat(4, i => `dst[pixel+${i}u]=clamp(v${i},V(0),V(6));`) : ''}
    }`, [...buffers, output.buffer], Math.ceil(w / 4), Math.ceil(h / 4), layer ? groups / 4 : groups)
  return operation(gpu, output, run)
}

function head(gpu, input, layer, rgb) {
  const { w, h, c } = input, groups = c / 4
  if (rgb) check(c === 4 && rgb.w === w && rgb.h === h && layer.bias.length === 1 && layer.weights.length === 72)
  else check(c === 32 && layer.bias.length === 2 && layer.weights.length === 576)
  const output = gpu.tensor(h, w, 4)
  const bias = new Uint16Array(4)
  bias.set(layer.bias)
  const buffers = [input.buffer, gpu.upload(layer.weights).buffer, gpu.upload(bias).buffer]
  if (rgb) buffers.push(rgb.buffer)
  const run = kernel(gpu, `
    @group(0) @binding(0) var<storage,read> src:array<V>;
    @group(0) @binding(1) var<storage,read> weights:array<${rgb ? 'V' : 'mat4x2h'}>;
    @group(0) @binding(2) var<storage,read> bias:array<V>;
    ${rgb ? '@group(0) @binding(3) var<storage,read> rgb:array<V>;' : ''}
    @group(0) @binding(${buffers.length}) var<storage,read_write> dst:array<V>;
    @compute @workgroup_size(8,8)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      if (id.x >= ${w}u || id.y >= ${h}u) { return; }
      var v = bias[0].${rgb ? 'x' : 'xy'};
      ${repeat(9, i => `{
        let x = id.x + ${i%3}u - 1u;
        let y = id.y + ${Math.floor(i/3)}u - 1u;
        if (x < ${w}u && y < ${h}u) {
          let p = y * ${w}u + x;
          ${rgb ? `
          v += dot(weights[${i}].xy, src[p].xy);
          v += dot(weights[${i+9}].xyz, rgb[p].xyz);` : `
          for (var j=0u; j<${groups}u; j++) {
            v += weights[${i*groups}u+j] * src[p*${groups}u+j];
          }`}
        }
      }`)}
      dst[id.y*${w}u+id.x] = ${rgb ? 'V(1./(1.+exp(-v)),0,0,0)' : 'V(max(v,vec2h(0)),0,0)'};
    }`, [...buffers, output.buffer], Math.ceil(w / 8), Math.ceil(h / 8))
  return operation(gpu, output, run)
}

// Install before building a Small TierModel, while the canvas still has
// the network dimensions. Unsupported devices keep the stock WebGPU graph.
export function installIntegerKernels(backend, jobs) {
  const gpu = Object.create(backend)
  const { device, canvas, ops } = gpu
  if (gpu.dtype !== 'f16' || !device.features.has('shader-f16') || !globalThis.Float16Array ||
      !globalThis.navigator?.gpu?.wgslLanguageFeatures?.has('packed_4x8_integer_dot_product') ||
      variants.get(Math.max(canvas.width, canvas.height)) !== Math.min(canvas.width, canvas.height)) return false
  gpu.pipelines = new Map()
  gpu.pending = device.createComputePipelineAsync && jobs
  const { Conv2d, DownAdapter } = ops
  const skip = output => ({ output, run() {} })
  ops.DownAdapter = (x, first, second, cfg) => {
    check(x.w === canvas.width && x.h === canvas.height && x.c === 4 && cfg.stride === 2)
    return DownAdapter(x, first, second, cfg)
  }
  ops.DepthwiseConv2d = (x, layer, cfg) => depthwise(gpu, x, layer, cfg)
  ops.ProjResidual = (x, residual, layer) => pointwise(gpu, x, layer, residual, false)
  ops.ConcatConv2d = (x, skip, layer) => decoder(gpu, x, skip, layer)
  ops.Conv2d = (x, layer, cfg) => {
    if (cfg.kernel === 1 && cfg.stride === 1 && cfg.padding === 0) {
      // TierModel consumes featLowRes. The standalone mask is unused.
      if (cfg.outChannels === 4 && cfg.activation === 'none') return skip(x)
      check((cfg.activation === 'relu6' || cfg.activation === 'none') && cfg.outChannels === layer.bias.length)
      return pointwise(gpu, x, layer, null, cfg.activation === 'relu6')
    }
    if (cfg.kernel === 3 && cfg.stride === 1 && cfg.padding === 1 && cfg.activation === 'relu6') {
      return decoder(gpu, x, null, layer)
    }
    return Conv2d(x, layer, cfg)
  }
  ops.UpsampleSigmoid = skip
  ops.BilinearUpsample = (x, cfg) => upsample(gpu, x, cfg)
  ops.UpsampleConv1x1 = (x, layer, cfg) => upsample(gpu, x, cfg, layer)
  ops.ConvExpand = (x, layer) => head(gpu, x, layer)
  ops.UpFinal = (x, rgb, layer) => head(gpu, x, layer, rgb)
  return true
}
