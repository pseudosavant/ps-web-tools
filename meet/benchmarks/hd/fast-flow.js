import { createMotion } from './flow.js'

// Swap just the velocity estimator. The learned and block-matching trials
// use the same temporal fusion, visibility checks, and keyframe scheduling.
export function createFastMotion(settings) {
  return createMotion({ ...settings, flowFactory: blockMotion })
}

// Keep the matching grid small even if the keyframe model is XL. Pack four
// neighboring brightness samples in each texel so one bilinear fetch returns
// a small patch, including its local contrast, at a fractional coordinate.
const pack = `
  float luma(vec2 p) {
    return dot(textureLod(fresh, p, 0.).rgb, vec3(.26, .61, .13));
  }
  void main() {
    vec2 d = .85 * unit;
    pixel = vec4(luma(uv - d), luma(uv + d), luma(uv + vec2(d.x, -d.y)), luma(uv + vec2(-d.x, d.y)));
  }
`

const match = `
  uniform bool coarse;
  vec2 dx, dy;
  vec4 center, left, right, top, bottom;

  float error(vec4 a, vec2 p) {
    vec4 diff = abs(a - textureLod(key, p, 0.));
    return dot(min(diff, vec4(.2)), vec4(.25));
  }
  float cost(vec2 shift) {
    vec2 p = uv + shift * unit;
    return 2. * error(center, p) + error(left, p - dx) + error(right, p + dx)
      + error(top, p - dy) + error(bottom, p + dy);
  }
  // Regularize the coarse search toward no motion. At finer scales retain
  // an inherited displacement if the surroundings are ambiguous.
  vec2 search(vec2 initial, int radius, float spacing) {
    float best = cost(initial);
    vec2 winner = initial;
    if (best < .002) return winner;
    for (int i = -radius; i <= radius; i++) {
      for (int j = -radius; j <= radius; j++) {
        if (i == 0 && j == 0) continue;
        vec2 delta = spacing * vec2(i,j);
        float score = cost(initial + delta) + .001 * length(delta);
        if (score < best) { best = score; winner = initial + delta; }
      }
    }
    return winner;
  }
  // Fit a one-dimensional parabola to the three costs on each axis.
  float fraction(float minus, float mid, float plus) {
    float curvature = minus + plus - 2. * mid;
    return clamp(.5 * (minus - plus) / max(curvature, .005), -.5, .5);
  }
  void main() {
    dx = vec2(unit.x, 0.) * (coarse ? 4. : 2.);
    dy = vec2(0., unit.y) * (coarse ? 4. : 2.);
    center = textureLod(fresh, uv, 0.);
    left = textureLod(fresh, uv - dx, 0.);
    right = textureLod(fresh, uv + dx, 0.);
    top = textureLod(fresh, uv - dy, 0.);
    bottom = textureLod(fresh, uv + dy, 0.);
    vec2 shift;
    if (coarse) {
      shift = search(vec2(0.), 3, 4.);
    } else {
      // Consider the four surrounding coarse estimates individually.
      // Averaging them would slide background motion across the person.
      ivec2 size = textureSize(estimate, 0);
      ivec2 base = ivec2(floor(uv * vec2(size) - .5));
      shift = vec2(0.);
      float score = cost(shift);
      for (int i = 0; i < 4; ++i) {
        ivec2 q = clamp(base + ivec2(i & 1, i >> 1), ivec2(0), size - 1);
        vec2 guess = texelFetch(estimate, q, 0).xy;
        float value = cost(guess) + .00025 * length(guess);
        if (value < score) { score = value; shift = guess; }
      }
      shift = search(search(shift, 1, 2.), 1, 1.);
      float c = cost(shift);
      vec2 x = vec2(1.,0.), y = vec2(0.,1.);
      if (c > .002) shift += vec2(
        fraction(cost(shift - x), c, cost(shift + x)),
        fraction(cost(shift - y), c, cost(shift + y))
      );
    }
    pixel = vec4(shift, 0., 1.);
  }
`

function blockMotion(gpu, input) {
  const { gl } = gpu
  const w = input.w < input.h ? 128 : 224
  const h = input.w < input.h ? 224 : 128
  let key = gpu.tensor(h, w, 4), fresh = gpu.tensor(h, w, 4)
  const coarse = gpu.tensor(h / 4, w / 4, 4)
  const velocity = gpu.tensor(h / 2, w / 2, 4)
  const sampler = gl.createSampler()
  gl.samplerParameteri(sampler, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
  gl.samplerParameteri(sampler, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
  gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
  gl.samplerParameteri(sampler, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)

  function pass(code) {
    const program = gl.createProgram()
    const vert = `
      out vec2 uv;
      void main() {
        uv = vec2(gl_VertexID == 1 ? 2. : 0., gl_VertexID == 2 ? 2. : 0.);
        gl_Position = vec4(2. * uv - 1., 0., 1.);
      }`
    const frag = `
      in vec2 uv;
      uniform vec2 unit;
      uniform highp sampler2D fresh, key, estimate;
      out vec4 pixel;
      ${code}`
    for (const [type, source] of [[gl.VERTEX_SHADER, vert], [gl.FRAGMENT_SHADER, frag]]) {
      const shader = gl.createShader(type)
      gl.shaderSource(shader, '#version 300 es\nprecision highp float;\n' + source)
      gl.compileShader(shader)
      gl.attachShader(program, shader)
      gl.deleteShader(shader)
    }
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const info = gl.getProgramInfoLog(program)
      gl.deleteProgram(program)
      throw new Error('Block motion shader failed to link. ' + info)
    }
    gl.useProgram(program)
    const location = name => gl.getUniformLocation(program, name)
    gl.uniform2f(location('unit'), 1 / w, 1 / h)
    gl.uniform1i(location('fresh'), 0)
    gl.uniform1i(location('key'), 1)
    gl.uniform1i(location('estimate'), 2)
    const level = location('coarse')
    return {
      close: () => gl.deleteProgram(program),
      draw(output, ...sources) {
        gl.useProgram(program)
        gl.uniform1i(level, +(output === coarse))
        for (let i = 0; i < sources.length; i++) {
          gl.activeTexture(gl.TEXTURE0 + i)
          gl.bindTexture(gl.TEXTURE_2D, sources[i].texture)
        }
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, output.texture, 0)
        gl.viewport(0, 0, output.w, output.h)
        gl.drawArrays(gl.TRIANGLES, 0, 3)
      }
    }
  }
  const convert = pass(pack)
  const align = pass(match)
  return {
    w, h, velocity,
    prepare(infer, warm) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, gpu.fbo)
      gl.bindVertexArray(null)
      for (let i = 0; i < 3; i++) gl.bindSampler(i, sampler)
      convert.draw(fresh, input)
      if (warm) {
        align.draw(coarse, fresh, key, key)
        align.draw(velocity, fresh, key, coarse)
      }
      if (infer) [key, fresh] = [fresh, key]
      for (let i = 0; i < 3; i++) gl.bindSampler(i, null)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    },
    close() {
      convert.close()
      align.close()
      gl.deleteSampler(sampler)
    }
  }
}
