import { correction17 } from './correction17.js'
import { dual16 } from './dual16.js'
import { gaussian } from '../../longpipe-kernel.js'
import { pyramidGLSL, makeLevel } from './pyramid15.js'
import { createMotion } from './flow.js'
import { createFastMotion } from './fast-flow.js'
import { learnedDetail } from './detail.js'
import { fusionShader } from './fusion.js'
import { efficientModel } from './specialize.js'
import { fastFinish } from './fast-detail.js'
import { sparseLinear } from './fast-detail-light.js'
import { fuseHead, interleave } from './fused.js'

// Keep the source, the network's opacity and the background on one WebGL device.
// Tensors are top-down. Only the final display pass flips the Y coordinate.
const vertex = `
  out vec2 uv;
  void main() {
    uv = vec2(gl_VertexID == 1 ? 2. : 0., gl_VertexID == 2 ? 2. : 0.);
    gl_Position = vec4(2. * uv - 1., 0., 1.);
  }`

function pass(gl, code) {
  const program = gl.createProgram()
  function attach(type, source) {
    const shader = gl.createShader(type)
    gl.shaderSource(shader, '#version 300 es\nprecision highp float;\n' + source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  attach(gl.VERTEX_SHADER, vertex)
  attach(gl.FRAGMENT_SHADER, `
    in vec2 uv;
    uniform highp sampler2D source, matte, backdrop, guide;
    out vec4 result;
    ${code}`)
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('GPU effect shader failed. ' + gl.getProgramInfoLog(program))
  const uniform = name => gl.getUniformLocation(program, name)
  gl.useProgram(program)
  gl.uniform1i(uniform('source'), 0)
  gl.uniform1i(uniform('matte'), 1)
  gl.uniform1i(uniform('backdrop'), 2)
  gl.uniform1i(uniform('guide'), 3)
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
    throw new Error('GPU effect framebuffer unavailable')
  }
  return { fbo, texture, w, h }
}

// Fit a local color-to-opacity slope from the model's own RGB and opacity.
// The slope recovers high-frequency detail from the camera without a second
// network. Keep a second, softened opacity to suppress isolated opaque flecks.
function localGuide(gl, gpu, width, height) {
  const program = pass(gl, `
    void main() {
      ivec2 p = ivec2(gl_FragCoord.xy);
      vec4 mean = vec4(0.);
      vec3 joint = vec3(0.);
      float energy = 0.;
      for (int y = -1; y <= 1; ++y) {
        for (int x = -1; x <= 1; ++x) {
          ivec2 q = clamp(p + ivec2(x,y), ivec2(0), textureSize(source,0)-1);
          vec4 v = texelFetch(source, q, 0);
          mean += v;
          joint += v.gba * v.r;
          energy += dot(v.gba, v.gba);
        }
      }
      mean /= 9.;
      float variance = max(0., energy / 9. - dot(mean.gba, mean.gba));
      vec3 slope = (joint / 9. - mean.gba * mean.r) / (.006 + variance);
      result = vec4(slope, mean.r);
    }`)
  const fit = target(gl, gpu.tensor(height, width, 4).texture, width, height)
  return matte => {
    program.draw(fit, matte)
    return fit.texture
  }
}

const edgeDetail = `
  float refineEdge(vec2 p, vec3 color, float a) {
    vec4 fit = texture(guide, p);
    vec3 residual = color - texture(matte,p).gba;
    float uncertainty = smoothstep(.01, .17, min(a, 1.-a));
    float delta = .8 * clamp(dot(residual,fit.rgb), -.20, .20);
    a = clamp(a + uncertainty * (delta + .14 * (a - .5)), 0., 1.);
    return min(a, 2.4 * fit.a + .04);
  }`

// The baseline convolves gamma-encoded values. In the lens trial, accumulate
// light in the linear domain and convert back only at presentation.
const transfer = `
  vec3 decodeSRGB(vec3 c) {
    return mix(pow((c+.055)/1.055,vec3(2.4)),c/12.92,lessThanEqual(c,vec3(.04045)));
  }
  vec3 encodeSRGB(vec3 c) {
    return mix(1.055*pow(max(c,vec3(0.)),vec3(1./2.4))-.055,12.92*c,lessThanEqual(c,vec3(.0031308)));
  }`

// Bilinear hardware filtering averages the four encoded source pixels.
// For fine highlights, decode each pixel before the same interpolation.
const linearSample = `
  vec3 linearRGB(vec2 p) {
    ivec2 size = textureSize(source, 0);
    vec2 texel = clamp(p * vec2(size) - .5, vec2(0.), vec2(size - 1));
    ivec2 lo = ivec2(texel), hi = min(lo + 1, size - 1);
    vec2 f = fract(texel);
    vec3 top = mix(decodeSRGB(texelFetch(source, lo, 0).rgb),
                   decodeSRGB(texelFetch(source, ivec2(hi.x,lo.y), 0).rgb), f.x);
    vec3 bottom = mix(decodeSRGB(texelFetch(source, ivec2(lo.x,hi.y), 0).rgb),
                      decodeSRGB(texelFetch(source, hi, 0).rgb), f.x);
    return mix(top, bottom, f.y);
  }`

// The shipped history uses a wall clock. Overwrite its destination on a
// reset so each benchmark still has exactly the model's own prediction.
function rawMatte(gl) {
  const reset = pass(gl, `
    void main() {
      ivec2 p = ivec2(gl_FragCoord.xy);
      result = vec4(texelFetch(matte,p,0).r,texelFetch(source,p,0).rgb);
    }`)
  const fbo = gl.createFramebuffer()
  return (w, h, output, rgb, alpha) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, output, 0)
    reset.draw({ fbo, w, h }, rgb, alpha)
  }
}

function downsample(gl, exclude, options = {}) {
  return pass(gl, `
    uniform vec2 stepUV;
    ${options.edge ? edgeDetail : ''}
    ${options.lens ? transfer : ''}
    ${options.lensFine ? (options.sparseLight ? sparseLinear : linearSample) : ''}
    vec4 sampleAt(vec2 p) {
      vec3 color = texture(source, p).rgb;
      float coverage = ${exclude ? '1. - texture(matte, p).r' : '1.'};
      ${options.edge ? 'coverage = 1. - refineEdge(p, color, 1. - coverage);' : ''}
      ${options.lensFine ? 'color = linearRGB(p);' : options.lens ? 'color = decodeSRGB(color);' : ''}
      return vec4(color, 1.) * (coverage * coverage);
    }
    void main() {
      vec2 d = vec2(stepUV.x, -stepUV.y);
      result = .25 * (sampleAt(uv + stepUV) + sampleAt(uv - stepUV)
                    + sampleAt(uv + d) + sampleAt(uv - d));
    }`)
}

function backgroundBlur(gl, options) {
  const isolate = downsample(gl, true, options)
  const blur = pass(gl, `
    uniform vec2 direction;
    uniform vec4 kernel[13];
    void main() {
      vec4 color = texture(source, uv) * kernel[0].x;
      // Narrow the point spread where the mask approaches the foreground.
      float radius = ${options.lens ? '1. - .55 * smoothstep(.02, .92, texture(matte, uv).r)' : '1.'};
      for (int i = 1; i <= int(kernel[0].y); i++) {
        vec2 delta = radius * kernel[i].y * direction;
        color += (texture(source, uv + delta) + texture(source, uv - delta)) * kernel[i].x;
      }
      result = color;
    }`)
  const direction = blur.uniform('direction')
  const sampleStep = isolate.uniform('stepUV')
  const kernel = blur.uniform('kernel[0]')
  let a, b, sigma
  return (source, matte, width, height, strength, guide) => {
    const w = Math.max(2, Math.round(width / 4))
    const h = Math.max(2, Math.round(height / 4))
    if (w !== a?.w || h !== a?.h) {
      for (const old of [a, b]) {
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
    }
    gl.useProgram(isolate.program)
    gl.uniform2f(sampleStep, .25 / w, .25 / h)
    isolate.draw(a, source, matte, null, guide)
    gl.useProgram(blur.program)
    const radius = Math.max(2, Math.round(Math.min(w, h) / 24)) * strength
    if (radius !== sigma) {
      sigma = radius
      gl.uniform4fv(kernel, gaussian(radius))
    }
    gl.uniform2f(direction, 1 / w, 0)
    blur.draw(b, a.texture, matte)
    gl.uniform2f(direction, 0, 1 / h)
    blur.draw(a, b.texture, matte)
    return a.texture
  }
}

export function createGpuEffect({ mode, background, width, height, weights, config, lib, createTemporalMatte, options = {}, createStudent, historyFactory }) {
  if (options.lensFine) options = { ...options, lens: true }
  const canvas = options.surface ?? new OffscreenCanvas(width, height)
  const gl = canvas.getContext('webgl2', { antialias: false, depth: false, alpha: false, failIfMajorPerformanceCaveat: true })
  if (!gl?.getExtension('EXT_color_buffer_float')) throw new Error('WebGL 2 floating-point textures unavailable')
  const gpu = lib.WebGLBackend.create({ canvas, dtype: 'f16' })
  let closed = false, history, coarse, student
  function close() {
    if (closed) return
    closed = true
    history?.close?.()
    coarse?.history.close?.()
    student?.close()
    gpu.destroy()
  }
  try {
    const input = gpu.tensor(height, width, 4)
    const scaled = target(gl, input.texture, width, height)
    const network = options.selfie ? new lib.MediaPipeSelfie(gpu,input,weights)
      : options.specialize || options.trim || options.factor
      ? efficientModel(lib, gpu, input, weights, config, options)
      : new lib.TierModel(gpu, input, weights.base, weights.wrapper, config.wrapper, config.base)
    if (options.fused) fuseHead(network,gpu,input,weights.wrapper,pass,!!options.xl)
    if (options.interleave) interleave(network,!!options.xl)
    if (options.fusion) {
      const [w,h] = width > height ? [448,256] : [256,448]
      const tensor = gpu.tensor(h,w,4)
      const net = new lib.TierModel(gpu,tensor,weights.base,weights.wrapper,config.wrapper,config.base)
      coarse = { w,h,tensor,net, scaled:target(gl,tensor.texture,w,h),
        history:createTemporalMatte(gpu,tensor,net.output), combine:pass(gl,fusionShader(options.fusion)) }
    }
    if (options.student) student = createStudent(gl,options)
    const motionFactory = options.motion === 'fast' ? createFastMotion : createMotion
    history = options.temporal ? historyFactory(gpu,input,network.output,options.temporal) : options.motion
      ? motionFactory({ gpu, lib, network, input, weights, config, width, height, options })
      : createTemporalMatte(gpu, input, network.output)
    const guide = options.edge ? localGuide(gl, gpu, width, height) : null
    const cadence = options.motion ? Math.max(1, Math.floor(options.cadence || (options.adaptive ? 4 : 1))) : 1
    const lens = options.lens && mode === 'blur' && !options.mask
    let resetMatte, resetting = false, inferences = 0, phase = 0, prior = -Infinity, keyTime = -Infinity
    const resize = downsample(gl, false)
    const blur = mode === 'blur' && !options.mask ? backgroundBlur(gl, options) : null
    const guidance = `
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
      `
    const config17=options.study16?.correction
    const correction=config17 && correction17(gl,pass,target,width,height,config17,guidance)
    const detail = options.pyramid ? pyramidGLSL(options.pyramid) : learnedDetail
    const level = options.cascade && makeLevel(gl,pass,target,width,height,guidance,detail)
    const upsample = guidance + (correction ? (config17.level?'':config17.local) : options.learned && !level ? detail : '')
    const studentInput = (coarse || student) && pass(gl, `
      ${upsample}
      void main() {
        vec3 rgb = texture(source,uv).rgb;
        float a = clamp(guided(uv,rgb),0.,1.);
        result = vec4(refineDetail(uv,rgb,a));
      }`)
    const buffers = []
    function buffer(i,w,h) {
      if (!buffers[i]) {
        const texture = gl.createTexture()
        gl.activeTexture(gl.TEXTURE0)
        gl.bindTexture(gl.TEXTURE_2D,texture)
        gl.texImage2D(gl.TEXTURE_2D,0,gl.R8,w,h,0,gl.RED,gl.UNSIGNED_BYTE,null)
        buffers[i] = target(gl,texture,w,h)
      }
      return buffers[i]
    }
    const finish = pass(gl, options.fastDetail ? fastFinish(options, upsample, transfer, !!blur) : `
      uniform vec2 crop;
      ${options.edge ? edgeDetail : ''}
      ${lens ? transfer : ''}
      ${upsample}
      void main() {
        vec2 p = vec2(uv.x, 1. - uv.y);
        vec3 rgb = texture(source, p).rgb;
        float a = ${studentInput ? 'texture(matte, p).r' : 'clamp(guided(p, rgb), 0., 1.)'};
        ${correction ? (config17.level?'':'a=local17(p,rgb,a,textureLod(guide,p,0.).r);')
          : options.learned && !studentInput && !level ? 'a = refineDetail(p, rgb, a);' : ''}
        ${options.edge ? 'a = refineEdge(p, rgb, a);' : ''}
        ${options.mask ? 'result = vec4(vec3(a), 1.);' : `
        vec4 bg = texture(backdrop, (p - .5) * crop + .5);
        ${blur ? 'bg.rgb /= max(bg.a, .0001);' : 'bg.rgb = mix(vec3(49.,67.,94.)/255., bg.rgb, bg.a);'}
        ${lens ? 'result = vec4(encodeSRGB(mix(bg.rgb, decodeSRGB(rgb), a)), 1.);'
          : 'result = vec4(mix(bg.rgb, rgb, a), 1.);'}`}
      }`)
    const sampler = gl.createSampler()
    const crop = finish.uniform('crop')
    const stepUV = resize.uniform('stepUV')
    gl.samplerParameteri(sampler, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.samplerParameteri(sampler, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    function upload(texture, bitmap) {
      gl.bindTexture(gl.TEXTURE_2D, texture)
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, bitmap)
    }
    const source = gl.createTexture()
    const image = gl.createTexture()
    gl.activeTexture(gl.TEXTURE0)
    if (!blur && !options.mask) {
      if (!background) throw new Error('Missing replacement background')
      upload(image, background)
    }
    const dual = options.study16?.dual && dual16({gpu,pass,target,sampler,lib,resize,width,height,
      weights:options.keyWeights,settings:options.study16.dual})
    let first = true
    return {
      close,
      get inferences() { return inferences },
      // Only the offline trainer reads these tensors. Store the last
      // frozen activation, camera RGB and unmodified prediction together.
      trainingFeatures() {
        const last = network.steps[1].featLowRes
        if (last.h !== height/4 || last.w !== width/4 || last.c !== 32) {
          throw Error('Check Small decoder shape ' + [last.h,last.w,last.c])
        }
        const read = t => {
          const data = new Float32Array(t.w*t.h*t.c)
          gl.bindFramebuffer(gl.FRAMEBUFFER,gpu.fbo)
          gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,t.texture,0)
          gl.readPixels(0,0,t.w*t.c/4,t.h,gl.RGBA,gl.FLOAT,data)
          if (gl.getError() !== gl.NO_ERROR) throw Error('Decoder feature read failed')
          return data
        }
        const features = read(last)
        const camera = read(input), alpha = read(network.output)
        for (let i=0; i<camera.length; i+=4) camera[i+3] = alpha[i]
        const output = new Float16Array(features.length+camera.length)
        output.set(features)
        output.set(camera,features.length)
        return output.buffer
      },
      reset() {
        phase = 0
        prior = -Infinity
        keyTime = -Infinity
        resetting = true
        history.reset?.()
      },
      async sync() {
        await gpu.sync()
        if (closed || gl.isContextLost()) throw new Error('Lost GPU context')
      },
      render(frame, strength, timeMs = performance.now(), outputSize) {
        if (closed || gl.isContextLost()) throw new Error('Lost GPU context')
        const inputWidth = frame.displayWidth ?? frame.width, inputHeight = frame.displayHeight ?? frame.height
        const w = outputSize?.width ?? inputWidth, h = outputSize?.height ?? inputHeight
        const resized = canvas.width !== w || canvas.height !== h
        if (canvas.width !== w) canvas.width = w
        if (canvas.height !== h) canvas.height = h
        upload(source, frame)
        gl.bindSampler(0, sampler)
        gl.useProgram(resize.program)
        gl.uniform2f(stepUV, inputWidth > width ? .25 / width : 0, inputHeight > height ? .25 / height : 0)
        resize.draw(scaled, source)
        gl.bindSampler(0, null)
        // Skips are bounded by both frame count and time. The motion model
        // cannot use a reference that is 250 ms old, even at a low frame rate.
        if (resized || timeMs < prior || timeMs - prior > 125 || timeMs - keyTime >= 250) phase = 0
        const infer = history.shouldInfer?.(timeMs, phase === 0) ?? (phase === 0)
        history.prepare?.(infer, timeMs)
        const key16 = dual?.choose(timeMs,resized || resetting)
        if (infer && !key16) {
          network.update?.(!resized && !resetting && timeMs > prior && timeMs-prior < 70 &&
            inferences%2 === 1)
          network.run()
          phase = 0
          keyTime = timeMs
          inferences++
        }
        let matte = key16 ? null : options.motion ? history.run(infer, timeMs) : history.run(timeMs)
        if (!key16 && resetting && !options.motion) {
          resetMatte ??= rawMatte(gl)
          resetMatte(width, height, matte, input.texture, network.output.texture)
        }
        if (studentInput) {
          if (resized) for (const old of buffers.splice(0)) {
            gl.deleteTexture(old.texture)
            gl.deleteFramebuffer(old.fbo)
          }
          const fine = buffer(0,w,h)
          if (coarse) {
            gl.bindSampler(0,sampler)
            gl.useProgram(resize.program)
            gl.uniform2f(stepUV, w>coarse.w ? .25/coarse.w : 0, h>coarse.h ? .25/coarse.h : 0)
            resize.draw(coarse.scaled,source)
            gl.bindSampler(0,null)
            coarse.net.run()
            const other = coarse.history.run()
            if (resetting) resetMatte(coarse.w,coarse.h,other,coarse.tensor.texture,coarse.net.output.texture)
            gl.bindSampler(0,sampler)
            gl.bindSampler(1,sampler)
            const low = buffer(1,w,h), result = buffer(2,w,h)
            studentInput.draw(fine,source,matte)
            studentInput.draw(low,source,other)
            coarse.combine.draw(result,fine.texture,low.texture)
            matte = result.texture
          } else {
            gl.bindSampler(0,sampler)
            gl.bindSampler(1,sampler)
            studentInput.draw(fine,source,matte)
            matte = student.draw(source,fine.texture,w,h)
            gl.activeTexture(gl.TEXTURE0)
          }
        }
        resetting = false
        phase = (phase + 1) % cadence
        prior = timeMs
        for (let i = 0; i < 4; i++) gl.bindSampler(i, sampler)
        if(dual) matte = dual.run(source,matte,inputWidth,inputHeight)
        if(level) matte = level(source,matte)
        if(correction) {
          // The temporal merge also uses unit 3 and releases the sampler.
          gl.bindSampler(3,sampler)
          matte=correction.refresh(source,matte)
        }
        const fit = correction?.map ?? guide?.(matte) ?? null
        const backdrop = blur ? blur(source, matte, w, h, strength, fit) : image
        const aspect = blur || options.mask ? 1 : w * background.height / (h * background.width)
        gl.useProgram(finish.program)
        gl.uniform2f(crop, Math.min(1, aspect), Math.min(1, 1 / aspect))
        finish.draw(null, source, matte, backdrop, fit)
        for (let i = 0; i < 4; i++) gl.bindSampler(i, null)
        if ((resized || first) && (gl.getError() !== gl.NO_ERROR ||
            gl.drawingBufferWidth !== w || gl.drawingBufferHeight !== h)) {
          throw new Error('GPU effect drawing failed')
        }
        first = false
        if (options.surface) return
        if (options.videoOutput) return new VideoFrame(canvas, {
          timestamp: frame.timestamp ?? Math.round(timeMs * 1000)
        })
        return canvas.transferToImageBitmap()
      }
    }
  } catch (error) {
    close()
    throw error
  }
}
