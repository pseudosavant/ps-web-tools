// The flow network follows Longpipe 0.0.29's trained layer layout.
// Copyright (c) 2026 Sam Bhattacharyya. See ../../vendor/background-effects/longpipe/LICENSE.
// This experiment uses the model package's tensor operations directly. There
// is no second runtime or network request for the flow head.
function learnedFlow(gpu, input, model, weights) {
  const ops = gpu.ops
  const taps = model.encoderTaps
  // The first skip connection is one quarter of the encoder input. Use its
  // real size so portrait and the adaptive Small shapes have the right scale.
  const w = taps[0].w * 4, h = taps[0].h * 4
  const previous = gpu.tensor(h, w, 4)
  const fresh = ops.BilinearUpsample(input, { outW: w, outH: h })
  const steps = []
  const output = op => { steps.push(op); return op.output }
  const concat = (left, right) => output(ops.ChannelConcat(left, right))
  const resize = (x, size) => {
    const scaled = output(ops.BilinearUpsample(x, { outW: 2 * x.w, outH: 2 * x.h }))
    return scaled.w === size.w && scaled.h === size.h ? scaled :
      output(ops.Crop(scaled, { outW: size.w, outH: size.h }))
  }
  function conv(x, layer, kernel = 3, stride = 1, prediction = false) {
    return output(ops.Conv2d(x, layer, {
      outChannels: prediction ? 4 : 16, activation: prediction ? 'none' : 'relu6',
      kernel, stride, padding: (kernel - 1) / 2
    }))
  }
  // Predict current-to-keyframe offsets in encoder input pixels. The feature
  // taps still belong to the keyframe because prepare runs before inference.
  let features = conv(concat(previous, fresh.output), weights.stem, 7, 2)
  const skips = []
  for (const [i, tap] of taps.entries()) {
    const stage = conv(features, weights.stages[i], i < 2 ? 5 : 3, 2)
    features = concat(stage, tap)
    skips.push(features)
  }
  let velocity = conv(features, weights.predictBot, 3, 1, true)
  for (const [i, layer] of weights.deconv.entries()) {
    const target = skips[skips.length - i - 2]
    const detail = conv(resize(features, target), layer)
    features = concat(concat(target, detail), resize(velocity, target))
    velocity = conv(features, weights.predict[i], 3, 1, true)
  }
  return {
    velocity, w, h,
    prepare(infer, warm) {
      fresh.run()
      if (warm) for (const step of steps) step.run()
      if (infer) gpu.copyTensor(fresh.output, previous)
    }
  }
}

const common = `
  uniform highp sampler2D camera, key, motion;
  uniform vec2 scale;
  float difference(vec3 a, vec3 b) {
    vec3 d = abs(a - b);
    return max(d.r, max(d.g, d.b));
  }
  vec2 displacement(vec2 uv) {
    return textureLod(motion, uv, 0.).rg * scale;
  }
`

// Detect cuts by comparing motion-aligned colors in a small grid on the GPU.
// Sustained motion need not look like a cut. A cut on a skipped frame must
// suppress the entire foreground until the next actual segmentation.
const vertex = `
  uniform bool warm;
  flat out float continuity, motionLevel;
  void main() {
    continuity = 0.;
    motionLevel = 0.;
    if (warm) {
      float total = 0.;
      for (int i = 0; i < 16; ++i) {
        vec2 p = (vec2(i % 4, i / 4) + .5) * .25;
        vec2 offset = displacement(p);
        vec3 rgb = textureLod(camera, p, 0.).rgb;
        vec3 before = textureLod(key, p + offset, 0.).gba;
        motionLevel += min(.06, length(offset));
        total += min(.25, difference(rgb, before));
      }
      continuity = 1. - smoothstep(.065, .14, total / 16.);
    }
    gl_Position = vec4(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1., 0., 1.);
  }
`

const fragment = `
  uniform highp sampler2D mask;
  uniform bool infer;
  flat in float continuity;
  out vec4 result;
  void main() {
    ivec2 p = ivec2(gl_FragCoord.xy);
    vec3 rgb = texelFetch(camera, p, 0).rgb;
    float a = infer ? texelFetch(mask, p, 0).r : 0.;
    if (continuity > 0.) {
      vec2 texel = 1. / vec2(textureSize(camera, 0));
      vec2 uv = gl_FragCoord.xy * texel;
      vec2 offset = displacement(uv);
      vec2 q = uv + offset;
      vec4 old = texture(key, q);
      float error = difference(rgb, old.gba);
      if (infer) {
        // Never use past foreground to raise a fresh mask's opacity.
        float confidence = continuity * (1. - smoothstep(.025, .10, error));
        confidence *= 1. - smoothstep(.12, .38, abs(a - old.r));
        confidence *= smoothstep(.05, .12, min(a, 1. - a));
        a += clamp(.65 * confidence * (old.r - a), -.08, 0.);
      } else {
        // Correct subpixel misalignment near moving edges with one damped
        // gradient step. Reject the correction if the color match worsens.
        if (error > .025) {
          vec3 dx = texture(key, q + vec2(texel.x, 0.)).gba - old.gba;
          vec3 dy = texture(key, q + vec2(0., texel.y)).gba - old.gba;
          vec3 residual = rgb - old.gba;
          vec2 delta = vec2(dot(dx, residual), dot(dy, residual)) / (.006 + dot(dx, dx) + dot(dy, dy));
          vec4 aligned = texture(key, q + texel * clamp(delta, -1., 1.));
          float corrected = difference(rgb, aligned.gba);
          if (corrected < error) { old = aligned; error = corrected; }
        }
        // Newly uncovered pixels have no trustworthy keyframe color. Favor
        // extra blur over revealing a mistaken foreground silhouette.
        bool inside = all(greaterThanEqual(q, vec2(0.))) && all(lessThanEqual(q, vec2(1.)));
        if (inside) a = old.r * continuity * (1. - smoothstep(.105, .34, error));
      }
    }
    result = vec4(a, rgb);
  }
`

// Emit one visibility bit, never a camera pixel. Ask for a fresh keyframe
// when alignment fails or motion averages 1.25% of the image extent.
const motionAlarm = `
  flat in float continuity, motionLevel;
  out vec4 result;
  void main() {
    if (continuity > .96 && motionLevel < .2) discard;
    result = vec4(0.);
  }
`

function makeProgram(gl, flow, fragmentSource) {
  const program = gl.createProgram()
  for (const [type, code] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragmentSource]]) {
    const shader = gl.createShader(type)
    gl.shaderSource(shader, '#version 300 es\nprecision highp float;\n' + common + code)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
    gl.deleteShader(shader)
  }
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program)
    gl.deleteProgram(program)
    throw new Error('Motion shader failed to link. ' + log)
  }
  const uniform = name => gl.getUniformLocation(program, name)
  const inferLocation = uniform('infer')
  const warmLocation = uniform('warm')
  gl.useProgram(program)
  gl.uniform2f(uniform('scale'), flow ? 1 / flow.w : 0, flow ? 1 / flow.h : 0)
  for (const [index, name] of ['camera', 'key', 'motion', 'mask'].entries()) {
    gl.uniform1i(uniform(name), index)
  }
  return { program, inferLocation, warmLocation }
}

export function createMotion({ gpu, network, input, weights, options = {}, flowFactory = learnedFlow }) {
  const { gl } = gpu
  const { w, h } = input
  // In the hold ablation, use zero displacement but leave edge correction
  // and disocclusion rejection identical to the optical flow trial.
  const flow = options.motion === 'hold' ? null : flowFactory(gpu, input, network, weights.flow)
  const history = [gpu.tensor(h, w, 4), gpu.tensor(h, w, 4)]
  const velocity = flow?.velocity ?? gpu.tensor(1, 1, 4)
  const { program, inferLocation, warmLocation } = makeProgram(gl, flow, fragment)
  const alarm = options.adaptive && makeProgram(gl, flow, motionAlarm)
  const sampler = gl.createSampler()
  gl.samplerParameteri(sampler, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.samplerParameteri(sampler, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
  let index = 0, keyTime = -Infinity, warm = false, pending = null
  function clearQuery() {
    if (pending) gl.deleteQuery(pending)
    pending = null
  }
  return {
    shouldInfer(now, due) {
      if (!alarm) return due
      // Do not stall a video frame waiting for the GPU. Even when the query
      // runs late, time and frame limits still force periodic keyframes.
      if (due || now - keyTime >= 125) return true
      if (!pending || !gl.getQueryParameter(pending, gl.QUERY_RESULT_AVAILABLE)) return false
      const moving = gl.getQueryParameter(pending, gl.QUERY_RESULT)
      clearQuery()
      return moving
    },
    prepare(infer, now = performance.now()) {
      if (infer) clearQuery()
      warm = !(infer && options.skipKeyFlow) && now >= keyTime && now - keyTime < 250
      flow?.prepare(infer, warm)
    },
    run(infer, now = performance.now()) {
      const output = history[1 - index].texture
      gl.useProgram(program)
      gl.uniform1i(inferLocation, +infer)
      gl.uniform1i(warmLocation, +warm)
      const sources = [input, history[index], velocity, network.output]
      for (let unit = 0; unit < sources.length; unit++) {
        gl.activeTexture(gl.TEXTURE0 + unit)
        gl.bindTexture(gl.TEXTURE_2D, sources[unit].texture)
        gl.bindSampler(unit, sampler)
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, gpu.fbo)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, output, 0)
      gl.bindVertexArray(null)
      if (alarm && !infer && !pending) {
        // The full matte pass below overwrites the one-pixel query output.
        gl.useProgram(alarm.program)
        gl.uniform1i(alarm.warmLocation, +warm)
        gl.viewport(0, 0, 1, 1)
        pending = gl.createQuery()
        gl.beginQuery(gl.ANY_SAMPLES_PASSED, pending)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
        gl.endQuery(gl.ANY_SAMPLES_PASSED)
        gl.useProgram(program)
      }
      gl.viewport(0, 0, w, h)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      for (let unit = 0; unit < sources.length; unit++) gl.bindSampler(unit, null)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      // Keep a pristine reference. Repeatedly resampling a previously
      // warped mask would smear narrow strands and accumulate drift.
      if (infer) { index = 1 - index; keyTime = now }
      return output
    },
    reset() { clearQuery(); keyTime = -Infinity; warm = false },
    close() {
      clearQuery()
      flow?.close?.()
      if (alarm) gl.deleteProgram(alarm.program)
      gl.deleteProgram(program)
      gl.deleteSampler(sampler)
      // All tensor storage belongs to the renderer's GPU context.
    }
  }
}
