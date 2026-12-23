import { blurRadius, fineBlur, fineGaussian, gaussian, halfGrid } from './longpipe-kernel.js'
import { detailWGSL } from './longpipe-detail.js'

// Longpipe's WebGPU model and the compositor share a device. Only the final
// opaque video frame leaves the worker. All texture coordinates start at top left.
const plane = `
  @vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    return vec4f(select(-1., 3., i == 1), select(-1., 3., i == 2), 0., 1.);
  }
`

// Four bilinear samples give a box filter at 4:1 downsampling. Keep the
// original camera texture for the full-resolution foreground.
const downsample = `
  @group(0) @binding(0) var camera: texture_2d<f32>;
  @group(0) @binding(1) var linear: sampler;

  fn box(uv: vec2f, size: vec2f) -> vec3f {
    let d = select(vec2f(0.), 0.25 / size, vec2f(textureDimensions(camera)) > size);
    return 0.25 * (textureSampleLevel(camera, linear, uv - d, 0.).rgb +
                   textureSampleLevel(camera, linear, uv + d, 0.).rgb +
                   textureSampleLevel(camera, linear, uv + d * vec2f(1., -1.), 0.).rgb +
                   textureSampleLevel(camera, linear, uv + d * vec2f(-1., 1.), 0.).rgb);
  }
`

function inferenceShaders(width, height, dtype, compact) {
  const tensor = dtype === 'f16' ? 'enable f16; alias T = vec4<f16>;' : 'alias T = vec4f;'
  const input = `${tensor}
    ${downsample}
    @group(0) @binding(2) var<storage, read_write> rgb: array<${compact ? 'f16' : 'T'}>;
    @compute @workgroup_size(8, 8) fn ingest(@builtin(global_invocation_id) id: vec3u) {
      let size = vec2f(${width}, ${height});
      let uv = (vec2f(id.xy) + 0.5) / size;
      let i = id.y * ${width}u + id.x;
      let color = T(vec4f(box(uv, size), 1.));
      ${compact ? `rgb[3u*i] = color.r;
      rgb[3u*i+1u] = color.g;
      rgb[3u*i+2u] = color.b;` : 'rgb[i] = color;'}
    }`

  // Same motion gate as the WebGL matte. Carry opacity and low-resolution
  // motion cues only. Never blend a prior camera frame into the new one.
  const matte = `${tensor}
    @group(0) @binding(0) var<storage, read> rgb: array<T>;
    @group(0) @binding(1) var<storage, read> alpha: array<T>;
    @group(0) @binding(2) var prior: texture_2d<f32>;
    @group(0) @binding(3) var<uniform> weight: f32;
    struct Vertex {
      @builtin(position) pos: vec4f,
      @location(0) @interpolate(flat) history: f32,
    }
    fn distanceRGB(a: vec3f, b: vec3f) -> f32 {
      let d = abs(a - b);
      return max(d.r, max(d.g, d.b));
    }
    @vertex fn vs(@builtin(vertex_index) i: u32) -> Vertex {
      var scene = 0.;
      for (var k = 0u; k < 9; k++) {
        let p = textureDimensions(prior) * (2u * vec2u(k % 3, k / 3) + 1u) / 6u;
        scene += distanceRGB(vec3f(rgb[p.y * ${width}u + p.x].rgb), textureLoad(prior, p, 0).gba);
      }
      return Vertex(vec4f(select(-1.,3.,i == 1),select(-1.,3.,i == 2),0.,1.),
                    weight * (1. - smoothstep(.35, .70, scene)));
    }
    @fragment fn fs(v: Vertex) -> @location(0) vec4f {
      let p = vec2u(v.pos.xy);
      let i = p.y * ${width}u + p.x;
      let old = textureLoad(prior, p, 0);
      let color = vec3f(rgb[i].rgb);
      let a = f32(alpha[i].r);
      let step = old.r - a;
      let gate = (1. - smoothstep(.025, .09, distanceRGB(color, old.gba))) *
                 (1. - smoothstep(.12, .38, abs(step))) * smoothstep(.05, .12, min(a, 1.-a));
      return vec4f(a + clamp(step * gate * v.history, -.08, 0.), color);
    }`
  return { input, matte }
}

const transfer = `
  fn decodeSRGB(c: vec3f) -> vec3f {
    return select(pow((c+.055)/1.055,vec3f(2.4)),c/12.92,c<=vec3f(.04045));
  }
  fn encodeSRGB(c: vec3f) -> vec3f {
    return select(1.055*pow(max(c,vec3f(0.)),vec3f(1./2.4))-.055,12.92*c,c<=vec3f(.0031308));
  }`

// Weight each linear-light sample by background coverage before averaging.
const isolate = `${plane}${transfer}
  @group(0) @binding(0) var camera: texture_2d<f32>;
  @group(0) @binding(1) var linear: sampler;
  @group(0) @binding(2) var mask: texture_2d<f32>;
  override fine: bool = false;
  override linearInput: bool = false;
  fn sampleAt(uv: vec2f) -> vec4f {
    let coverage = 1. - textureSampleLevel(mask, linear, uv, 0.).r;
    if (coverage == 0.) { return vec4f(0.); }
    let value = textureSampleLevel(camera, linear, uv, 0.).rgb;
    if (linearInput) { return vec4f(value, 1.) * (coverage * coverage); }
    let color = decodeSRGB(value);
    return vec4f(color, 1.) * (coverage * coverage);
  }
  @fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
    if (fine) {
      // One bilinear sample covers each 2×2 cell of the camera.
      let halfSize = max(vec2f(2.), floor(vec2f(textureDimensions(camera)) / 2. + .5));
      return sampleAt(p.xy / halfSize);
    }
    let size = max(vec2f(2.), floor(vec2f(textureDimensions(camera)) / 4. + .5));
    let uv = p.xy / size;
    let stepUV = .25 / size;
    let d = vec2f(stepUV.x, -stepUV.y);
    return .25 * (sampleAt(uv + stepUV) + sampleAt(uv - stepUV)
                + sampleAt(uv + d) + sampleAt(uv - d));
  }`

// For the light levels only, stabilize the already blurred background
// inside the vertical pass. Never recycle an unblurred camera pixel.
function blurShader(stabilize) {
  return `${plane}
  @group(0) @binding(0) var src: texture_2d<f32>;
  @group(0) @binding(1) var linear: sampler;
  @group(0) @binding(2) var<uniform> taps: array<vec4f, 13>;
  @group(0) @binding(3) var mask: texture_2d<f32>;
  ${stabilize ? `
  @group(0) @binding(4) var previous: texture_2d<f32>;
  @group(0) @binding(5) var<uniform> valid: vec2f;
  const horizontal = false;` : 'override horizontal: bool;'}
  @fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
    let pixel = 1. / vec2f(textureDimensions(src));
    let dir = select(vec2f(0., pixel.y), vec2f(pixel.x, 0.), horizontal);
    let uv = p.xy * pixel;
    let radius = 1. - .55 * smoothstep(.02, .92, textureSampleLevel(mask, linear, uv, 0.).r);
    var sum = taps[0].x * textureSampleLevel(src, linear, uv, 0.);
    for (var i = 1u; i <= u32(taps[0].y); i++) {
      let delta = radius * taps[i].y * dir;
      sum += taps[i].x * (textureSampleLevel(src, linear, uv + delta, 0.) +
                          textureSampleLevel(src, linear, uv - delta, 0.));
    }
    ${stabilize ? `
    if (valid.y > 0. && sum.a > .998) {
      let old = textureLoad(previous, vec2u(p.xy), 0);
      if (old.a > .998) {
        // Scale squared differences by brightness for a roughly constant
        // tolerance in display space. Discard history on color changes.
        let d = old.rgb - sum.rgb;
        let cost = d * d / (old.rgb + sum.rgb + .008);
        let delta = max(cost.r, max(cost.g, cost.b));
        let keep = .67 * (1. - smoothstep(.00025, .0018, delta));
        return vec4f(sum.rgb + keep * d, sum.a);
      }
    }` : ''}
    return sum;
  }`
}

const blur = blurShader(false)
const quietBlur = blurShader(true)

// Correct only fractional output opacity. The next prediction still uses
// the model's own history. Never feed the extrapolation back into itself.
const motion = `
  @group(0) @binding(4) var earlier: texture_2d<f32>;
  @group(0) @binding(5) var<uniform> recent: f32;
  fn movingEdge(uv: vec2f, a: f32) -> f32 {
    if (recent <= 0. || a <= 0. || a >= 1.) { return a; }
    let delta = textureSampleLevel(mask, linear, uv, 0.) - textureSampleLevel(earlier, linear, uv, 0.);
    let d = abs(delta.gba);
    let w = smoothstep(.0125, .100, max(d.x, max(d.y, d.z)));
    // Lead a moving edge furthest at the start of its transition.
    // A smaller lead near the destination limits overshoot.
    let left = select(a, 1. - a, delta.r > 0.);
    let gain = .25 + smoothstep(.08, .70, left);
    let advance = w * clamp(delta.r, -.17, .17) * gain;
    let stable = (1. - w) * (1. - smoothstep(.1, .4, abs(delta.r)));
    let hold = stable * clamp(delta.r, -.20, .20);
    let moved = clamp(a + advance - .40 * hold, 0., 1.);
    // Fade out the small translucent tail without hardening the center.
    let fade = 1. - smoothstep(0., .29, min(moved, 1. - moved));
    return clamp(moved + .83 * fade * (round(moved) - moved), 0., 1.);
  }`

function composite(useBlur, adjustMotion, noise, meter, imageOnly, temporal) {
  const correct = value => meter ? `(${value}) * levels.rgb + levels.a` : value
  const original = 'textureLoad(camera, vec2u(p.xy), 0).rgb'
  const foreground = noise ? `cleanCamera(${original}, uv, grain).rgb` : original
  const input = `${noise?.vertex ?? plane}
    @group(0) @binding(0) var camera: texture_2d<f32>;
    @group(0) @binding(1) var linear: sampler;
    ${meter ? `@group(0) @binding(${imageOnly ? 2 : adjustMotion ? 6 : 4}) var<uniform> levels: vec4f;` : ''}
    ${noise?.fragment ?? ''}`
  const start = `@fragment fn fs(@builtin(position) p: vec4f${noise ? ', @location(0) @interpolate(flat) grain: vec2f' : ''}) -> @location(0) vec4f {
      let size = vec2f(textureDimensions(camera));
      let uv = p.xy / size;`
  if (temporal) return `${input}
    ${noise.temporal}
    @fragment fn fs(@builtin(position) p: vec4f, @location(0) @interpolate(flat) grain: vec2f) -> Filtered {
      let uv = p.xy / vec2f(textureDimensions(camera));
      let now = ${original};
      let estimate = cleanCamera(now, uv, grain);
      if (estimate.a == 0.) { return Filtered(vec4f(${correct('now')}, 1.), vec4f(0.)); }
      let saved = textureLoad(prior, vec2u(p.xy), 0);
      let clean = stabilize(now, estimate, saved, grain);
      return Filtered(vec4f(${correct('clean')}, 1.), vec4f(clean, estimate.a));
    }`
  if (imageOnly) return `${input}
    ${start}
      return vec4f(${correct(foreground)}, 1.);
    }`
  // When all four values are the same endpoint, neither the camera guide
  // nor detail refinement can change the opacity. Center the gather on
  // exactly the same four texels as guided, even at fractional zoom levels.
  const endpoints = useBlur || noise ? `
      let dim = vec2f(textureDimensions(mask));
      let center = (floor(uv * dim - .5) + 1.) / dim;
      let corners = textureGather(0, mask, linear, center);
      ${useBlur ? `if (all(corners == vec4f(0.))) {
        let field = textureSampleLevel(back, linear, uv, 0.);
        return vec4f(${correct('encodeSRGB(field.rgb / max(field.a, 0.0001))')}, 1.);
      }` : ''}
      if (all(corners == vec4f(1.))) {
        return vec4f(${correct(foreground)}, 1.);
      }` : ''
  const background = useBlur ? `
    let field = textureSampleLevel(back, linear, uv, 0.);
    let bg = field.rgb / max(field.a, 0.0001);
    return vec4f(${correct('encodeSRGB(mix(bg, decodeSRGB(color), a))')}, 1.);` : `
    let ratio = vec2f(textureDimensions(back)) / size;
    let covered = (uv - .5) * min(ratio.x, ratio.y) / ratio + .5;
    let layer = textureSampleLevel(back, linear, covered, 0.);
    let bg = mix(vec3f(49.,67.,94.)/255., layer.rgb, layer.a);
    return vec4f(mix(bg, ${correct('color')}, a), 1.);`
  return `${input}
    @group(0) @binding(2) var mask: texture_2d<f32>;
    @group(0) @binding(3) var back: texture_2d<f32>;
    ${useBlur ? transfer : ''}
    ${detailWGSL}
    ${adjustMotion ? motion : ''}
    // Joint upsampling with the full camera picture as the color guide.
    fn guided(uv: vec2f, rgb: vec3f) -> f32 {
      let dim = textureDimensions(mask);
      let cell = uv * vec2f(dim) - .5;
      let f = fract(cell);
      let lo = vec2i(floor(cell));
      var acc = vec2f(0.);
      for (var i = 0; i < 4; i++) {
        let v = vec2i(i & 1, i >> 1u);
        let value = textureLoad(mask, clamp(lo + v, vec2i(0), vec2i(dim) - 1), 0);
        let d = rgb - value.gba;
        let space = 1. - abs(f - vec2f(v));
        let score = space.x * space.y / (1. + 45. * dot(d,d));
        acc += vec2f(value.r, 1.) * score;
      }
      return clamp(acc.x / acc.y, 0., 1.);
    }
    ${start}${endpoints}
      let color = textureLoad(camera, vec2u(p.xy), 0).rgb;
      let refined = refineDetail(uv, color, guided(uv, color));
      let a = ${adjustMotion ? 'movingEdge(uv, refined)' : 'refined'};
      ${background}
    }`
}

export async function createGpuEffect(settings) {
  if (settings.mode === 'off') return createRenderer(settings)
  // XL is optional. Reject an unsupported graph so the current protected
  // worker keeps running instead of allocating a floating-point XL graph.
  if (settings.config && settings.config === settings.lib.TIER_CONFIG?.xl) {
    if (!settings.learned || !globalThis.Float16Array ||
        !navigator.gpu?.wgslLanguageFeatures?.has('packed_4x8_integer_dot_product')) {
      throw new Error('Packed XL unavailable')
    }
    const [{ installIntegerKernels, inputChannels }, { historyWGSL, historyShader }] = await Promise.all([
      import('./longpipe-xl.js'), import('./longpipe-history-wg.js')
    ])
    return createRenderer({ ...settings, optimized: { installIntegerKernels, inputChannels, historyWGSL, historyShader, requireInteger: true } })
  }
  // For Small, start with a fresh GPU device
  // if this driver's shader compiler or pipeline validation rejects it.
  if (settings.learned && settings.config === settings.lib.TIER_CONFIG?.small &&
      Math.max(settings.width, settings.height) >= 448 && globalThis.Float16Array &&
      navigator.gpu?.wgslLanguageFeatures?.has('packed_4x8_integer_dot_product')) {
    try {
      const [{ installIntegerKernels }, { historyWGSL, historyShader }] = await Promise.all([
        import('./longpipe-integer.js'), import('./longpipe-history-wg.js')
      ])
      return await createRenderer({ ...settings, optimized: { installIntegerKernels, historyWGSL, historyShader } })
    } catch { /* Retry the floating-point graph before the first protected frame. */ }
  }
  return createRenderer(settings)
}

async function createRenderer({ mode, background, width, height, optimized, temporalDenoise, weights, config, lib, noise, meter }) {
  const canvas = new OffscreenCanvas(width, height)
  const adapter = await navigator.gpu?.requestAdapter()
  if (!adapter || adapter.info?.isFallbackAdapter || adapter.isFallbackAdapter) throw new Error('WebGPU unavailable')
  const half = adapter.features.has('shader-f16')
  if (!half && optimized?.requireInteger) throw new Error('XL requires shader-f16')
  const device = await adapter.requestDevice({ requiredFeatures: half ? ['shader-f16'] : [] })
  let failure, closed = false
  function close() {
    if (!closed) {
      closed = true
      device.destroy()
    }
  }
  device.lost.then(() => { failure = new Error('Lost WebGPU device') })
  device.addEventListener('uncapturederror', e => { failure = e.error })
  function check() {
    if (failure) throw failure
    if (closed) throw new Error('Background processing stopped')
  }

  const jobs = []
  try {
    check()
    device.pushErrorScope('validation')
    const dtype = half ? 'f16' : 'f32'
    const imageOnly = mode === 'off'
    // No temporal color buffer can be bound to a blur or replacement.
    const temporal = imageOnly && temporalDenoise && !!noise?.temporal
    const gpu = imageOnly ? null : await lib.WebGPUBackend.create({ device, canvas, dtype })
    const integer = !!optimized?.installIntegerKernels(gpu, jobs)
    if (!integer && optimized?.requireInteger) throw new Error('Packed XL unavailable')
    const compact = integer && optimized.inputChannels === 3
    const input = gpu?.tensor(height, width, compact ? 3 : 4)
    const model = gpu && new lib.TierModel(gpu, input, weights.base, weights.wrapper, config.wrapper, config.base)
    const shaders = gpu && inferenceShaders(width, height, dtype, compact)
    if (integer) {
      // Both packed graphs write one half per pixel. The reference uses four.
      const history = model.output.c === 1 ? optimized.historyShader(true, compact) : optimized.historyWGSL
      shaders.matte = 'enable f16; alias T = vec4h;' + history
    }
    // Start the compositor alongside the integer network. Retain synchronous
    // creation for the floating-point fallback if a driver rejects async work.
    const compositor = jobs.length
    const compute = (integer && device.createComputePipelineAsync) || device.createComputePipeline
    const render = (integer && device.createRenderPipelineAsync) || device.createRenderPipeline
    jobs.push(gpu && compute.call(device, {
      layout: 'auto', compute: { module: device.createShaderModule({ code: shaders.input }), entryPoint: 'ingest' }
    }))
    const modules = new Map()
    const compile = (code, format = 'rgba16float', constants = {}, saveColor = false) => {
      if (!modules.has(code)) modules.set(code, device.createShaderModule({ code }))
      const module = modules.get(code)
      const targets = [{ format }]
      if (saveColor) targets.push({ format: 'rgba8unorm' })
      return render.call(device, {
        layout: 'auto', vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets, constants }
      })
    }
    const pipeline = (...args) => jobs.push(compile(...args))
    const useBlur = mode === 'blur'
    // Opacity and guide colors are bounded. Halve the two history textures
    // on the measured HD and compact XL grids. Keep inference at full precision.
    const grid = Math.max(width, height)
    const historyFormat = integer && (grid === 640 || grid === 1024) ? 'rgba8unorm' : 'rgba16float'
    if (gpu) pipeline(shaders.matte, historyFormat)
    else jobs.push(null)
    const adjustMotion = optimized?.requireInteger === true
    const display = imageOnly && canvas.getContext('webgpu')
    const format = gpu?.canvasFormat ?? navigator.gpu.getPreferredCanvasFormat()
    if (display) display.configure({ device, format, alphaMode: 'opaque' })
    pipeline(composite(useBlur, adjustMotion, noise, meter, imageOnly, temporal), format, {}, temporal)
    if (useBlur) {
      pipeline(isolate)
      pipeline(blur, 'rgba16float', { horizontal: 1 })
      pipeline(blur, 'rgba16float', { horizontal: 0 })
      pipeline(isolate, 'rgba16float', { fine: 1, linearInput: 1 })
      pipeline(isolate, 'rgba16float', { linearInput: 1 })
      pipeline(quietBlur)
    }
    // Keep camera conversion and inference in one encoder. Compiling the
    // optional import path must never prevent the regular copy from working.
    let directMeter, checkedMeter = false
    let convert, directColor, checkedImport = false, checkedColor = false
    if (typeof device.importExternalTexture === 'function' && typeof VideoFrame === 'function') {
      device.pushErrorScope('validation')
      let candidate
      try {
        candidate = compile(`${plane}
          @group(0) @binding(0) var video: texture_external;
          @fragment fn fs(@builtin(position) p:vec4f) -> @location(0) vec4f {
            return vec4f(textureLoad(video, vec2u(p.xy)).rgb, 1.);
          }`, 'rgba8unorm')
      } catch { /* The synchronous compiler can reject external textures. */ }
      jobs.push(Promise.all([candidate, device.popErrorScope()]).then(([program, error]) => {
        if (!error) convert = program
      }, () => {}))
      // Color alone needs no neighborhood reads. Combine conversion and
      // correction in one pass. Round to the same normalized 8-bit values
      // as the two-pass renderer. Meter the original, uncorrected video.
      if (imageOnly && meter && !noise) {
        device.pushErrorScope('validation')
        let fast
        try {
          fast = compile(`${plane}
            @group(0) @binding(0) var video: texture_external;
            @group(0) @binding(1) var<uniform> levels: vec4f;
            @fragment fn fs(@builtin(position) p:vec4f) -> @location(0) vec4f {
              let rgb = round(saturate(textureLoad(video, vec2u(p.xy)).rgb) * 255.) / 255.;
              return vec4f(rgb * levels.rgb + levels.a, 1.);
            }`, format)
        } catch { /* Keep the ordinary conversion. */ }
        jobs.push(Promise.all([fast, device.popErrorScope()]).then(([program, error]) => {
          if (!error) directColor = program
        }, () => {}))
        // The centers of a 64 by 36 probe on a 1280 or 1920 camera
        // sit between four texels. Quantize each one before averaging,
        // just as the intermediate RGBA8 texture does.
        device.pushErrorScope('validation')
        let probeProgram
        try {
          probeProgram = compile(`${plane}
            @group(0) @binding(0) var video: texture_external;
            fn tap(p: vec2u) -> vec3f {
              return round(saturate(textureLoad(video, p).rgb) * 255.);
            }
            @fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
              let i = vec2u(p.xy * vec2f(textureDimensions(video)) / vec2f(64., 36.));
              let a = tap(i - vec2u(1));
              let b = tap(i - vec2u(0, 1));
              let c = tap(i - vec2u(1, 0));
              let d = tap(i);
              return vec4f((a+b+c+d) / 1020., 1.);
            }`, 'rgba8unorm')
        } catch { /* Fall back to metering the ordinary camera texture. */ }
        jobs.push(Promise.all([probeProgram, device.popErrorScope()]).then(([program, error]) => {
          if (!error) directMeter = program
        }, () => {}))
      }
    }
    const resources = (program, ...items) => device.createBindGroup({
      layout: program.getBindGroupLayout(0),
      entries: items.map((resource, binding) => ({ binding, resource }))
    })
    const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' })
    // Once the first frame establishes levels, read a tiny camera sample
    // asynchronously. Use the existing upload, never the rendered backdrop.
    // A 64 pixel row is exactly one aligned 256 byte copy.
    const probeIndex = jobs.length
    if (meter) pipeline(`${plane}
      @group(0) @binding(0) var source: texture_2d<f32>;
      @group(0) @binding(1) var linear: sampler;
      @fragment fn fs(@builtin(position) p: vec4f) -> @location(0) vec4f {
        return textureSampleLevel(source, linear, p.xy / vec2f(64., 36.), 0.);
      }`, 'rgba8unorm')
    const sample = meter && device.createTexture({ size: [64, 36], format: 'rgba8unorm',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC })
    const sampleView = sample?.createView()
    const readback = meter && device.createBuffer({ size: 256 * 36, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST })
    let sampleGroup, reading = false, asyncLevels = !!meter
    const uniform = size => device.createBuffer({ size, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
    const history = gpu && uniform(16)
    const weightsApplied = history && new Float32Array(2)
    const color = meter && uniform(16)
    const neutral = meter && new Float32Array([1, 1, 1, 0])
    const applied = meter && new Float32Array(4)
    const taps = useBlur && uniform(13 * 16)
    const texture = (w, h, format = 'rgba16float', viewFormats = []) => device.createTexture({
      size: [w, h], format, viewFormats,
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_DST
    })
    const backgroundView = background && texture(background.width, background.height, 'rgba8unorm')
    if (backgroundView) device.queue.copyExternalImageToTexture({ source: background },
      { texture: backgroundView }, [background.width, background.height])
    const masks = imageOnly ? [] : [0, 1].map(() => texture(width, height, historyFormat).createView())
    const programs = await Promise.all(jobs)
    const probe = programs[probeIndex]
    const [ingest, refine, finish, reduce, across, down, fineReduce, lowReduce, quiet] = programs.slice(compositor)
    const smoothing = masks.map(prior => resources(refine, { buffer: input.buffer },
      { buffer: model.output.buffer }, prior, { buffer: history }))
    const error = await device.popErrorScope()
    if (error) throw error
    check()

    let source, camera, reduced, temp, fields, intermediate, ingestGroup, reduceGroups, acrossGroups, downGroups, finishGroups, vertical
    let saved, savedViews, lastTimestamp
    let sigma, index = 0, last = -Infinity, reducer = null
    function resize(w, h, bypass) {
      // A live change in blur strength can resize the background grid.
      // Keep the camera texture, model and mask history in that case.
      if (!source || source.width !== w || source.height !== h) {
        source?.destroy()
        source = undefined
        canvas.width = w
        canvas.height = h
        last = -Infinity
        // A direct color pass can run the entire call without a full-size
        // intermediate. Allocate one on the first frame that needs it.
        if (bypass) return
        source = texture(w, h, 'rgba8unorm', useBlur ? ['rgba8unorm-srgb'] : [])
      }
      camera = source.createView()
      if (probe) sampleGroup = resources(probe, camera, sampler)
      if (imageOnly) {
        const entries = [{ binding: 0, resource: camera }]
        if (noise) entries.push({ binding: 1, resource: sampler })
        if (color) entries.push({ binding: 2, resource: { buffer: color } })
        const layout = finish.getBindGroupLayout(0)
        if (temporal) {
          saved?.forEach(t => t.destroy())
          saved = [texture(w, h, 'rgba8unorm'), texture(w, h, 'rgba8unorm')]
          savedViews = saved.map(t => t.createView())
          finishGroups = savedViews.map((_, i) => device.createBindGroup({
            layout, entries: [...entries, { binding: 3, resource: savedViews[1 - i] }]
          }))
        } else finishGroups = [device.createBindGroup({ layout, entries })]
        return
      }
      ingestGroup = resources(ingest, camera, sampler, { buffer: input.buffer })
      if (useBlur) {
        const scale = reducer === fineReduce ? 2 : 4
        const sw = Math.max(2, Math.round(w / scale)), sh = Math.max(2, Math.round(h / scale))
        vertical = reducer === reduce ? down : quiet
        if (reduced?.[0].width !== sw || reduced[0].height !== sh || !!reduced[1] !== (vertical === quiet)) {
          reduced?.forEach(t => t.destroy())
          temp?.destroy()
          reduced = [texture(sw, sh)]
          if (vertical === quiet) reduced.push(texture(sw, sh))
          temp = texture(sw, sh)
          fields = reduced.map(texture => texture.createView())
          intermediate = temp.createView()
          acrossGroups = masks.map((mask, i) => resources(across, fields[i] || fields[0], sampler, { buffer: taps }, mask))
          downGroups = masks.map((mask, i) => resources(vertical, intermediate, sampler, { buffer: taps }, mask,
            ...(vertical === quiet ? [fields[1 - i], { buffer: history }] : [])))
        }
        sigma = undefined
        // The sRGB view decodes the four samples before interpolation.
        // Inference and the sharp foreground still see the original bytes.
        const view = reducer === reduce ? camera : source.createView({ format: 'rgba8unorm-srgb' })
        reduceGroups = masks.map(mask => resources(reducer, view, sampler, mask))
      }
      finishGroups = masks.map((mask, i) => {
        const scene = fields?.[i] || fields?.[0] || backgroundView?.createView()
        return resources(finish, camera, sampler, mask, ...(scene ? [scene] : []),
          ...(adjustMotion ? [masks[1 - i], { buffer: history }] : []), ...(color ? [{ buffer: color }] : []))
      })
    }

    const cleared = view => ({ view, clearValue: [0, 0, 0, 0], loadOp: 'clear', storeOp: 'store' })
    function draw(encoder, program, group, view, save) {
      const colorAttachments = [{ view, clearValue: [0, 0, 0, 1], loadOp: 'clear', storeOp: 'store' }]
      if (save) colorAttachments.push(cleared(save))
      const pass = encoder.beginRenderPass({ colorAttachments })
      pass.setPipeline(program)
      pass.setBindGroup(0, group)
      pass.draw(3)
      pass.end()
    }

    function sampleCamera(encoder, direct) {
      draw(encoder, direct ? directMeter : probe, direct || sampleGroup, sampleView)
      encoder.copyTextureToBuffer({ texture: sample }, { buffer: readback, bytesPerRow: 256 }, [64, 36])
    }

    return {
      close,
      integer,
      get asyncLevels() { return asyncLevels },
      async sync() {
        if (gpu) await gpu.sync()
        else await device.queue.onSubmittedWorkDone()
        check()
      },
      resetHistory() { last = -Infinity },
      async render(frame, strength = 0.15, size, levels) {
        check()
        const w = frame.displayWidth ?? frame.width, h = frame.displayHeight ?? frame.height
        const changed = canvas.width !== w || canvas.height !== h
        const nextReducer = halfGrid(strength) ? fineReduce : fineBlur(strength) ? lowReduce : reduce
        // Cropped, rotated, scaled or mirrored frames retain browser handling.
        const direct = convert && frame instanceof VideoFrame && !frame.rotation && !frame.flip &&
          frame.codedWidth === w && frame.codedHeight === h &&
          frame.visibleRect?.width === w && frame.visibleRect.height === h
        const now = performance.now()
        const measure = levels && asyncLevels && !reading && meter.due(now)
        const meterDirect = measure && direct && directColor && directMeter && w % 128 === 0 && h % 72 === 0
        const fused = direct && directColor && (!measure || meterDirect)
        const reconfigure = changed || nextReducer !== reducer || (!fused && !source)
        const validate = reconfigure || (meterDirect && !checkedMeter) || (direct && (fused ? !checkedColor : !checkedImport))
        if (validate) device.pushErrorScope('validation')
        let imported, sampleDirect
        if (direct) {
          try {
            const video = device.importExternalTexture({ source: frame })
            if (meterDirect) sampleDirect = resources(directMeter, video)
            imported = fused ? resources(directColor, video, { buffer: color }) : resources(convert, video)
          } catch {
            sampleDirect = undefined
            convert = undefined
          }
        }
        if (reconfigure || (!source && !imported)) {
          reducer = nextReducer
          resize(w, h, fused && imported)
        }
        const recent = now > last && now - last < 125
        if (history) {
          // WebGPU buffers start zeroed. Both weights usually stay unchanged
          // until a resize or a gap in capture.
          const blend = recent ? Math.fround(.58) : 0
          const valid = recent && !reconfigure ? 1 : 0
          if (weightsApplied[0] !== blend || weightsApplied[1] !== valid) {
            weightsApplied[0] = blend
            weightsApplied[1] = valid
            device.queue.writeBuffer(history, 0, weightsApplied)
          }
        }
        if (color) {
          const value = levels ?? neutral
          if (applied[0] !== value[0] || applied[1] !== value[1] || applied[2] !== value[2] || applied[3] !== value[3]) {
            device.queue.writeBuffer(color, 0, value)
            applied.set(value)
          }
        }
        last = now
        if (useBlur) {
          const next = blurRadius(w, h, strength)
          if (next !== sigma) device.queue.writeBuffer(taps, 0, reducer === fineReduce ? fineGaussian(next) : gaussian(next))
          sigma = next
        }
        if (!imported) {
          device.queue.copyExternalImageToTexture({ source: frame }, { texture: source }, [w, h])
        }
        if (imageOnly) {
          const encoder = device.createCommandEncoder()
          const target = display.getCurrentTexture().createView()
          if (imported && fused) draw(encoder, directColor, imported, target)
          else {
            if (imported) draw(encoder, convert, imported, camera)
            if (temporal) {
              const stamp = frame.timestamp
              const jump = Number.isFinite(stamp) && Number.isFinite(lastTimestamp) &&
                (stamp < lastTimestamp || stamp - lastTimestamp >= 125000)
              // Fresh GPU textures start at zero. Explicitly invalidate
              // the prior sample after a pause or a capture clock reset.
              if (!changed && (!recent || jump)) {
                encoder.beginRenderPass({ colorAttachments: [cleared(savedViews[1 - index])] }).end()
              }
              lastTimestamp = stamp
              draw(encoder, finish, finishGroups[index], target, savedViews[index])
            } else draw(encoder, finish, finishGroups[0], target)
          }
          if (measure) sampleCamera(encoder, sampleDirect)
          device.queue.submit([encoder.finish()])
        } else gpu.batch(() => {
          if (imported) draw(gpu.batchEncoder(), convert, imported, camera)
          const pass = gpu.computePass()
          pass.setPipeline(ingest)
          pass.setBindGroup(0, ingestGroup)
          pass.dispatchWorkgroups(Math.ceil(width / 8), Math.ceil(height / 8))
          model.run()
          const encoder = gpu.batchEncoder()
          draw(encoder, refine, smoothing[1 - index], masks[index])
          if (useBlur) {
            const field = fields[index] || fields[0]
            draw(encoder, reducer, reduceGroups[index], field)
            draw(encoder, across, acrossGroups[index], intermediate)
            draw(encoder, vertical, downGroups[index], field)
          }
          draw(encoder, finish, finishGroups[index], gpu.getCurrentDisplayTexture().createView())
          if (measure) sampleCamera(encoder)
        })
        index = 1 - index
        if (measure) {
          reading = true
          readback.mapAsync(GPUMapMode.READ).then(() => {
            if (!closed) meter.accept(new Uint8Array(readback.getMappedRange()))
          }).catch(() => { asyncLevels = false }).finally(() => {
            if (!closed) readback.unmap()
            reading = false
          })
        }
        // Capture before yielding so the browser cannot expire the current
        // presentation texture while we wait for first-use validation.
        const output = canvas.transferToImageBitmap()
        if (validate) {
          try {
            const error = await device.popErrorScope()
            if (error && imported) {
              output.close()
              if (sampleDirect) directMeter = undefined
              else if (fused) directColor = undefined
              else convert = undefined
              last = -Infinity
              // Revalidate the entire frame with the original upload path.
              reducer = null
              return this.render(frame, strength, size, levels)
            }
            if (error) throw error
            if (sampleDirect) {
              checkedMeter = true
              // The first protected frame can arrive as an ImageBitmap.
              // Release its full-size texture after the direct probe passes.
              source?.destroy()
              source = camera = sampleGroup = finishGroups = undefined
            }
            if (imported && fused) checkedColor = true
            else if (imported) checkedImport = true
            check()
          } catch (error) {
            output.close()
            throw error
          }
        }
        return output
      }
    }
  } catch (error) {
    // If synchronous setup failed partway through, also consume outstanding
    // compiler rejections before retrying with a fresh floating-point graph.
    void Promise.allSettled(jobs)
    close()
    throw error
  }
}
