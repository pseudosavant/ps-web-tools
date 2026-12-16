// Longpipe Small uses identical weights at each shape. Resize the camera
// before inference. Keep each dimension divisible by the network stride.
const matteSizes = [{ w: 384, h: 224 }, { w: 448, h: 256 }, { w: 512, h: 288 }]

const detailedMatte = matteSizes[1]

export function matteResolution(mobile, initialSize = mobile ? matteSizes[0] : detailedMatte) {
  let level = matteSizes.indexOf(initialSize)
  let slow = 0
  let fast = 0
  let recovery = 0
  return {
    get size() { return matteSizes[level] },
    sample(ms, width, height, frameInterval = 1000 / 30) {
      if (!Number.isFinite(ms) || ms <= 0) return
      // Reserve headroom for the compositor and encoder before stepping
      // up. Drop quality only when inference repeatedly misses a full frame.
      // On a phone, leave more of the frame budget for capture and encoding.
      const budget = mobile ? frameInterval * .6 : frameInterval
      slow = ms > budget ? slow + 1 : Math.max(0, slow - 1)
      fast = ms < 13 ? fast + 1 : 0
      if (recovery) recovery--
      if (slow >= 6 && level > 0) {
        level--
        // A camera or GPU under pressure needs a longer steady period
        // before we spend time compiling another set of shaders.
        recovery = 60
      } else if (fast >= (mobile ? 24 : 12) && !recovery && level < matteSizes.length - 1) {
        const next = matteSizes[level + 1]
        if (Math.max(width, height) < next.w || Math.min(width, height) < next.h) return
        level++
      } else return
      slow = fast = 0
    }
  }
}

// Keep history in this model's GPU context. A new source or orientation
// creates a fresh context. Long gaps and scene changes discard its influence.
export function createTemporalMatte(gpu, rgb, alpha) {
  const { gl } = gpu
  const { w, h } = alpha
  const program = gl.createProgram()
  function shader(type, code) {
    const handle = gl.createShader(type)
    gl.shaderSource(handle, '#version 300 es\n' + code)
    gl.compileShader(handle)
    gl.attachShader(program, handle)
    gl.deleteShader(handle)
  }
  shader(gl.VERTEX_SHADER, `
    uniform highp sampler2D video, prior;
    uniform float weight;
    flat out float history;
    void main() {
      // Check the same nine locations across the frame for a scene cut.
      ivec2 size = textureSize(video, 0);
      float scene = 0.;
      for (int i = 0; i < 9; i++) {
        ivec2 q = size * (2 * ivec2(i % 3, i / 3) + 1) / 6;
        vec3 d = abs(texelFetch(video, q, 0).rgb - texelFetch(prior, q, 0).gba);
        scene += max(d.r, max(d.g, d.b));
      }
      history = weight * (1. - smoothstep(.35, .70, scene));
      gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0., 1.);
    }`)
  shader(gl.FRAGMENT_SHADER, `
    precision highp float;
    uniform highp sampler2D video, matte, prior;
    flat in float history;
    out vec4 result;
    void main() {
      ivec2 p = ivec2(gl_FragCoord.xy);
      vec3 color = texelFetch(video, p, 0).rgb;
      float a = texelFetch(matte, p, 0).r;
      vec4 old = texelFetch(prior, p, 0);
      vec3 diff = abs(color - old.gba);
      float change = max(diff.r, max(diff.g, diff.b));
      float gate = 1. - smoothstep(.025, .09, change);
      float stepSize = old.r - a;
      gate *= 1. - smoothstep(.12,.38,abs(stepSize));
      // Only damp uncertain edges. History can never raise foreground opacity.
      gate *= smoothstep(.05, .12, min(a, 1.-a));
      result = vec4(a + clamp(stepSize * gate * history, -.08, 0.), color);
    }`)
  gl.linkProgram(program)
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program)
    throw new Error('The mask smoothing shader could not start')
  }
  gl.useProgram(program)
  for (const [index, key] of ['video', 'matte', 'prior'].entries()) {
    gl.uniform1i(gl.getUniformLocation(program, key), index)
  }
  const weight = gl.getUniformLocation(program, 'weight')
  // Keep two textures on the GPU for motion history and edge refinement.
  const slots = [0, 1].map(() => gpu.tensor(h, w, 4).texture)
  let current = 0
  let last = -Infinity
  return {
    run() {
      const time = performance.now()
      const dst = slots[current]
      current = 1 - current
      gl.useProgram(program)
      gl.uniform1f(weight, time - last < 125 ? 0.58 : 0)
      last = time
      const textures = [rgb.texture, alpha.texture, slots[current]]
      for (let i = 0; i < 3; i++) {
        gl.activeTexture(gl.TEXTURE0 + i)
        gl.bindTexture(gl.TEXTURE_2D, textures[i])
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
