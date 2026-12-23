import { blurRadius, fineBlur, fineGaussian, gaussian, halfGrid } from './longpipe-kernel.js'
import { detailGLSL } from './longpipe-detail.js'
import { createNetwork } from './longpipe-network.js'

// Keep the source, the network's opacity and the background on one WebGL device.
// Tensors are top-down. Only the final display pass flips the Y coordinate.
const vertex = `
  out vec2 uv;
  void main() {
    uv = vec2(gl_VertexID == 1 ? 2. : 0., gl_VertexID == 2 ? 2. : 0.);
    gl_Position = vec4(2. * uv - 1., 0., 1.);
  }`

function pass(gl, code, vs = vertex) {
  const program = gl.createProgram()
  function attach(type, source) {
    const shader = gl.createShader(type)
    gl.shaderSource(shader, '#version 300 es\nprecision highp float;\n' + source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  attach(gl.VERTEX_SHADER, vs)
  attach(gl.FRAGMENT_SHADER, `
    in vec2 uv;
    uniform highp sampler2D source, matte, backdrop;
    out vec4 result;
    ${code}`)
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('GPU effect shader could not start')
  const uniform = name => gl.getUniformLocation(program, name)
  gl.useProgram(program)
  gl.uniform1i(uniform('source'), 0)
  gl.uniform1i(uniform('matte'), 1)
  gl.uniform1i(uniform('backdrop'), 2)
  return { program, uniform, draw(target, ...textures) {
    gl.useProgram(program)
    gl.bindFramebuffer(gl.FRAMEBUFFER, target?.fbo ?? null)
    gl.viewport(0, 0, target?.w ?? gl.drawingBufferWidth, target?.h ?? gl.drawingBufferHeight)
    gl.bindVertexArray(null)
    for (const [index, texture] of textures.entries()) {
      gl.activeTexture(gl.TEXTURE0 + index)
      gl.bindTexture(gl.TEXTURE_2D, texture)
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    gl.activeTexture(gl.TEXTURE0)
  } }
}

function target(gl, texture, w, h) {
  const fbo = gl.createFramebuffer()
  gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0)
  if (!fbo || gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
    if (fbo) gl.deleteFramebuffer(fbo)
    throw new Error('GPU effect framebuffer unavailable')
  }
  return { fbo, texture, w, h }
}

// Keep the model's inputs in their original color space. Accumulate light
// in linear RGB only for the blur and convert it back after compositing.
const transfer = `
  vec3 decodeSRGB(vec3 c) {
    return mix(pow((c+.055)/1.055,vec3(2.4)),c/12.92,lessThanEqual(c,vec3(.04045)));
  }
  vec3 encodeSRGB(vec3 c) {
    return mix(1.055*pow(max(c,vec3(0.)),vec3(1./2.4))-.055,12.92*c,lessThanEqual(c,vec3(.0031308)));
  }`

// The blur excludes foreground before any convolution.
function downsample(gl, exclude) {
  return pass(gl, `
    uniform vec2 stepUV;
    ${exclude ? transfer : ''}
    vec4 sampleAt(vec2 p) {
      vec3 color = texture(source, p).rgb;
      float coverage = ${exclude ? '1. - texture(matte, p).r' : '1.'};
      ${exclude ? 'color = decodeSRGB(color);' : ''}
      return vec4(color, 1.) * (coverage * coverage);
    }
    void main() {
      vec2 d = vec2(stepUV.x, -stepUV.y);
      result = .25 * (sampleAt(uv + stepUV) + sampleAt(uv - stepUV)
                    + sampleAt(uv + d) + sampleAt(uv - d));
    }`)
}

function backgroundBlur(gl) {
  const isolate = downsample(gl, true)
  // We cannot reinterpret a WebGL camera texture through an sRGB view.
  // Decode before averaging instead. The white-anchored polynomial stays
  // within 0.14 of a code value on an 8-bit round trip.
  const light = pass(gl, `
    uniform vec2 footprint;
    uniform bool quarter;
    vec3 decodeSRGB(vec3 c) {
      vec3 fit = 1. + (c - 1.) * (.99884136 + c * (.97280107 + c * (.39977016 - .10395620 * c)));
      return mix(fit, c / 12.92, lessThanEqual(c, vec3(.04045)));
    }
    vec4 linearBox(ivec2 cell) {
      vec2 size = vec2(textureSize(source, 0));
      vec2 p = (vec2(cell) + .5) * footprint / size;
      float coverage = 1. - textureLod(matte, p, 0.).r;
      if (coverage == 0.) return vec4(0.);
      vec3 sum;
      if (all(equal(footprint, vec2(2.)))) {
        ivec2 q = cell * 2;
        sum = decodeSRGB(texelFetch(source, q, 0).rgb)
            + decodeSRGB(texelFetch(source, q + ivec2(1,0), 0).rgb)
            + decodeSRGB(texelFetch(source, q + ivec2(0,1), 0).rgb)
            + decodeSRGB(texelFetch(source, q + ivec2(1,1), 0).rgb);
      } else {
        // A larger camera can feed a smaller output directly. Cover each
        // cell of the actual source even at fractional scaling ratios.
        vec2 d = .25 * footprint / size;
        vec2 e = vec2(d.x, -d.y);
        sum = decodeSRGB(textureLod(source, p + d, 0.).rgb)
            + decodeSRGB(textureLod(source, p - d, 0.).rgb)
            + decodeSRGB(textureLod(source, p + e, 0.).rgb)
            + decodeSRGB(textureLod(source, p - e, 0.).rgb);
      }
      return vec4(.25 * sum, 1.) * (coverage * coverage);
    }
    void main() {
      ivec2 cell = ivec2(gl_FragCoord.xy);
      if (quarter) {
        cell *= 2;
        result = .25 * (linearBox(cell) + linearBox(cell + ivec2(1,0))
                      + linearBox(cell + ivec2(0,1)) + linearBox(cell + ivec2(1,1)));
      } else result = linearBox(cell);
    }`)
  const quarter = light.uniform('quarter')
  const footprint = light.uniform('footprint')
  const blur = pass(gl, `
    uniform vec2 direction;
    uniform vec4 kernel[13];
    uniform bool stabilize;
    void main() {
      vec4 color = texture(source, uv) * kernel[0].x;
      // Narrow the spread near the person while preserving background strength.
      float radius = 1. - .55 * smoothstep(.02, .92, texture(matte, uv).r);
      for (int i = 1; i <= int(kernel[0].y); i++) {
        vec2 delta = radius * kernel[i].y * direction;
        color += (texture(source, uv + delta) + texture(source, uv - delta)) * kernel[i].x;
      }
      result = color;
      // Same history rejection as the WebGPU vertical filter. Only keep
      // the blurred field well away from current and previous silhouettes.
      if (stabilize && color.a > .998) {
        vec4 old = texelFetch(backdrop, ivec2(gl_FragCoord.xy), 0);
        if (old.a > .998) {
          vec3 d = old.rgb - color.rgb;
          vec3 cost = d * d / (old.rgb + color.rgb + .008);
          float delta = max(cost.r, max(cost.g, cost.b));
          float keep = .67 * (1. - smoothstep(.00025, .0018, delta));
          result.rgb += keep * d;
        }
      }
    }`)
  const stabilize = blur.uniform('stabilize')
  const direction = blur.uniform('direction')
  const sampleStep = isolate.uniform('stepUV')
  const kernel = blur.uniform('kernel[0]')
  let a, b, prior, sigma, last = -Infinity, previousWidth, previousHeight
  function filter(source, matte, width, height, strength, inputWidth, inputHeight) {
    const now = performance.now()
    const quiet = fineBlur(strength)
    const fine = halfGrid(strength)
    const scale = fine ? 2 : 4
    const w = Math.max(2, Math.round(width / scale))
    const h = Math.max(2, Math.round(height / scale))
    if (w !== a?.w || h !== a?.h || quiet !== !!prior) {
      sigma = undefined
      for (const old of [a, b, prior]) {
        if (!old) continue
        gl.deleteFramebuffer(old.fbo)
        gl.deleteTexture(old.texture)
      }
      const buffer = () => {
        const texture = gl.createTexture()
        gl.bindTexture(gl.TEXTURE_2D, texture)
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, w, h)
        return target(gl, texture, w, h)
      }
      a = buffer()
      b = buffer()
      prior = quiet ? buffer() : null
      last = -Infinity
    }
    if (quiet) {
      const cells = fine ? 1 : 2
      gl.useProgram(light.program)
      gl.uniform1i(quarter, fine ? 0 : 1)
      gl.uniform2f(footprint, inputWidth / (cells * w), inputHeight / (cells * h))
      light.draw(a, source, matte)
    } else {
      gl.useProgram(isolate.program)
      gl.uniform2f(sampleStep, .25 / w, .25 / h)
      isolate.draw(a, source, matte)
    }
    gl.useProgram(blur.program)
    const radius = blurRadius(width, height, strength)
    const valid = quiet && radius === sigma && now > last && now - last < 125 &&
      inputWidth === previousWidth && inputHeight === previousHeight
    last = now
    previousWidth = inputWidth
    previousHeight = inputHeight
    if (radius !== sigma) {
      sigma = radius
      gl.uniform4fv(kernel, fine ? fineGaussian(radius) : gaussian(radius))
    }
    gl.uniform2f(direction, 1 / w, 0)
    gl.uniform1i(stabilize, 0)
    blur.draw(b, a.texture, matte, a.texture)
    gl.uniform2f(direction, 0, 1 / h)
    if (valid) gl.uniform1i(stabilize, 1)
    blur.draw(a, b.texture, matte, prior?.texture ?? b.texture)
    const output = a.texture
    if (quiet) [a, prior] = [prior, a]
    return output
  }
  filter.reset = () => { last = -Infinity }
  return filter
}

// Color and grain alone require one draw and no segmentation weights.
function imageRenderer(gl, canvas, noise, meter) {
  const finish = pass(gl, `
    ${noise?.fragment ?? ''}
    uniform vec4 levels;
    void main() {
      vec2 p = vec2(uv.x, 1. - uv.y);
      vec3 rgb = texture(source, p).rgb;
      ${noise ? 'rgb = cleanCamera(rgb, p);' : ''}
      result = vec4(${meter ? 'rgb * levels.rgb + levels.a' : 'rgb'}, 1.);
    }`, noise?.vertex)
  const color = finish.uniform('levels')
  const source = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_2D, source)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  return {
    close() { gl.getExtension('WEBGL_lose_context')?.loseContext() },
    resetHistory() {},
    async sync() {
      const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0)
      if (!fence) throw Error('Camera filter unavailable')
      gl.flush()
      try {
        let state
        do {
          await new Promise(resolve => setTimeout(resolve, 0))
          state = gl.clientWaitSync(fence, 0, 0)
        } while (state === gl.TIMEOUT_EXPIRED)
        if (state === gl.WAIT_FAILED) throw Error('Camera filter unavailable')
      } finally { gl.deleteSync(fence) }
      if (gl.isContextLost() || gl.getError() !== gl.NO_ERROR) throw Error('Camera filter failed')
    },
    render(frame, strength, size, levels) {
      const w = size?.width ?? frame.displayWidth ?? frame.width
      const h = size?.height ?? frame.displayHeight ?? frame.height
      if (canvas.width !== w) canvas.width = w
      if (canvas.height !== h) canvas.height = h
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, frame)
      if (levels) gl.uniform4fv(color, levels)
      finish.draw(null, source)
      return gl.canvas.transferToImageBitmap()
    }
  }
}

export function createGpuEffect({ mode, background, width, height, weights, config, lib, createTemporalMatte, noise, meter }) {
  const canvas = new OffscreenCanvas(width, height)
  const gl = canvas.getContext('webgl2', { antialias: false, depth: false, alpha: false, failIfMajorPerformanceCaveat: true })
  if (!gl?.getExtension('EXT_color_buffer_float')) throw new Error('WebGL 2 floating-point textures unavailable')
  if (mode === 'off') return imageRenderer(gl, canvas, noise, meter)
  const gpu = lib.WebGLBackend.create({ canvas, dtype: 'f16' })
  let closed = false, history
  function close() {
    if (closed) return
    closed = true
    history?.close?.()
    gpu.destroy()
  }
  try {
    const input = gpu.tensor(height, width, 4)
    const scaled = target(gl, input.texture, width, height)
    const sampler = gl.createSampler()
    gl.samplerParameteri(sampler, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.samplerParameteri(sampler, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    const network = createNetwork(gpu, input, weights, config, lib, pass, target, sampler)
    history = createTemporalMatte(gpu, input, network.output)
    const resize = downsample(gl, false)
    const blur = mode === 'blur' ? backgroundBlur(gl) : null
    const correct = value => meter ? `(${value}) * levels.rgb + levels.a` : value
    const finish = pass(gl, `
      uniform vec2 crop;
      uniform vec4 levels;
      ${blur ? transfer : ''}
      ${detailGLSL}
      ${noise?.fragment ?? ''}
      // Follow full-resolution color edges when upsampling the matte.
      // Favor nearby pixels with similar colors, especially around hair.
      float guided(vec2 p, vec3 rgb) {
        vec2 cell = p * vec2(textureSize(matte, 0)) - 0.5;
        vec2 f = fract(cell);
        ivec2 lo = ivec2(floor(cell)), last = textureSize(matte, 0) - 1;
        vec2 acc = vec2(0.);
        for (int i = 0; i < 4; ++i) {
          ivec2 v = ivec2(i & 1, i >> 1);
          vec4 value = texelFetch(matte, clamp(lo + v, ivec2(0), last), 0);
          vec3 d = rgb - value.gba;
          vec2 space = 1. - abs(f - vec2(v));
          float score = space.x * space.y / (1. + 45. * dot(d,d));
          acc += vec2(value.r, 1.) * score;
        }
        return acc.x / acc.y;
      }
      void main() {
        vec2 p = vec2(uv.x, 1. - uv.y);
        vec3 rgb = texture(source, p).rgb;
        // A saturated mask needs no color guidance. Keep all fractional
        // coverage on the original path, especially around hair and fingers.
        float a = textureLod(matte, p, 0.).r;
        if (a > 0. && a < 1.) {
          a = refineDetail(p, rgb, clamp(guided(p, rgb), 0., 1.));
        }
        ${blur || noise ? `if (a >= 1.) { result = vec4(${correct(noise ? 'cleanCamera(rgb, p)' : 'rgb')}, 1.); return; }` : ''}
        vec4 bg = textureLod(backdrop, (p - .5) * crop + .5, 0.);
        ${blur ? `
          bg.rgb /= max(bg.a, .0001);
          if (a <= 0.) { result = vec4(${correct('encodeSRGB(bg.rgb)')}, 1.); return; }
          result = vec4(${correct('encodeSRGB(mix(bg.rgb, decodeSRGB(rgb), a))')}, 1.);` : `
          bg.rgb = mix(vec3(49.,67.,94.)/255., bg.rgb, bg.a);
          result = vec4(mix(bg.rgb, ${correct('rgb')}, a), 1.);`}
      }`, noise?.vertex)
    const crop = finish.uniform('crop')
    const color = finish.uniform('levels')
    const stepUV = resize.uniform('stepUV')
    function upload(texture, bitmap) {
      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap)
    }
    const source = gl.createTexture()
    const image = gl.createTexture()
    gl.activeTexture(gl.TEXTURE0)
    if (!blur) {
      if (!background) throw new Error('Missing replacement background')
      upload(image, background)
    }
    let first = true
    return {
      close,
      optimize: network.optimize,
      resetHistory() {
        history.reset?.()
        blur?.reset()
      },
      async sync() {
        await gpu.sync()
        if (closed || gl.isContextLost()) throw new Error('Lost GPU context')
      },
      render(frame, strength, size, levels) {
        if (closed || gl.isContextLost()) throw new Error('Lost GPU context')
        const inputWidth = frame.displayWidth ?? frame.width, inputHeight = frame.displayHeight ?? frame.height
        const w = size?.width ?? inputWidth, h = size?.height ?? inputHeight
        const resized = canvas.width !== w || canvas.height !== h
        if (canvas.width !== w) canvas.width = w
        if (canvas.height !== h) canvas.height = h
        upload(source, frame)
        gl.bindSampler(0, sampler)
        gl.useProgram(resize.program)
        gl.uniform2f(stepUV, inputWidth > width ? .25 / width : 0, inputHeight > height ? .25 / height : 0)
        resize.draw(scaled, source)
        gl.bindSampler(0, null)
        network.run()
        if (resized) {
          history.reset?.()
          blur?.reset()
        }
        const matte = history.run()
        for (let i = 0; i < 3; i++) gl.bindSampler(i, sampler)
        const backdrop = blur ? blur(source, matte, w, h, strength, inputWidth, inputHeight) : image
        const aspect = blur ? 1 : w * background.height / (h * background.width)
        gl.useProgram(finish.program)
        if (levels) gl.uniform4fv(color, levels)
        gl.uniform2f(crop, Math.min(1, aspect), Math.min(1, 1 / aspect))
        finish.draw(null, source, matte, backdrop)
        for (let i = 0; i < 3; i++) gl.bindSampler(i, null)
        if ((resized || first) && (gl.getError() !== gl.NO_ERROR ||
            gl.drawingBufferWidth !== w || gl.drawingBufferHeight !== h)) {
          throw new Error('GPU effect drawing failed')
        }
        first = false
        return canvas.transferToImageBitmap()
      }
    }
  } catch (error) {
    close()
    throw error
  }
}
