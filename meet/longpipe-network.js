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

// Specialize only after the protected image is visible. Queue one program
// at a time, poll without blocking, and retain the generic program on failure.
function specialize(gl, operations, extension) {
  let pending
  let vertex
  return () => {
    if (pending) {
      const { op, program } = pending
      if (!gl.getProgramParameter(program, extension.COMPLETION_STATUS_KHR)) return true
      if (gl.getProgramParameter(program, gl.LINK_STATUS)) {
        gl.deleteProgram(op.program)
        if (op.glCache) gl.deleteFramebuffer(op.glCache.fbo)
        op.glCache = null
        op.program = program
        op.uniformInts = {}
      } else gl.deleteProgram(program)
      pending = null
    }
    const op = operations.pop()
    if (!op) return false
    // Reuse the vendor vertex shader, including its vertex count and layout.
    vertex ??= gl.getAttachedShaders(op.program)?.find(s => gl.getShaderParameter(s, gl.SHADER_TYPE) === gl.VERTEX_SHADER)
    if (!vertex) return false
    let source = op.shader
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
    pending = { op, program }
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

export function createNetwork(gpu, input, weights, config, lib, pass, target, sampler) {
  const { gl } = gpu
  const stock = () => new lib.TierModel(gpu, input, weights.base, weights.wrapper, config.wrapper, config.base)
  const variant = config.wrapper?.variant
  if (variant !== 'A' && variant !== 'E') return stock()
  const operations = []
  const parallel = gl.getExtension('KHR_parallel_shader_compile')
  const extension = Math.max(input.w, input.h) >= 640 && parallel
  const ops = { ...gpu.ops }
  if (extension) {
    for (const name of ['Conv2d', 'DepthwiseConv2d', 'ProjResidual', 'ConcatConv2d', 'ConvExpand']) {
      ops[name] = (...args) => {
        const op = gpu.ops[name](...args)
        if (op.shader && op.program && op.uniformInts && Object.keys(op.uniformInts).length) operations.push(op)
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
    const output = gpu.tensor(detail.h, detail.w, 4)
    const destination = target(gl, output.texture, detail.w, detail.h)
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
  const backend = Object.create(gpu)
  backend.ops = ops
  const build = () => new lib.TierModel(backend, input, weights.base, weights.wrapper, config.wrapper, config.base)
  let model
  if (parallel) {
    try { model = batchLinks(gpu, build) }
    catch { return stock() }
  } else model = build()
  if (extension) model.optimize = specialize(gl, operations, extension)
  return model
}
