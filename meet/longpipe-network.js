// WebGL operators for the pinned Longpipe Small and XL graphs. The original
// operators are still available on devices without the needed shader support.
function coefficients(values, length) {
  if (!(values instanceof Uint16Array) || values.length !== length) throw Error('Unexpected decoder weights')
  // The weights are binary16 bit patterns. Avoid requiring Float16Array on
  // browsers that support WebGL 2 but do not expose half floats to scripts.
  return Float32Array.from(values, bits => {
    const fraction = bits & 1023, exponent = (bits >> 10) & 31
    if (exponent === 31) throw Error('Invalid decoder weights')
    const value = exponent ? (1024 + fraction) * 2 ** (exponent - 25) : fraction * 2 ** -24
    return bits & 32768 ? -value : value
  })
}

// The last one or two bilinear enlargements feed a 3x3 convolution each.
// Read the smaller texture with linear filtering in the convolution itself.
// Keep the kernels as uniforms so programs work across models and shapes.
function head(gl, pass, params, intermediate) {
  const n = intermediate ? 27 : 18
  const weights = coefficients(params.weights, n * 4)
  const bias = coefficients(params.bias, intermediate ? 2 : 1)
  const shader = pass(gl, `
    uniform vec4 coefficients[${n}];
    uniform vec2 bias;
    void main() {
      ivec2 size = textureSize(matte, 0);
      ivec2 pixel = ivec2(gl_FragCoord.xy);
      vec2 sum = bias;
      for (int i = 0; i < 9; i++) {
        ivec2 q = pixel + ivec2(i % 3 - 1, i / 3 - 1);
        if (any(lessThan(q, ivec2(0))) || any(greaterThanEqual(q, size))) continue;
        vec2 a = textureLod(source, (vec2(q) + .5) / vec2(size), 0.).xy;
        vec4 b = texelFetch(matte, q, 0);
        ${intermediate ? `
          sum += mat2(coefficients[3*i]) * a;
          sum += mat2(coefficients[3*i+1]) * b.xy;
          sum += mat2(coefficients[3*i+2]) * b.zw;` : `
          sum.x += dot(coefficients[i].xy, a) + dot(coefficients[i+9].xyz, b.rgb);`}
      }
      result = ${intermediate ? 'vec4(max(sum, vec2(0.)), 0., 0.)' : 'vec4(1./(1.+exp(-sum.x)), 0., 0., 0.)'};
    }`)
  gl.uniform4fv(shader.uniform('coefficients[0]'), weights)
  gl.uniform2f(shader.uniform('bias'), bias[0], bias[1] ?? 0)
  return shader
}

function packedMatrix(op, name, values) {
  const u = op.uniformInts
  const inputs = name === 'ConcatConv2d' ? u.u_a_groups + u.u_b_groups : u.u_in_c_groups
  const taps = name === 'ConcatConv2d' ? 9 : name === 'ProjResidual' ? 1 : u.u_kernel_h * u.u_kernel_w
  const width = 2 * inputs, height = taps * u.u_out_c_groups
  const slot = op.samplers?.find(s => s.name === 'u_weights')
  if (!slot?.texture || !(values instanceof Uint16Array) || values.byteOffset % 4 ||
      !Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 ||
      values.length !== width * height * 8) return

  // Only replace the exact four loads of the pinned 4 × 4 operator.
  const declaration = 'uniform sampler2D u_weights;'
  const block = op.shader.match(/int base = i \* 4;\s*mat4 w = mat4\([^;]+;/)?.[0]
  const row = name === 'ProjResidual' ? 'o_group' : 'w_row'
  const loads = ['base', 'base+1', 'base+2', 'base+3'].map(x =>
    `texelFetch(u_weights,ivec2(${x},${row}),0)`)
  if (!op.shader.includes(declaration) ||
      block?.replace(/\s/g, '') !== `intbase=i*4;mat4w=mat4(${loads.join(',')});`) return

  // Each 32-bit lane contains two original half floats. Keep the product,
  // the accumulator and the traversal order of the floating point shader.
  const shader = op.shader.replace(declaration, 'uniform highp usampler2D u_weights;')
    .replace(block, `uvec4 a01 = texelFetch(u_weights, ivec2(i * 2, ${row}), 0);
        uvec4 a23 = texelFetch(u_weights, ivec2(i * 2 + 1, ${row}), 0);
        mat4 w = mat4(
          vec4(unpackHalf2x16(a01.x), unpackHalf2x16(a01.y)),
          vec4(unpackHalf2x16(a01.z), unpackHalf2x16(a01.w)),
          vec4(unpackHalf2x16(a23.x), unpackHalf2x16(a23.y)),
          vec4(unpackHalf2x16(a23.z), unpackHalf2x16(a23.w)));`)
  return { shader, slot, width, height, values }
}

function testMatrix(gl, op, program, matrix) {
  // Exercise the new program on a private 1 × 1 target. Neither the current
  // operator nor its output can see a partial upload or a failed first draw.
  const { slot, width, height, values } = matrix
  const probe = Object.create(Object.getPrototypeOf(op))
  let texture, ready
  try {
    texture = gl.createTexture()
    if (!texture) return
    gl.bindTexture(gl.TEXTURE_2D, texture)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST)
    const words = new Uint32Array(values.buffer, values.byteOffset, values.length / 2)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32UI, width, height, 0, gl.RGBA_INTEGER, gl.UNSIGNED_INT, words)
    if (gl.getError() !== gl.NO_ERROR) return

    probe.backend = op.backend
    probe.program = program
    probe.uniformInts = {}
    probe.uniformFloats = {}
    probe.samplers = op.samplers.map(s => s === slot ? { name: s.name, texture } : s)
    probe.dispatch = [1, 1]
    probe.output = op.backend.tensor(1, 1, 4)
    if (!probe.output.texture) return
    probe.run()
    if (gl.getError() !== gl.NO_ERROR || !probe.glCache?.fbo || gl.isContextLost()) return
    ready = true
    return probe.samplers
  } catch {
    // The original program and texture still form a complete pair.
  } finally {
    gl.activeTexture(gl.TEXTURE0)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    if (probe.glCache?.fbo) gl.deleteFramebuffer(probe.glCache.fbo)
    if (probe.output?.texture) gl.deleteTexture(probe.output.texture)
    if (texture && !ready) gl.deleteTexture(texture)
    if (!ready) gl.getError()
  }
}

// Specialize only after the protected image is visible. Queue one program
// at a time, poll without blocking, and retain the generic program on failure.
function specialize(gl, operations, extension) {
  let pending
  let vertex
  return () => {
    if (pending) {
      const { op, program, matrix } = pending
      if (!gl.getProgramParameter(program, extension.COMPLETION_STATUS_KHR)) return true
      const linked = gl.getProgramParameter(program, gl.LINK_STATUS)
      const samplers = linked && matrix && testMatrix(gl, op, program, matrix)
      if (linked && (!matrix || samplers)) {
        const previous = op.program, cache = op.glCache
        op.program = program
        op.glCache = null
        op.uniformInts = {}
        if (matrix) {
          op.samplers = samplers
          gl.deleteTexture(matrix.slot.texture)
        }
        gl.deleteProgram(previous)
        if (cache) gl.deleteFramebuffer(cache.fbo)
      } else gl.deleteProgram(program)
      // One driver failure is enough. Let the remaining layers specialize
      // normally without retrying the same texture or shader capability.
      if (matrix && !samplers) {
        for (const entry of operations) entry.values = null
      }
      pending = null
    }
    const entry = operations.pop()
    if (!entry) return false
    const { op, name, values } = entry
    const matrix = values && packedMatrix(op, name, values)
    // Reuse the vendor vertex shader, including its vertex count and layout.
    vertex ??= gl.getAttachedShaders(op.program)?.find(s => gl.getShaderParameter(s, gl.SHADER_TYPE) === gl.VERTEX_SHADER)
    if (!vertex) return false
    let source = matrix?.shader ?? op.shader
    for (const [name, value] of Object.entries(op.uniformInts)) {
      const match = new RegExp('uniform\\s+int\\s+' + name + '\\s*;')
      if (!Number.isInteger(value) || !match.test(source)) return operations.length > 0
      source = source.replace(match, 'const int ' + name + ' = ' + value + ';')
    }
    const fragment = gl.createShader(gl.FRAGMENT_SHADER)
    const program = gl.createProgram()
    if (!fragment || !program) {
      if (fragment) gl.deleteShader(fragment)
      if (program) gl.deleteProgram(program)
      operations.length = 0
      return false
    }
    gl.shaderSource(fragment, source)
    gl.compileShader(fragment)
    gl.attachShader(program, vertex)
    gl.attachShader(program, fragment)
    gl.deleteShader(fragment)
    gl.linkProgram(program)
    pending = { op, program, matrix }
    return true
  }
}

// The pinned vendor graph queries compile and link status synchronously
// after every layer. Let the driver see all the programs before waiting.
// A successful link also validates both attached shaders. This adapter is
// local to construction and is removed before any model can be executed.
function batchLinks(gpu, build) {
  const gl = gpu.gl
  const programs = []
  const adapter = {
    getShaderParameter(shader, key) {
      return key === gl.COMPILE_STATUS || gl.getShaderParameter(shader, key)
    },
    getProgramParameter(program, key) {
      if (key !== gl.LINK_STATUS) return gl.getProgramParameter(program, key)
      programs.push(program)
      return true
    }
  }
  gpu.gl = new Proxy(adapter, {
    get(target, name) {
      if (Object.hasOwn(target, name)) return target[name]
      const value = gl[name]
      return target[name] = typeof value === 'function' ? value.bind(gl) : value
    }
  })
  try {
    const model = build()
    for (const program of programs) {
      if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error('Network program failed to link')
    }
    return model
  } catch (error) {
    for (const program of programs) gl.deleteProgram(program)
    throw error
  } finally {
    gpu.gl = gl
  }
}

// Only recycle hidden planes that feed exactly one adjacent operation.
// The packaged encoder alternates expansion and depthwise outputs. Keep
// their pools separate so a draw never samples its own render target.
function reuseHidden(gl, steps) {
  const slots = new Map(), readers = new Map()
  for (const { op } of steps) {
    for (const { texture } of op.samplers ?? []) readers.set(texture, (readers.get(texture) ?? 0) + 1)
  }
  for (const [i, { op, name, options }] of steps.entries()) {
    const expand = name === 'Conv2d' && options?.kernel === 1 && options.activation === 'relu6'
    if (!expand && name !== 'DepthwiseConv2d') continue
    const next = steps[i + 1]
    const out = op.output
    if (!out?.texture || !out.texW || !out.texH || !op.samplers || !next?.op.samplers ||
        next.input !== out || readers.get(out.texture) !== 1 || op.glCache || next.op.glCache) continue
    const sampler = next.op.samplers.find(s => s.texture === out.texture)
    if (!sampler) continue
    const key = `${name}:${out.texW}x${out.texH}`
    const shared = slots.get(key)
    if (!shared) {
      slots.set(key, out.texture)
    } else if (shared !== next.op.output?.texture && !op.samplers.some(s => s.texture === shared)) {
      const original = out.texture
      out.texture = sampler.texture = shared
      gl.deleteTexture(original)
    }
  }
}

export function createNetwork(gpu, input, weights, config, lib, pass, target, sampler) {
  const { gl } = gpu
  const stock = () => new lib.TierModel(gpu, input, weights.base, weights.wrapper, config.wrapper, config.base)
  const variant = config.wrapper?.variant
  if (variant !== 'A' && variant !== 'E') return stock()
  const operations = []
  const parallel = gl.getExtension('KHR_parallel_shader_compile')
  const extension = Math.max(input.w, input.h) >= 640 && parallel
  const ops = { ...gpu.ops }
  // Keep the existing smaller grids. A second layout saves little there.
  const compact = Math.max(input.w, input.h) >= 640 && gpu.dtype === 'f16' &&
    typeof gl.R16F === 'number' && typeof gl.RG16F === 'number' && gl.getExtension('EXT_color_buffer_float')
  if (extension) {
    // Only the desktop HD and XL tiers use these mask dimensions. A direct
    // view of the uploaded binary16 pairs requires little-endian storage.
    const w = Math.max(input.w, input.h), h = Math.min(input.w, input.h)
    const supported = variant === 'A' ? w === 640 && h === 384 :
      (w === 1024 && h === 640) || (w === 1280 && h === 768)
    const paired = supported && gpu.dtype === 'f16' && typeof gl.RGBA32UI === 'number' &&
      new Uint8Array(Uint16Array.of(1).buffer)[0] === 1
    for (const name of ['Conv2d', 'DepthwiseConv2d', 'ProjResidual', 'ConcatConv2d', 'ConvExpand']) {
      ops[name] = (...args) => {
        const op = gpu.ops[name](...args)
        if (op.shader && op.program && op.uniformInts && Object.keys(op.uniformInts).length) {
          const matrix = paired && (name === 'Conv2d' || name === 'ProjResidual' || name === 'ConcatConv2d')
          const values = matrix ? args[name === 'Conv2d' ? 1 : 2]?.weights : null
          operations.push({ op, name, values })
        }
        return op
      }
    }
  }

  // TierModel reads featLowRes, before the base model's standalone mask.
  // Skip its two unused passes, including shader and texture allocation.
  const conv = ops.Conv2d
  const skip = output => ({ output, run() {} })
  ops.Conv2d = (x, params, options) => params === weights.base.decoder.outputConv
    ? skip(x) : conv(x, params, options)
  ops.UpsampleSigmoid = skip

  let final, middle
  try {
    final = head(gl, pass, weights.wrapper.upCombine, false)
    if (variant === 'E') middle = head(gl, pass, weights.wrapper.up1Combine, true)
  } catch {
    // A shader compiler may reject the fused kernel. The original model
    // produces the same protected mask and does not require this optimization.
    return stock()
  }
  const fused = shader => (low, detail) => {
    // The intermediate reader only samples xy. History only samples red.
    // Keep the vendor's single-plane dimensions and reduce the attachment.
    let output, destination
    if (compact) {
      const pair = shader === middle
      const allocator = Object.create(gpu)
      allocator.textureFormat = { ...gpu.textureFormat,
        internalFormat: pair ? gl.RG16F : gl.R16F, format: pair ? gl.RG : gl.RED }
      // Scope any format error to this optional attachment. A bad earlier
      // allocation must still stop the graph before its first camera frame.
      if (gl.getError() !== gl.NO_ERROR) throw new Error('GPU network allocation failed')
      try {
        output = allocator.tensor(detail.h, detail.w, 4)
        destination = target(gl, output.texture, detail.w, detail.h)
      } catch (error) {
        if (output) gl.deleteTexture(output.texture)
        const code = gl.getError()
        if (gl.isContextLost() || ![gl.NO_ERROR, gl.INVALID_ENUM, gl.INVALID_VALUE, gl.INVALID_OPERATION].includes(code)) {
          throw error
        }
      }
    }
    if (!destination) {
      output = gpu.tensor(detail.h, detail.w, 4)
      destination = target(gl, output.texture, detail.w, detail.h)
    }
    return { output, run() {
      gl.bindSampler(0, sampler)
      shader.draw(destination, low.texture, detail.texture)
      gl.bindSampler(0, null)
    } }
  }
  // Preserve the 32-channel feature upsample. Only the four-channel
  // decoder outputs can be linearly interpolated in a single texture read.
  ops.BilinearUpsample = (x, size) => x.c === 4 ? skip(x) : gpu.ops.BilinearUpsample(x, size)
  if (middle) ops.CatConv6to2 = fused(middle)
  ops.UpFinal = fused(final)
  const steps = []
  if (compact) {
    for (const [name, make] of Object.entries(ops)) {
      if (typeof make !== 'function') continue
      ops[name] = (...args) => {
        const op = make(...args)
        steps.push({ name, op, input: args[0], options: args[2] })
        return op
      }
    }
  }
  const backend = Object.create(gpu)
  backend.ops = ops
  const build = () => new lib.TierModel(backend, input, weights.base, weights.wrapper, config.wrapper, config.base)
  let model
  if (parallel) {
    try { model = batchLinks(gpu, build) }
    catch { return stock() }
  } else model = build()
  if (compact) reuseHidden(gl, steps)
  if (extension) model.optimize = specialize(gl, operations, extension)
  return model
}
