// Longpipe Small and XL on WebGPU. The encoder packs four channels per word, with
// one scale per output row. Each decoder branch has its own scale.
// All signed and unsigned byte intermediates stay on the device.
function check(condition) {
  if (!condition) throw new Error('Unexpected Small or XL network layout')
}

const variants = new Map([[384, 224], [448, 256], [512, 288], [640, 384]])
const repeat = (n, fn) => Array.from({ length: n }, (_, i) => fn(i)).join('\n')
const storage = (gpu, words) => gpu.device.createBuffer({ size: 4 * words, usage: GPUBufferUsage.STORAGE })

// Most tensors use one contiguous image plane per group of four channels.
// Two work buffers alternate. Each writer fills everything its next reader
// uses. Keep scales separate because expansion reads them alongside the input.
// Never recycle residuals, skip features or the persistent zero-padded borders.
// These are the maximum 32-bit words per input pixel for the Small graph.
const capacity = { wide: 3 / 2, narrow: 9 / 16, scale: 1 / 16 }

function scratch(gpu, role, words) {
  const limit = gpu.canvas.width * gpu.canvas.height * (gpu.xl?.capacity ?? capacity)[role]
  check(Number.isInteger(limit) && words <= limit)
  return gpu.scratch[role] ??= storage(gpu, limit)
}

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
  // Repeated blocks share code and layout but have their own bindings.
  // The cache lives only on this graph and GPU device.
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

function skipRange(groups) {
  // The highest-resolution skip has 24 channels on Small and 32 on XL.
  return groups === 6 || groups === 8 ? 42 : 36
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
  if (b) branches.push([a, groups, skipRange(b) / 127, 2 * channels])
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
  const buffer = scratch(gpu, 'narrow', pixels * groups)
  const scales = scratch(gpu, 'scale', pixels)
  const run = kernel(gpu, `
    @group(0) @binding(0) var<storage,read> src:array<V>;
    @group(0) @binding(1) var<storage,read_write> dst:array<u32>;
    @group(0) @binding(2) var<storage,read_write> scales:array<f32>;
    @compute @workgroup_size(64)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      if (id.x >= ${pixels}u) { return; }
      var peak = vec4f(0.00001);
      for (var i=0u; i<${groups}u; i++) { peak = max(peak, abs(vec4f(src[i*${pixels}u+id.x]))); }
      let scale = max(max(peak.r, peak.g), max(peak.b, peak.a)) / 127.;
      scales[id.x] = scale;
      let inverse = 1. / scale;
      for (var i=0u; i<${groups}u; i++) {
        dst[i*${pixels}u+id.x] = pack4xI8(vec4i(round(vec4f(src[i*${pixels}u+id.x]) * inverse)));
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
  // Only the bottleneck (128 channels on Small, 256 on XL) feeds the decoder directly.
  // Each other expansion feeds a depthwise layer accepting byte inputs.
  const narrow = expand && out !== (gpu.xl ? 64 : 32)
  const output = narrow ? { w, h, c: out * 4, bytes: true, buffer: scratch(gpu, 'wide', w * h * out) }
    : gpu.tensor(h, w, out * 4)
  const result = narrow ? 'pack4xU8(vec4u(round(vec4f(clamp(value,V(0),V(6)))*42.5)))'
    : expand ? 'clamp(value,V(0),V(6))' : skip ? 'value + residual[p]' : 'value'
  const packed = expand ? packDynamic(gpu, x) : x
  const buffers = [packed.buffer, ...params, output.buffer]
  if (expand || skip) buffers.push(expand ? packed.scales : skip.buffer)
  if (gpu.xl?.project && !expand && groups >= 128 && w * h <= 256) {
    return gpu.xl.project(gpu, buffers, w, h, groups, out, skip, output)
  }
  const run = kernel(gpu, `
    @group(0) @binding(0) var<storage,read> src:array<u32>;
    @group(0) @binding(1) var<storage,read> weights:array<vec4u>;
    @group(0) @binding(2) var<storage,read> params:array<vec4f>;
    @group(0) @binding(3) var<storage,read_write> dst:array<${narrow ? 'u32' : 'V'}>;
    ${expand ? '@group(0) @binding(4) var<storage,read> scales:array<f32>;' : ''}
    ${skip ? '@group(0) @binding(4) var<storage,read> residual:array<V>;' : ''}
    @compute @workgroup_size(64)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      if (id.x >= ${w*h}u) { return; }
      let j = id.y * 2u;
      var v0 = vec4i(0);
      var v1 = vec4i(0);
      for (var k=0u; k<${groups}u; k++) {
        let a = src[k*${w*h}u+id.x];
        ${repeat(2, i => `{
          let m = weights[(j+${i}u)*${groups}u+k];
          v${i} += ${dot('a')};
        }`)}
      }
      ${repeat(2, i => `{
        let c = j + ${i}u;
        let p = c*${w*h}u + id.x;
        let value = V(vec4f(v${i})*params[${out}u+c] ${expand ? '* scales[id.x]' : ''} + params[c]);
        dst[p] = ${result};
      }`)}
    }`, buffers, Math.ceil(w * h / 64), out / 2)
  return operation(gpu, output, run, packed.run)
}

// Both added layers quantize one row per output channel. Input bytes are
// centered at 128. Fold the shift into the bias, including zero padding.
function byteRows(layer, count, channels, offset, dest, length) {
  check(layer.weights instanceof Uint16Array && layer.bias instanceof Uint16Array &&
    layer.weights.length === count * channels && layer.bias.length === channels)
  const raw = floats(layer.weights), packed = new Int8Array(length)
  const params = new Float32Array(channels * 2)
  params.set(floats(layer.bias))
  for (let c = 0; c < channels; c++) {
    let peak = 0, sum = 0
    for (let i = 0; i < count; i++) peak = Math.max(peak, Math.abs(raw[offset(i, c)]))
    check(Number.isFinite(peak) && Number.isFinite(params[c]))
    const scale = (peak || 1) / 127
    for (let i = 0; i < count; i++) {
      const q = Math.round(raw[offset(i, c)] / scale)
      packed[dest(i, c)] = q
      sum += q
    }
    params[channels + c] = scale * 6 / 255
    params[c] += 128 * sum * params[channels + c]
  }
  return { packed, params }
}

// Store four spatial taps for each channel in one word. Zero coefficients
// complete the last group of a 3x3 or 5x5 filter. The shader transposes
// four pixels in registers and uses the sign bit to center unsigned bytes.
function byteDepthwise(gpu, x, layer, k, stride) {
  const w = Math.ceil(x.w / stride), h = Math.ceil(x.h / stride)
  const ox = Math.floor(((w - 1) * stride + k - x.w) / 2)
  const oy = Math.floor(((h - 1) * stride + k - x.h) / 2)
  const groups = x.c / 4, taps = k * k, n = Math.ceil(taps / 4)
  const { packed, params } = byteRows(layer, taps, x.c, (i, c) => i * x.c + c,
    (i, c) => ((i >> 2) * x.c + c) * 4 + (i & 3), n * 4 * x.c)
  const output = { w, h, c: x.c, packed: true, buffer: scratch(gpu, 'narrow', w * h * groups) }
  const gather = i => i >= taps ? '0u' : `loadPixel(x+${i%k}u,y+${Math.floor(i/k)}u,g)`
  const dotProducts = repeat(n, i => `{
        let t = vec4u(${[0,1,2,3].map(j => gather(4*i+j)).join(',')});
        let m = weights[${i*groups}u+g];
        ${repeat(4, j => `v[${j}] += dot4I8Packed(pack4xU8((t >> vec4u(${8*j}u)) & vec4u(255u)) ^ 0x80808080u, m[${j}]);`)}
      }`)
  const run = kernel(gpu, `
    @group(0) @binding(0) var<storage,read> src:array<u32>;
    @group(0) @binding(1) var<storage,read> weights:array<vec4u>;
    @group(0) @binding(2) var<storage,read> params:array<vec4f>;
    @group(0) @binding(3) var<storage,read_write> dst:array<u32>;
    fn loadPixel(x:u32,y:u32,g:u32)->u32 {
      if (x >= ${x.w}u || y >= ${x.h}u) { return 0u; }
      return src[g*${x.w*x.h}u+y*${x.w}u+x];
    }
    @compute @workgroup_size(64)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      if (id.x >= ${w*h*groups}u) { return; }
      let g = id.x / ${w*h}u;
      let p = id.x % ${w*h}u;
      let x = p % ${w}u * ${stride}u - ${ox}u;
      let y = p / ${w}u * ${stride}u - ${oy}u;
      var v = vec4i(0);
      ${dotProducts}
      let a = clamp(vec4f(v)*params[g+${groups}u]+params[g],vec4f(0.),vec4f(6.));
      dst[id.x] = pack4xI8(vec4i(round(a*42.5))-vec4i(128));
    }`, [x.buffer, upload(gpu, packed), upload(gpu, params), output.buffer], Math.ceil(w * h * groups / 64))
  return operation(gpu, output, run)
}

// The first 3x3 convolution reads four channels. Keep four groups of
// outputs in registers per invocation so the groups share nine input loads.
// Store each group in a separate plane for adjacent reads in the next pass.
function first(gpu, x, layer, cfg) {
  const w = x.w / 2, h = x.h / 2, groups = 8, lanes = 4
  check(Number.isInteger(w) && Number.isInteger(h) && x.c === 4 && cfg.activation === 'relu6' &&
    cfg.outChannels === 32 && layer.weights.length === 144 * groups && layer.bias.length === 32)
  const output = { w, h, c: 32, planes: true, buffer: scratch(gpu, 'wide', 2 * groups * w * h) }
  const run = kernel(gpu, `
    @group(0) @binding(0) var<storage,read> src:array<V>;
    @group(0) @binding(1) var<storage,read> weights:array<mat4x4h>;
    @group(0) @binding(2) var<storage,read> bias:array<V>;
    @group(0) @binding(3) var<storage,read_write> dst:array<V>;
    @compute @workgroup_size(16,8)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      if (id.x >= ${w}u || id.y >= ${h}u) { return; }
      let base = 2u*(id.x+id.y*${x.w}u);
      let g = id.z*${lanes}u;
      ${repeat(lanes, j => `var v${j} = bias[g+${j}u];`)}
      ${repeat(9, k => {
        const dx = k % 3, dy = Math.floor(k / 3)
        const guard = [dx === 2 && `id.x+1u<${w}u`, dy === 2 && `id.y+1u<${h}u`].filter(Boolean)
        return `${guard.length ? 'if (' + guard.join(' && ') + ')' : ''} {
          let pix = src[base+${dy*x.w+dx}u];
          ${repeat(lanes, j => `v${j} += weights[g+${k*groups+j}u]*pix;`)}
        }`
      })}
      let p = id.y*${w}u+id.x;
      ${repeat(lanes, j => `dst[(g+${j}u)*${w*h}u+p] = clamp(v${j},V(0),V(6));`)}
    }`, [x.buffer, gpu.upload(layer.weights).buffer, gpu.upload(layer.bias).buffer, output.buffer],
    Math.ceil(w / 16), Math.ceil(h / 8), groups / lanes)
  return operation(gpu, output, run)
}

// Each depthwise result feeds a single projection. Emit the packed
// activation directly to avoid another read, conversion and full-size write.
function depthwise(gpu, x, layer, config) {
  const { kernel: side, stride, padding } = config
  check((side === 3 || side === 5) && (stride === 1 || stride === 2) &&
    (padding === 'same' || (stride === 1 && padding === (side - 1) / 2)) &&
    config.activation === 'relu6' && !x.packed && x.c % 4 === 0 &&
    layer.weights.length === side * side * x.c && layer.bias.length === x.c)
  if (x.bytes) return byteDepthwise(gpu, x, layer, side, stride)
  // The stem has no expansion. Keep its original floating-point inputs.
  check(x.planes && side === 3 && stride === 1 && padding === 1)
  const { w, h } = x, groups = x.c / 4
  const output = { w, h, c: x.c, packed: true, buffer: scratch(gpu, 'narrow', w * h * groups) }
  const run = kernel(gpu, `
    @group(0) @binding(0) var<storage,read> src:array<V>;
    @group(0) @binding(1) var<storage,read> weights:array<V>;
    @group(0) @binding(2) var<storage,read> bias:array<V>;
    @group(0) @binding(3) var<storage,read_write> dst:array<u32>;
    @compute @workgroup_size(16,8)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      if (id.x >= ${w}u || id.y >= ${h}u) { return; }
      let p = id.z*${w*h}u+id.y*${w}u+id.x;
      var v = bias[id.z];
      ${repeat(9, k => {
        const dx = k % 3 - 1, dy = Math.floor(k / 3) - 1, delta = dy * w + dx
        const guard = [dx < 0 && 'id.x>0u', dx > 0 && `id.x+1u<${w}u`,
          dy < 0 && 'id.y>0u', dy > 0 && `id.y+1u<${h}u`].filter(Boolean)
        return `${guard.length ? 'if (' + guard.join(' && ') + ')' : ''} {
          v += src[p${delta < 0 ? '-' : '+'}${Math.abs(delta)}u]*weights[${k*groups}u+id.z];
        }`
      })}
      dst[p] = pack4xI8(vec4i(round(vec4f(clamp(v,V(0),V(6))) * 42.5)) - vec4i(128));
    }`, [x.buffer, gpu.upload(layer.weights).buffer, gpu.upload(layer.bias).buffer, output.buffer],
    Math.ceil(w / 16), Math.ceil(h / 8), groups)
  return operation(gpu, output, run)
}

// Interpolate from the low branch while packing it for the first convolution.
// The first convolution in each decoder block merges a ReLU6 tensor and
// a signed skip tensor. The second convolution has only the first branch.
// Border entries encode zero in each branch's own integer format.
function decoder(gpu, low, high, layer) {
  const { w, h } = low, a = low.c / 4, b = high ? high.c / 4 : 0
  const groups = a + b, out = layer.bias.length / 4
  const skips = gpu.xl ? { 8: 8, 16: 12, 32: 34 } : { 8: 6, 16: 10 }
  check(w % 2 === 0 && !low.packed && Object.hasOwn(skips, out))
  if (high) {
    check(low.deferred && low.w === high.w && low.h === high.h && !high.packed &&
      a === 2 * out && b === skips[out])
  } else check(a === out)
  const params = coefficients(gpu, layer, a, b, 9)
  const plane = (w + 2) * (h + 2), count = plane * groups
  // Initialize the border once. The first pass writes the entire interior
  // in the second pass's packed format, keeping the FP16 rounding step.
  if (!high) check(low.padded && low.buffer.size === count * 4)
  // The merge reads the previous narrow result into the wide workspace.
  // Its second filter can then overwrite the previous narrow result.
  const packed = high ? scratch(gpu, 'wide', count) : low.buffer
  const output = high ? {
    w, h, c: out * 4, padded: true,
    buffer: upload(gpu, new Uint32Array(plane * out).fill(0x80808080))
  } : { w, h, c: out * 4, buffer: scratch(gpu, 'narrow', 2 * w * h * out) }
  const pack = !high ? undefined : kernel(gpu, `
    @group(0) @binding(0) var<storage,read> lo:array<V>;
    @group(0) @binding(1) var<storage,read_write> dst:array<u32>;
    @group(0) @binding(2) var<storage,read> hi:array<V>;
    @compute @workgroup_size(128)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      let pos = id.x;
      if (pos >= ${count}u) { return; }
      let g = pos / ${plane}u;
      let x = pos % ${w+2}u - 1u;
      let y = (pos % ${plane}u) / ${w+2}u - 1u;
      let p = y * ${w}u + x;
      let inside = x < ${w}u && y < ${h}u;
      if (g < ${a}u) {
        var u = vec4i(-128);
        if (inside) {
          let xy=vec2u(x,y);
          let r=xy/2u;
          let t=vec2u(clamp(vec2i(r)+2*vec2i(xy%2u)-vec2i(1),vec2i(0),vec2i(${w/2-1},${h/2-1})));
          let left=.75*vec4f(lo[g*${w*h/4}u+r.y*${w/2}u+r.x])+.25*vec4f(lo[g*${w*h/4}u+r.y*${w/2}u+t.x]);
          let right=.75*vec4f(lo[g*${w*h/4}u+t.y*${w/2}u+r.x])+.25*vec4f(lo[g*${w*h/4}u+t.y*${w/2}u+t.x]);
          u += vec4i(round(vec4f(V(.75*left+.25*right))*42.5));
        }
        dst[pos] = pack4xI8(u);
      } else {
        var u = vec4i(0);
        if (inside) {
          let v = vec4f(hi[(g-${a}u)*${w*h}u+p]) * ${127 / skipRange(b)};
          u = vec4i(round(clamp(v, vec4f(-127.), vec4f(127.))));
        }
        dst[pos] = pack4xI8(u);
      }
    }`, [low.buffer, packed, high.buffer], Math.ceil(count / 128))
  // Each row of two adjacent 3x3 windows spans four words per plane.
  // Both x and the padded stride are even, so two aligned loads suffice.
  // Accumulate the shared taps as integers before applying each scale.
  const branch = (from, to, name) => `
    for (var g=${from}u; g<${to}u; g++) {
      let index = (p+g*${plane}u)/2u;
      let left = src[index];
      let right = src[index+1u];
      let t0 = left.x;
      let t1 = left.y;
      let t2 = right.x;
      let t3 = right.y;
      ${repeat(3, i => `{
        let m = weights[base+g+${i*out*groups}u];
        ${name}0 += ${dot('t'+i)};
        ${name}1 += ${dot('t'+(i+1))};
      }`)}
    }`
  // Each invocation handles two adjacent pixels. Schedule Small as a
  // linear list of pairs only where it saves whole 64-thread workgroups.
  // Preserve the two XL layouts and all channel accumulation orders.
  const flat = gpu.xl ? gpu.xl.flat : Math.ceil(w * h / 128) < Math.ceil(w / 16) * Math.ceil(h / 8)
  const run = kernel(gpu, `
    @group(0) @binding(0) var<storage,read> src:array<vec2u>;
    @group(0) @binding(1) var<storage,read> weights:array<vec4u>;
    @group(0) @binding(2) var<storage,read> params:array<vec4f>;
    @group(0) @binding(3) var<storage,read_write> dst:array<${high ? 'u32' : 'V'}>;
    @compute @workgroup_size(${flat ? '64,1' : '8,8'})
    fn main(@builtin(global_invocation_id) id:vec3u) {
      let x = ${flat ? `(id.x % ${w/2}u)` : 'id.x'} * 2u;
      let y = ${flat ? `id.x / ${w/2}u` : 'id.y'};
      if (x >= ${w}u || y >= ${h}u) { return; }
      ${repeat(2, i => `var a${i}=vec4i(0); var b${i}=vec4i(0);`)}
      for (var row=0u; row<3u; row++) {
        let p = (y+row)*${w+2}u+x;
        let base = (row*${3*out}u+id.z)*${groups}u;
        ${branch(0, a, 'a')}
        ${high ? branch(a, groups, 'b') : ''}
      }
      let i = ${high ? `(y+1u)*${w+2}u+x+1u+id.z*${plane}u` : `id.z*${w*h}u+y*${w}u+x`};
      ${repeat(2, j => `{
        let result = params[id.z] + vec4f(a${j})*params[${out}u+id.z]
          ${high ? `+ vec4f(b${j})*params[${2*out}u+id.z]` : ''};
        let channel = V(clamp(result,vec4f(0.),vec4f(6.)));
        dst[i+${j}u] = ${high ? 'pack4xI8(vec4i(round(vec4f(channel)*42.5))-vec4i(128))' : 'channel'};
      }`)}
    }`, [packed, ...params, output.buffer],
    flat ? Math.ceil(w * h / 128) : Math.ceil(w / 16), flat ? 1 : Math.ceil(h / 8), out)
  return operation(gpu, output, run, pack)
}

// At exactly 2x, the interpolation weights are always 3/4 and 1/4.
// The final upsampling convolution shares each sample across 16 outputs.
function upsample(gpu, input, cfg, layer) {
  const { w, h, c } = input, groups = c / 4
  check(!input.packed && cfg.outH === h * 2 && cfg.outW === w * 2)
  // A plain 2x resize has just one reader. Let that shader
  // interpolate directly from the original buffer. The logical dimensions
  // double here but the buffer keeps the original spatial resolution.
  if (!layer) {
    check((gpu.xl && c === 256) || c === 128 || c === 64 || c === 32 || (c === 4 && input.pair))
    return { output: { w: w * 2, h: h * 2, c, deferred: true, buffer: input.buffer }, run() {} }
  }
  check(c === 32 && cfg.outChannels === c && cfg.activation === 'relu6' &&
    layer.bias.length === c && layer.weights.length === c * c)
  const output = { w: 2 * w, h: 2 * h, c, buffer: scratch(gpu, 'wide', 2 * w * h * c) }
  const buffers = [input.buffer, gpu.upload(layer.weights).buffer, gpu.upload(layer.bias).buffer]
  const run = kernel(gpu, `
    @group(0) @binding(0) var<storage,read> src:array<V>;
    @group(0) @binding(1) var<storage,read> weights:array<mat4x4h>;
    @group(0) @binding(2) var<storage,read> bias:array<V>;
    @group(0) @binding(${buffers.length}) var<storage,read_write> dst:array<V>;
    @compute @workgroup_size(8,8)
    fn main(@builtin(global_invocation_id) id:vec3u) {
      if (id.x >= ${2*w}u || id.y >= ${2*h}u) { return; }
      let p = id.xy / 2u;
      let q = vec2u(clamp(vec2i(p)+2*vec2i(id.xy%2u)-vec2i(1),vec2i(0),vec2i(${w-1},${h-1})));
      let a = p.y*${w}u+p.x;
      let b = p.y*${w}u+q.x;
      let d = q.y*${w}u+p.x;
      let e = q.y*${w}u+q.x;
      let g = id.z * 4u;
      let pixel = (id.y*${w*2}u+id.x)*${groups}u+g;
      ${repeat(4, i => `var v${i}=bias[g+${i}u];`)}
      for(var i=0u; i<${groups}u; i++) {
        let lo = 0.75*vec4f(src[i*${w*h}u+a]) + 0.25*vec4f(src[i*${w*h}u+b]);
        let hi = 0.75*vec4f(src[i*${w*h}u+d]) + 0.25*vec4f(src[i*${w*h}u+e]);
        let t = V(0.75*lo + 0.25*hi);
        ${repeat(4, i => `v${i}+=weights[(g+${i}u)*${groups}u+i]*t;`)}
      }
      ${repeat(4, i => `dst[pixel+${i}u]=clamp(v${i},V(0),V(6));`)}
    }`, [...buffers, output.buffer], Math.ceil(w / 4), Math.ceil(h / 4), groups / 4)
  return operation(gpu, output, run)
}

// Interpolate and pack a 16x16 tile of 32 features with a one-pixel halo.
// Eight words per pixel take 10,368 bytes in workgroup memory. Every
// invocation must reach the barrier before any per-pixel bounds check.
// Border samples encode real zero in the signed format.
function byteHead(gpu, x, layer) {
  const { w, h } = x
  check(x.deferred && x.c === 32)
  const { packed, params } = byteRows(layer, 288, 2, (i, c) => i * 2 + c,
    (i, c) => (i >> 2) * 8 + c * 4 + (i & 3), 576)
  const output = { w, h, c: 4, pair: true, buffer: scratch(gpu, 'narrow', w * h) }
  const run = kernel(gpu, `
    @group(0) @binding(0) var<storage,read> src:array<V>;
    @group(0) @binding(1) var<storage,read> weights:array<vec2u>;
    @group(0) @binding(2) var<storage,read> params:array<vec2f>;
    @group(0) @binding(3) var<storage,read_write> dst:array<vec2h>;
    var<workgroup> feature:array<u32,2592>;
    @compute @workgroup_size(16,16)
    fn main(@builtin(global_invocation_id) id:vec3u,@builtin(local_invocation_id) local:vec3u) {
      for(var i=local.y*16u+local.x;i<2592u;i+=256u) {
        let uv=id.xy-local.xy+vec2u(i/8u%18u,i/144u)-vec2u(1u);
        var word=0x80808080u;
        if(uv.x<${w}u && uv.y<${h}u) {
          let p=uv/2u;
          let q=vec2u(clamp(vec2i(p)+2*vec2i(uv%2u)-vec2i(1),vec2i(0),vec2i(${w/2-1},${h/2-1})));
          let a=(p.y*${w/2}u+p.x)*8u+i%8u;
          let b=(p.y*${w/2}u+q.x)*8u+i%8u;
          let d=(q.y*${w/2}u+p.x)*8u+i%8u;
          let e=(q.y*${w/2}u+q.x)*8u+i%8u;
          let lo=.75*vec4f(src[a])+.25*vec4f(src[b]);
          let hi=.75*vec4f(src[d])+.25*vec4f(src[e]);
          word=pack4xI8(vec4i(round(vec4f(V(.75*lo+.25*hi))*42.5))-vec4i(128));
        }
        feature[i]=word;
      }
      workgroupBarrier();
      if (id.x >= ${w}u || id.y >= ${h}u) { return; }
      var v = vec2i(0);
      for (var k=0u; k<9u; k++) {
        let p=((local.y+k/3u)*18u+local.x+k%3u)*8u;
        for(var j=0u;j<8u;j++) {
          let a=feature[p+j];
          let m = weights[8u*k+j];
          v += vec2i(dot4I8Packed(a,m.x),dot4I8Packed(a,m.y));
        }
      }
      let z = max(vec2f(0.),params[0]+vec2f(v)*params[1]);
      dst[id.y*${w}u+id.x] = vec2h(z);
    }`, [x.buffer, upload(gpu, packed), upload(gpu, params), output.buffer], Math.ceil(w / 16), Math.ceil(h / 16))
  return operation(gpu, output, run)
}

// The model stores two features in four lanes. Retain the two useful lanes
// only. Reconstruct at output size in shared memory for the 3x3 final pass.
function head(gpu, input, layer, rgb) {
  const { w, h, c } = input
  check(input.deferred && c === 4 && rgb.w === w && rgb.h === h && layer.bias.length === 1 && layer.weights.length === 72)
  const output = gpu.tensor(h, w, 1)
  const bias = new Uint16Array(4)
  bias.set(layer.bias)
  const buffers = [input.buffer, gpu.upload(layer.weights).buffer, gpu.upload(bias).buffer, rgb.buffer]
  const run = kernel(gpu, `
    @group(0) @binding(0) var<storage,read> src:array<vec2h>;
    @group(0) @binding(1) var<storage,read> weights:array<V>;
    @group(0) @binding(2) var<storage,read> bias:array<V>;
    @group(0) @binding(3) var<storage,read> rgb:array<V>;
    @group(0) @binding(${buffers.length}) var<storage,read_write> dst:array<f16>;
    var<workgroup> tile:array<vec2h,324>;
    @compute @workgroup_size(16,16)
    fn main(@builtin(global_invocation_id) id:vec3u,@builtin(local_invocation_id) local:vec3u) {
      for(var i=local.y*16u+local.x;i<324u;i+=256u){
        let xy=id.xy-local.xy+vec2u(i%18u,i/18u)-vec2u(1u);
        if (xy.x<${w}u && xy.y<${h}u) {
          let p=xy/2u;
          let q=vec2u(clamp(vec2i(p)+2*vec2i(xy%2u)-vec2i(1),vec2i(0),vec2i(${w/2-1},${h/2-1})));
          let lo=.75*vec2f(src[p.y*${w/2}u+p.x])+.25*vec2f(src[p.y*${w/2}u+q.x]);
          let hi=.75*vec2f(src[q.y*${w/2}u+p.x])+.25*vec2f(src[q.y*${w/2}u+q.x]);
          tile[i]=vec2h(.75*lo+.25*hi);
        }
      }
      workgroupBarrier();
      if (id.x >= ${w}u || id.y >= ${h}u) { return; }
      var v = bias[0].x;
      ${repeat(9, i => `{
        let x = id.x + ${i%3}u - 1u;
        let y = id.y + ${Math.floor(i/3)}u - 1u;
        if (x < ${w}u && y < ${h}u) {
          let p = y * ${w}u + x;
          v += dot(weights[${i}].xy, tile[(local.y+${Math.floor(i/3)}u)*18u+local.x+${i%3}u]);
          v += dot(weights[${i+9}].xyz, rgb[p].xyz);
        }
      }`)}
      dst[id.y*${w}u+id.x] = 1./(1.+exp(-v));
    }`, [...buffers, output.buffer], Math.ceil(w / 16), Math.ceil(h / 16))
  return operation(gpu, output, run)
}

// Install before building a Small TierModel, while the canvas still has
// the network dimensions. Unsupported devices keep the stock WebGPU graph.
export function installIntegerKernels(backend, jobs) {
  const { canvas } = backend
  if (variants.get(Math.max(canvas.width, canvas.height)) !== Math.min(canvas.width, canvas.height)) return false
  return installPackedGraph(backend, jobs)
}

// The XL operators live in a separate, lazy-loaded module. Both graphs use
// the same compiler, quantization, decoder and intermediate buffer allocator.
export { repeat, scratch, kernel, operation, dot }

export function installPackedGraph(backend, jobs, xl) {
  const gpu = Object.create(backend)
  const { device, canvas, ops } = gpu
  if (gpu.dtype !== 'f16' || !device.features.has('shader-f16') || !globalThis.Float16Array ||
      !globalThis.navigator?.gpu?.wgslLanguageFeatures?.has('packed_4x8_integer_dot_product')) return false
  gpu.xl = xl
  gpu.pipelines = new Map()
  gpu.scratch = {}
  gpu.pending = device.createComputePipelineAsync && jobs
  const { Conv2d, DownAdapter } = ops
  const skip = output => ({ output, run() {} })
  ops.DownAdapter = (x, first, second, cfg) => {
    const scale = xl ? 2 : 1
    check(scale * x.w === canvas.width && scale * x.h === canvas.height && x.c === 4 && cfg.stride === 2)
    return DownAdapter(x, first, second, cfg)
  }
  ops.DepthwiseConv2d = (x, layer, cfg) => depthwise(gpu, x, layer, cfg)
  ops.ProjResidual = (x, residual, layer) => pointwise(gpu, x, layer, residual, false)
  ops.ConcatConv2d = (x, skip, layer) => decoder(gpu, x, skip, layer)
  ops.Conv2d = (x, layer, cfg) => {
    if (xl && cfg.kernel === 3 && cfg.stride === 2 && cfg.padding === 1) return xl.stem(gpu, x, layer, cfg)
    if (cfg.kernel === 1 && cfg.stride === 1 && cfg.padding === 0) {
      // TierModel consumes featLowRes. The standalone mask is unused.
      if (cfg.outChannels === 4 && cfg.activation === 'none') return skip(x)
      check((cfg.activation === 'relu6' || cfg.activation === 'none') && cfg.outChannels === layer.bias.length)
      return pointwise(gpu, x, layer, null, cfg.activation === 'relu6')
    }
    if (cfg.kernel === 3 && cfg.stride === 1 && cfg.padding === 1 && cfg.activation === 'relu6') {
      return decoder(gpu, x, null, layer)
    }
    if (cfg.kernel === 3 && cfg.stride === 2 && cfg.padding === 'same') return first(gpu, x, layer, cfg)
    return Conv2d(x, layer, cfg)
  }
  ops.UpsampleSigmoid = skip
  ops.BilinearUpsample = (x, cfg) => upsample(gpu, x, cfg)
  ops.UpsampleConv1x1 = (x, layer, cfg) => upsample(gpu, x, cfg, layer)
  ops.ConvExpand = (x, layer) => byteHead(gpu, x, layer)
  if (xl) {
    ops.CatConv6to2 = (x, detail, layer) => xl.head(gpu, x, detail, layer, true)
    ops.UpFinal = (x, rgb, layer) => xl.head(gpu, x, rgb, layer, false)
  } else ops.UpFinal = (x, rgb, layer) => head(gpu, x, layer, rgb)
  return true
}
