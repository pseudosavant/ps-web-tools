// The steady fit from benchmarks/hd/temporal.py. One row per hidden unit
// contains 16 inputs, one bias and weights for retention, opacity and motion.
const weights = [
  [0.05579457, -0.25133592, -0.4439261, 0.0505887, 0.6236524, 0.79459041, 0.00484187, -0.22926286, -0.46214536, 0.67404598, 0.2063846, -0.5540356, 0.47104326, 0.20475946, 0.0721899, 0.39477268, -0.26739657, -1.16962433, 0.18925183, -0.14557751],
  [0.15073977, -0.3403753, -0.01818478, 0.16346213, 0.22107248, 0.25723922, 0.22462204, 0.76335263, -0.02206, -0.34009129, -0.07360888, 0.27668196, -0.0588071, 0.13813587, 0.29688603, 0.05161548, -0.00480344, 0.10670014, -0.37106383, 0.64436936],
  [-0.40424111, -0.34103274, -0.52923429, 0.01152705, 0.3056227, 0.88136548, 0.09554192, -0.31519127, 0.24781233, 0.03489972, 0.18888426, 0.01754619, 0.06015011, 0.13163497, 0.21782929, 0.6251933, -0.16170494, -0.82978976, 0.33967549, 0.80385995],
  [-0.41103995, 0.2240629, 0.38619271, -0.44122776, 0.29082385, 0.9380281, 0.1184618, -0.23503754, 0.08932975, -0.60548997, -0.08975139, -0.40508997, -0.43140277, -0.52708304, 0.23424402, -0.21466553, 0.11697066, -0.72094095, -0.81170976, -0.05321444],
  [-1.00920153, -0.12599222, 0.0314451, 0.15012491, 0.21820037, 0.07158665, 0.08248614, -0.05872687, 0.21494995, 0.23519577, -0.07277852, 0.64598387, -0.09924082, -0.43387276, -0.11449645, -0.05924318, 0.25475842, 0.46402386, 0.20963284, 0.61766958],
  [-0.20867999, 0.0189593, -0.36015072, -0.05044851, 0.37494296, 1.13106096, 0.07065669, -0.41988647, 0.39547703, -0.34686324, 0.10362453, -0.53056145, -0.01859747, 0.44689631, 0.30166507, 0.45395434, -0.23101859, -1.19001305, 0.36131766, -0.61474395],
  [0.1382304, 0.48655349, 0.31486732, 0.0411588, -0.03919191, -0.48006743, -0.08423611, -0.42035833, 0.34040865, 0.28721535, 0.42381251, 0.43998957, -0.03934713, -0.08224214, -0.09473725, 0.1021837, 0.11525916, 0.49671009, 0.27574617, 0.10123504],
  [-0.04680742, -0.1126782, 0.07572947, -0.08177272, -0.3434639, 0.24513827, -0.12521426, 0.01528128, -0.04246249, -0.10201544, -0.06320982, -0.05270803, -0.05556964, -0.33032826, -0.17267293, -0.31660879, -0.29067543, 0.38251302, 0.1254133, 0.35795531],
  [0.25396791, 0.20220783, 0.37180802, 0.47992, 0.1428379, -0.32871875, 0.01270353, -0.32414415, 0.16403189, 0.17317049, 0.28537601, 0.2535654, 0.0272853, -0.05131795, -0.1551279, 0.21401344, 0.36370739, 0.42599857, 0.06718716, -0.03847805],
  [-0.31345814, -0.91034126, -0.68187815, 0.28277099, -0.7052421, -1.21918118, -0.34071904, -0.15861788, 0.32012305, -0.13850601, -0.14245322, -0.85276592, -0.52803481, -0.09140122, -0.16537066, -1.23133945, 0.35023579, 1.98121274, -0.77178919, -0.02300169],
  [0.29172063, -0.3671757, -0.59939659, 0.35619673, -0.30110711, -1.15541601, 0.14648847, 0.26314807, 0.07377897, -0.80877846, -0.21811384, 0.26373932, 0.59400105, -0.15032065, 0.15355034, -0.17851022, 0.47390327, 1.48960662, -0.21816404, 0.35576481],
  [0.03318648, -0.27735189, -0.29754508, 0.23150882, 0.39030945, 0.30768079, 0.12308186, 0.27551323, 0.03791533, -0.33189636, 0.28219715, -0.08562996, -0.24730556, 0.24171877, 0.00858023, 0.16670248, 0.0247406, -0.28766674, -0.35444239, 0.10457341],
]
const bias = [-0.34570938, 0.43029755, 0.17109051]

const vec = (row, start) =>
  'vec4(' + row.slice(start, start + 4).map(v => v.toFixed(8)).join(',') + ')'

// Keep the same order of products and additions as the validated shader.
function correction() {
  const blocks = []
  const outputs = bias.map(value => value.toFixed(8))
  for (let i = 0; i < weights.length; i += 4) {
    const group = weights.slice(i, i + 4)
    const units = group.map(row => `${row[16].toFixed(8)} +
      dot(u, ${vec(row, 0)}) + dot(v, ${vec(row, 4)}) +
      dot(x, ${vec(row, 8)}) + dot(y, ${vec(row, 12)})`)
    blocks.push(`vec4 hidden${i} = max(vec4(0.), vec4(${units.join(', ')}));`)
    for (let j = 0; j < outputs.length; j++) {
      const channels = group.map(row => row[17 + j])
      outputs[j] += ` + dot(hidden${i}, ${vec(channels, 0)})`
    }
  }
  return blocks.join('\n    ') + '\n    vec3 cell = vec3(' + outputs.join(', ') + ');'
}

// The previous corrected opacity is the recurrent state. Compare colors in
// the same mask coordinates, so this pass needs no extra full-frame surface.
const vertex = `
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

const fragment = `
  precision highp float;
  uniform highp sampler2D video, matte, prior;
  flat in float valid;
  out vec4 result;
  void main() {
    ivec2 p = ivec2(gl_FragCoord.xy);
    vec3 color = texelFetch(video, p, 0).rgb;
    float a = texelFetch(matte, p, 0).r;
    float confidenceGap = min(a, 1. - a);
    result = vec4(a, color);
    if (valid < .5 || confidenceGap <= .015) return;

    vec4 old = texelFetch(prior, p, 0);
    vec3 d = abs(color - old.gba);
    float change = max(d.r, max(d.g, d.b));
    float speed = dot(d, vec3(1./3.));
    float jump = clamp(4. * (old.r - a), -1., 1.);
    vec4 u = vec4(2. * a - 1., 2. * old.r - 1., jump, abs(jump));
    vec4 v = min(vec4(1.), vec4(change * 12., change * 2., speed * 18., confidenceGap));

    // Project the measured color change onto the local opacity gradient.
    float energy = 0., mass = 0., weighted = 0., mean = 0., lo = a, hi = a;
    vec3 projection = vec3(0.);
    for (int i = 0; i < 4; i++) {
      int s = i % 2 == 0 ? 2 : -2;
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
    float implied = dot(color - old.gba, slope);
    vec4 x = clamp(vec4(6. * mean, 2. * (hi - lo), 6. * weighted / mass, 3. * energy), -1., 1.);
    vec4 y = clamp(vec4(4. * implied, dot(slope, slope), hi - a, a - lo), -1., 1.);
    ${correction()}
    float retention = .92 / (1. + exp(-cell.x));
    float proposal = .85 * a * (1. - a) * clamp(cell.y, -1., 1.);
    float motion = .20 * y.x * clamp(cell.z, -1., 1.);
    float correction = proposal + retention * clamp(old.r - a + motion - proposal, -.30, .30);

    // Cap both directions, tapering to zero for confident predictions.
    result.r = clamp(a + smoothstep(.015, .07, confidenceGap) *
      clamp(correction, -.24, .24), 0., 1.);
  }`

export function createCameraHistory(gpu, rgb, alpha) {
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
