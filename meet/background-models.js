// Only upgrade after measuring available time on this camera. Model widths
// are independent of output dimensions and include portrait orientations.
const matteSizes = [
  { w: 384, h: 224 }, { w: 448, h: 256 }, { w: 512, h: 288 },
  { w: 640, h: 384 }, { w: 1024, h: 640 }, { w: 1280, h: 768 }
]

export function matteLimit(mobile, renderer, height, detail, packed = false) {
  if (detail === 'light') return 448
  if (!mobile && renderer === 'webgpu' && detail === 'xl-webgpu') return height === 1080 ? 1280 : 1024
  if (!mobile && renderer === 'webgpu' && packed && height === 720 && detail === 'auto') return 640
  if (mobile || renderer !== 'webgl') return 512
  if (detail === 'xl') return height === 1080 ? 1280 : 1024
  return height === 1080 ? 448 : 640
}

const detailedMatte = matteSizes[1]

// Adapt the output independently of network input size. Require two poor
// delivery windows or consecutive sender pressure reports before dropping HD.
// A failed retry doubles the time spent at the lower resolution.
export function effectResolution(defaultHeight, requested) {
  let hd = requested === 1080
  let limited = false, pressure = 0, misses = 0, healthy = 0
  let cooldown = 15000, retry = 0, windowStart, frames = 0, budget = 0
  function resetWindow() {
    windowStart = undefined
    frames = budget = 0
  }
  function reduce(now) {
    if (!limited && retry && now - retry < 30000) cooldown = Math.min(120000, cooldown * 2)
    limited = true
    healthy = misses = 0
    retry = now + cooldown
    resetWindow()
  }
  return {
    get height() { return hd && !limited ? 1080 : defaultHeight },
    get targetHeight() { return hd ? 1080 : defaultHeight },
    // Compiling a new camera graph can stall individual frames. Restart
    // the delivery sample without lifting encoder limits or retry backoff.
    restartDelivery() {
      misses = healthy = 0
      resetWindow()
    },
    setHeight(height) {
      if (hd === (height === 1080)) return
      hd = height === 1080
      limited = false
      pressure = healthy = misses = retry = 0
      cooldown = 15000
      resetWindow()
    },
    preferDetail(now = performance.now()) {
      if (hd && !limited) reduce(now)
    },
    samplePressure(value, now = performance.now()) {
      if (!hd) return
      pressure = value > 0 ? pressure + 1 : 0
      if (pressure >= 2) reduce(now)
    },
    frame(interval, now = performance.now(), readyForHD = true) {
      if (!hd) return
      if (windowStart === undefined || now - windowStart > 2500) {
        resetWindow()
        windowStart = now
        return
      }
      frames++
      budget += interval
      const elapsed = now - windowStart
      if (elapsed < 1000) return
      // Use the current camera cadence, including mobile and low light.
      const delivered = budget / elapsed
      if (delivered < .88 && frames >= 2) misses++
      else misses = 0
      healthy = readyForHD && delivered >= .94 ? healthy + 1 : 0
      resetWindow()
      windowStart = now
      if (misses >= 2) reduce(now)
      else if (limited && now >= retry && healthy >= 5 && !pressure) {
        limited = false
        healthy = 0
      }
    }
  }
}

export function matteResolution(mobile, initialSize = mobile ? matteSizes[0] : detailedMatte, packedXL = false) {
  let level = matteSizes.indexOf(initialSize)
  let slow = 0
  let fast = 0
  let recovery = 0, requestedXL = false, retryHD = false, retrySmall = false
  let lateWindows = 0
  let start, elapsedBudget = 0, delivered, windows = 0
  function resetWindow() {
    start = delivered = undefined
    lateWindows = windows = 0
    elapsedBudget = 0
  }
  return {
    get size() { return matteSizes[level] },
    restartDelivery() {
      slow = fast = 0
      resetWindow()
    },
    // Fence time includes driver scheduling and queueing. Measure actual
    // cadence between presentations before spending more on a larger mask.
    frame(interval, now = performance.now()) {
      if (mobile) return
      if (start === undefined || now - start > 2500) {
        resetWindow()
        start = now
        return
      }
      elapsedBudget += interval
      if (now - start >= 1000) {
        delivered = elapsedBudget / (now - start)
        windows++
        lateWindows = delivered < .90 ? lateWindows + 1 : 0
        start = now
        elapsedBudget = 0
      }
    },
    sample(ms, width, height, frameInterval = 1000 / 30, cap = 512, integer = false) {
      // Source size can change without reopening the camera.
      const long = Math.max(width, height), short = Math.min(width, height)
      // Explicit packed XL has a different decoder. Step directly
      // between Small and XL without building an intermediate network.
      const fits = size => size.w <= cap && size.w <= long && size.h <= short && !(packedXL && size.w === 640)
      if (!fits(matteSizes[level])) {
        while (level > 0 && !fits(matteSizes[level])) level--
        resetWindow()
        retrySmall = false
        slow = fast = recovery = 0
        return
      }
      if (!Number.isFinite(ms) || ms <= 0) return
      // Reserve headroom for the compositor and encoder before stepping
      // up. Drop quality only when inference repeatedly misses a full frame.
      // On a phone, leave more of the frame budget for capture and encoding.
      const budget = frameInterval * (mobile ? .6 : level >= 3 ? .82 : 1)
      // A new HD or packed XL worker can specialize shaders during its
      // first second. Let it settle before spending time on another build.
      const packed = packedXL && level >= 4
      const settling = (packed ? lateWindows < 2 : (level === 3 || (retryHD && recovery > 0)) && windows < 2) &&
        (delivered === undefined || delivered >= .70)
      const timely = packed ? delivered >= .90 || settling :
        cap >= 640 && (delivered >= .94 || settling) && ms < frameInterval * 1.5
      const late = cap >= 640 && level >= 3 && delivered < .86 && !settling
      slow = late || (ms > budget && !timely) ? slow + 1 : Math.max(0, slow - 1)
      // First try the explicitly requested XL model with a protected worker
      // still running. If it is too slow, normal recovery thresholds apply.
      if (!requestedXL && level < 4 && fits(matteSizes[4]) && ms < frameInterval && !recovery) {
        requestedXL = true
        level = 4
        resetWindow()
        slow = fast = 0
        return
      }
      // GPU fences include scheduler delays. Occasional slow probes should
      // erode confidence, without resetting several seconds of evidence.
      const reduced = retrySmall && level === 1 && integer
      if (cap >= 640) {
        const headroom = level < 3 ? .7 : level === 3 ? .5 : .35
        // After a failed upgrade, require both steady delivery and spare
        // GPU time before rebuilding the larger graph. This includes a
        // packed 448 mask still recovering from an overloaded 512.
        if (packed && level === 4) {
          // The cost of Small does not predict full XL. Require headroom
          // on the 1024 graph before building a second, larger XL worker.
          if (fits(matteSizes[5]) && delivered >= .94 && ms < frameInterval * .65) fast++
          else fast = Math.max(0, fast - 2)
        } else if ((retryHD && level === 2) || reduced) {
          if (delivered >= .94 && ms < Math.min(24, frameInterval * headroom)) fast++
          else fast = Math.max(0, fast - 2)
        } else if (level < 3 && timely && !recovery) fast++
        else if (ms < Math.min(24, frameInterval * headroom) && !late) fast++
        else fast = Math.max(0, fast - 2)
      } else fast = ms < 13 && (!reduced || delivered >= .94) ? fast + 1 : 0
      if (recovery) recovery--
      const threshold = level === 3 && delivered < .70 ? 4 : 6
      // The 384 grid uses the larger floating-point graph. A working
      // packed 448 graph is cheaper to keep. Smaller sources can still
      // step down above, as can renderers that fell back to floating point.
      if (slow >= threshold && level > (integer ? 1 : 0)) {
        const repeated = integer && !mobile && !packedXL && windows < 12 &&
          ((level === 3 && retryHD) || (level === 2 && retrySmall))
        if (level === 3 || (packed && level === 4)) retryHD = true
        retrySmall = integer && level === 2 && !packedXL && !mobile
        level = packed && level === 4 ? 2 : level - 1
        // A quick second failure costs another shader build. Add four
        // seconds at 30 fps, without delaying the first retry.
        recovery = repeated ? 90 : 60
      } else if (fast >= (packed ? 14 : mobile || level >= 4 ? 24 : 12) && !recovery && level < matteSizes.length - 1) {
        // Avoid two consecutive shader builds on the way to HD.
        const target = packedXL && level === 2 ? 4 :
          level === 1 && !retryHD && fits(matteSizes[3]) ? 3 : level + 1
        if (!fits(matteSizes[target])) return
        level = target
      } else return
      resetWindow()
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
    reset() { last = -Infinity },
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
