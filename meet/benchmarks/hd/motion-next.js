// Trained on sixteen-step trajectories. The wider cell uses the same
// two history textures as steady. It adds a second ring of spatial samples.
import { fits } from './motion-next-weights.js'

const vector = (row, start = 0) =>
  'vec4(' + row.slice(start, start + 4).map(v => v.toFixed(8)).join(', ') + ')'

function inference({ rows, offset }, width) {
  const inputs = ['u', 'v', 'x', 'y', 'farX', 'farY']
  const blocks = []
  const output = offset.map(v => v.toFixed(8))
  for (let i = 0; i < rows.length; i += 4) {
    const group = rows.slice(i, i + 4)
    const units = group.map(row => {
      let value = row[width].toFixed(8)
      for (let j = 0; j < width; j += 4) {
        value += ' + dot(' + inputs[j/4] + ', ' + vector(row, j) + ')'
      }
      return value
    })
    blocks.push('vec4 h' + i + ' = max(vec4(0.), vec4(' + units.join(', ') + '));')
    for (let j = 0; j < output.length; j++) {
      output[j] += ' + dot(h' + i + ', ' + vector(group.map(r => r[width+1+j])) + ')'
    }
  }
  return blocks.join('\n    ') + '\n    vec3 cell = vec3(' + output.join(', ') + ');'
}

// The previous corrected opacity is the recurrent state. Compare colors in
// the same mask coordinates, so this pass needs no extra full-frame surface.
export const vertex = `
  uniform highp sampler2D video, prior;
  uniform float keep;
  flat out float valid;
  void main() {
    float motion = 0.;
    ivec2 size = textureSize(video, 0);
    for (int i = 0; i < 9; i++) {
      ivec2 q = size * (2 * ivec2(i % 3, i / 3) + 1) / 6;
      vec3 d = abs(texelFetch(video, q, 0).rgb - texelFetch(prior, q, 0).gba);
      motion += max(d.r, max(d.g, d.b));
    }
    valid = keep * step(motion, 1.4);
    gl_Position = vec4(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1., 0., 1.);
  }`


export function motionShader(kind, realFit) {
  const base = { hold: 'stride', still: 'sprint', quiet: 'surge',
    shieldHold: 'shield', rushHold: 'rush', skimHold: 'skim',
    anchorHold: 'anchor', glideHold: 'glide', streamHold: 'stream' }
  const hedge = realFit ? kind.endsWith('Hold') : Object.hasOwn(base, kind)
  if (!realFit && hedge) kind = base[kind]
  if (!realFit && !Object.hasOwn(fits, kind)) throw Error('Unknown motion fit ' + kind)
  const fit = realFit ?? fits[kind]
  if (realFit && (!Array.isArray(fit.rows) || ![8,16,32].includes(fit.rows.length) ||
      !Array.isArray(fit.offset) || fit.offset.length !== 3 || !fit.offset.every(Number.isFinite) ||
      !fit.rows.every(row => Array.isArray(row) && [20,28].includes(row.length) &&
        row.length === fit.rows[0].length && row.every(Number.isFinite)))) {
    throw Error('Invalid video motion cell')
  }
  const width = fit.rows[0].length - 4
  return `
  precision highp float;
  uniform highp sampler2D video, matte, prior;
  flat in float valid;
  out vec4 result;

  // Regress opacity against color locally. A second, wider ring is
  // valuable where motion blur has made the closest gradient ambiguous.
  void measure(ivec2 p, vec3 color, float a, vec3 drift, int radius, out vec4 x, out vec4 y) {
    float energy = 0., mass = 0., weighted = 0., mean = 0., lo = a, hi = a;
    vec3 projection = vec3(0.);
    for (int i = 0; i < 4; i++) {
      int s = i % 2 == 0 ? radius : -radius;
      ivec2 shift = i < 2 ? ivec2(s, 0) : ivec2(0, s);
      ivec2 q = clamp(p + shift, ivec2(0), textureSize(matte, 0) - 1);
      vec3 diff = texelFetch(video, q, 0).rgb - color;
      float neighbor = texelFetch(matte, q, 0).r;
      float delta = neighbor - a;
      float power = dot(diff, diff);
      float weight = 1. / (1. + 160. * power);
      energy += power;
      mass += weight;
      weighted += weight * delta;
      mean += delta * .25;
      projection += diff * delta;
      lo = min(lo, neighbor);
      hi = max(hi, neighbor);
    }
    vec3 slope = projection / (.012 + energy);
    float implied = dot(drift, slope);
    x = clamp(vec4(6. * mean, 2. * (hi - lo), 6. * weighted / mass, 3. * energy), -1., 1.);
    y = clamp(vec4(4. * implied, dot(slope, slope), hi - a, a - lo), -1., 1.);
  }

  void main() {
    ivec2 p = ivec2(gl_FragCoord.xy);
    vec3 color = texelFetch(video, p, 0).rgb;
    float a = texelFetch(matte, p, 0).r;
    float tau = min(a, 1. - a);
    result = vec4(a, color);
    if (valid < .5 || tau <= .005) return;

    vec4 old = texelFetch(prior, p, 0);
    vec3 drift = color - old.gba;
    vec3 d = abs(drift);
    float change = max(d.r, max(d.g, d.b));
    float speed = dot(d, vec3(1./3.));
    float jump = clamp(4. * (old.r - a), -1., 1.);
    vec4 u = vec4(2. * a - 1., 2. * old.r - 1., jump, abs(jump));
    vec4 v = min(vec4(1.), vec4(change * 12., change * 2., speed * 18., tau));
    vec4 x, y;
    measure(p, color, a, drift, 2, x, y);
    ${width > 16 ? 'vec4 farX, farY; measure(p, color, a, drift, 6, farX, farY);' : ''}
    ${inference(fit, width)}
    float retention = .92 * (1. - smoothstep(.12, .70, old.r - a)) / (1. + exp(-cell.x));
    float proposal = 1.6 * a * (1. - a) * clamp(cell.y, -1., 1.);
    float motion = .28 * y.x * clamp(cell.z, -1., 1.);
    float correction = proposal + retention * clamp(old.r - a + motion - proposal, -.42, .42);
${hedge ? `
    float disagreement = old.r - a - correction;
    float trust = (1. - smoothstep(.018, .085, change)) * (1. - smoothstep(.12, .42, abs(disagreement)));
    correction += .68 * trust * disagreement;` : ''}
    result.r = clamp(a + smoothstep(.005, .048, tau) * clamp(correction, -.40, .36), 0., 1.);
  }`
}

export function createMotionHistory(gpu, rgb, alpha, kind, realFit) {
  return assemble(gpu, rgb, alpha, motionShader(kind, realFit))
}

export function assemble(gpu, rgb, alpha, fragment) {
  const { gl } = gpu
  const { w, h } = alpha
  const program = gl.createProgram()
  if (!program) throw Error('Camera history program unavailable')
  function attach(type, source) {
    const shader = gl.createShader(type)
    if (!shader) throw Error('Camera history shader unavailable')
    try {
      gl.shaderSource(shader, '#version 300 es\n' + source)
      gl.compileShader(shader)
      gl.attachShader(program, shader)
    } finally { gl.deleteShader(shader) }
  }
  let slots, keep
  try {
    attach(gl.VERTEX_SHADER, vertex)
    attach(gl.FRAGMENT_SHADER, fragment)
    gl.linkProgram(program)
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw Error('Camera history could not start')
    gl.useProgram(program)
    for (const [i, name] of ['video', 'matte', 'prior'].entries()) {
      gl.uniform1i(gl.getUniformLocation(program, name), i)
    }
    keep = gl.getUniformLocation(program, 'keep')
    slots = [gpu.tensor(h, w, 4).texture, gpu.tensor(h, w, 4).texture]
  } catch (error) {
    gl.deleteProgram(program)
    throw error
  }

  // The backend owns the tensors. Never read from the current draw target.
  let index = 0, last = -Infinity, closed = false
  return {
    reset() { last = -Infinity },
    close() {
      if (!closed) gl.deleteProgram(program)
      closed = true
    },
    run(time = performance.now()) {
      if (closed) throw Error('Camera history closed')
      const dst = slots[index]
      index = 1 - index
      gl.useProgram(program)
      gl.uniform1f(keep, time > last && time - last < 125 ? 1 : 0)
      last = time
      const inputs = [rgb.texture, alpha.texture, slots[index]]
      for (let i = 0; i < inputs.length; i++) {
        gl.activeTexture(gl.TEXTURE0 + i)
        gl.bindTexture(gl.TEXTURE_2D, inputs[i])
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, gpu.fbo)
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, dst, 0)
      gl.viewport(0, 0, w, h)
      gl.bindVertexArray(null)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
      gl.bindFramebuffer(gl.FRAMEBUFFER, null)
      gl.activeTexture(gl.TEXTURE0)
      return dst
    }
  }
}
