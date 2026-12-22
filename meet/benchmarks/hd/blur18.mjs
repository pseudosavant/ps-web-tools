// Temporary renderer transforms for matched trials in the private benchmark
// server. Apply once, after the beta 17 correction and model transforms.
import assert from 'node:assert/strict'

function swap(source, before, after) {
  assert.equal(source.split(before).length, 2, 'Missing unique blur site ' + before)
  return source.replace(before, () => after)
}

// Use a rational approximation for each nonlinear branch. Preserve the
// linear branch, the knee and white. Keep coefficients in host-side arrays
// so tests can evaluate the curve independently of either shader compiler.
export const transfer18 = {
  decode:[.000915277867, .03359355125, .5367157013, 1.112611381, .7541415888, -.07030567783],
  encode:[-.047165444, 1.344860996, 10.5937175, 4.354212287, 9.188676317, 6.056949026]
}

function color(source, gpu) {
  const vec = gpu ? 'vec3f' : 'vec3'
  function fit(name, v) {
    const [a,b,c,d,e,f] = transfer18[name].map(n => vec + '(' + n + ')')
    return '(((' + d + '*' + v + ' + ' + c + ')*' + v + ' + ' + b + ')*' + v + ' + ' + a +
      ') / ((' + f + '*' + v + ' + ' + e + ')*' + v + ' + ' + vec + '(1.))'
  }
  const original = gpu ? 'select' : 'mix'
  source = swap(source, 'pow((c+.055)/1.055,' + vec + '(2.4))', fit('decode','c'))
  source = swap(source, 'return ' + original + '(1.055*pow(max(c,' + vec + '(0.)),' + vec + '(1./2.4))-.055,',
    (gpu ? 'let' : vec) + ' s = sqrt(max(c,' + vec + '(0.)));\n    return ' + original + '(' + fit('encode','s') + ',')
  return source
}

// Split the center contribution between two symmetric bilinear reads.
// With 2n reads the outer positive texel is 2n-1 instead of 2n. Refit
// the width to preserve the old second moment before radius modulation.
export function split18(sigma) {
  const taps = new Float32Array(13 * 4)
  const n = Math.min(12, Math.ceil(sigma * 1.5))
  function moment(limit, width) {
    let total = .5, sum = 0
    for (let i = 1; i <= limit; ++i) {
      const w = Math.exp(-.5 * (i / width) ** 2)
      total += w
      sum += i * i * w
    }
    return sum / total
  }
  const target = moment(n * 2, sigma)
  let lo = sigma, hi = sigma * 4
  for (let i = 0; i < 20; ++i) {
    const mid = (lo + hi) * .5
    if (moment(n * 2 - 1, mid) < target) lo = mid
    else hi = mid
  }
  const weight = i => i === 0 ? .5 : Math.exp(-.5 * (i / hi) ** 2)
  let total = 0
  taps[1] = n
  for (let i = 1; i <= n; ++i) {
    const x = 2 * i - 2
    const a = weight(x), b = weight(x + 1)
    taps[i * 4] = a + b
    taps[i * 4 + 1] = x + b / (a + b)
    total += 2 * (a + b)
  }
  for (let i = 1; i <= n; ++i) taps[i * 4] /= total
  return taps
}

function pair(source, gpu) {
  const old = gpu ? 'gaussian(next)' : 'gaussian(radius)'
  source = swap(source, old, old.replace('gaussian','split18'))
  source = gpu ?
    swap(source, 'var sum = taps[0].x * textureSampleLevel(src, linear, uv, 0.);', 'var sum = vec4f(0.);') :
    swap(source, 'vec4 color = texture(source, uv) * kernel[0].x;', 'vec4 color = vec4(0.);')
  return split18.toString().replace('export function', 'function') + '\n' + source
}

// GLSL ES 3.00 has no textureGather. Retain the exact beta 17 saturation
// test but load the camera and backdrop only when needed. Early exits use
// explicit LOD because derivatives are undefined in nonuniform branches.
function edgeGL(source) {
  const background = 'vec4 bg = textureLod(backdrop, (p - .5) * crop + .5, 0.);'
  const old = 'vec4 bg = texture(backdrop, (p - .5) * crop + .5);'
  const start = 'if (a >= 1.) { result = vec4(rgb, 1.); return; }'
  source = swap(source, old, "${blur ? '' : '" + old + "'}")
  source = swap(source, start, start + '\n          ' + background)
  // A per-pixel learned fit can change a saturated input. Never move the
  // background return ahead of that fit. Staged fits already updated matte.
  if (!source.includes('a=local17(p,rgb,a,')) {
    source = swap(source, 'vec3 rgb = texture(source, p).rgb;\n        // A saturated mask', '// A saturated mask')
    const sample = 'float a = textureLod(matte, p, 0.).r;'
    const skip = 'if (a <= 0.) { ' + background +
      ' result = vec4(encodeSRGB(bg.rgb / max(bg.a, .0001)), 1.); return; }'
    source = swap(source, sample, sample + '\n        ${blur ? ' + JSON.stringify(skip) +
      ' : ""}\n        vec3 rgb = textureLod(source, p, 0.).rgb;')
  }
  return source
}

// Hardware sRGB on the final view only. Keep the model, exclusion samples,
// color-guided reconstruction, and all FP16 convolution targets unchanged.
function display(source) {
  const anchor = "    const useBlur = mode === 'blur'"
  source = swap(source, anchor, anchor + `
    const display18 = useBlur ? gpu.canvasFormat + '-srgb' : gpu.canvasFormat
    if (useBlur) canvas.getContext('webgpu').configure({
      device, format: gpu.canvasFormat, alphaMode: 'premultiplied', viewFormats: [display18]
    })`)
  source = swap(source, 'pipeline(composite(useBlur), gpu.canvasFormat)', 'pipeline(composite(useBlur), display18)')
  source = swap(source, 'gpu.getCurrentDisplayTexture().createView()', 'gpu.getCurrentDisplayTexture().createView({ format: display18 })')
  return swap(source, 'return vec4f(encodeSRGB(mix(bg, decodeSRGB(color), a)), 1.);',
    'return vec4f(mix(bg, decodeSRGB(color), a), 1.);')
}

// Test all four alpha neighbors together. Their min and max bound every
// positive weighted average in guided(). No new opacity rule is needed
// inside the detail model because it returns early outside [.02,.98].
function edgeGPU(source, near, srgb, dual, sample) {
  const camera = 'textureLoad(camera, vec2u(p.xy), 0).rgb'
  const foreground = dual ? 'textureLoad(light, vec2u(p.xy), 0).rgb' : srgb ? 'decodeSRGB(' + camera + ')' : camera
  const skip = `
      let corners = ${sample ? 'vec4f(textureSampleLevel(mask, linear, uv, 0.).r)' : 'textureGather(0, mask, linear, uv)'};
      if (all(corners <= vec4f(${near ? '0.0001220703125' : '0.'}))) {
        let field = textureSampleLevel(back, linear, uv, 0.);
        let bg = field.rgb / max(field.a, 0.0001);
        return vec4f(${srgb ? 'bg' : 'encodeSRGB(bg)'}, 1.);
      }
      if (all(corners >= vec4f(${near ? '0.9998779296875' : '1.'}))) {
        return vec4f(${foreground}, 1.);
      }`
  const site = 'let color = ' + camera + ';'
  return swap(source, site, '${useBlur ? ' + JSON.stringify(skip) + ' : ""}\n      ' + site)
}

// Pairing the center changes where the sampler crosses texel boundaries
// at fractional radii. Keep the original taps in .zw for every such pixel.
// The actual footprint can cross into an edge even if the center is clear,
// so ordinary full-radius output still needs a color comparison.
function guarded(source, gpu) {
  const old = gpu ? 'gaussian(next)' : 'gaussian(radius)'
  source = swap(source, old, old.replace('gaussian','guard18'))
  if (gpu) {
    source = swap(source, 'var sum = taps[0].x * textureSampleLevel(src, linear, uv, 0.);',
      `let narrow = radius < 1.;
    var sum = vec4f(0.);
    if (narrow) { sum = taps[0].z * textureSampleLevel(src, linear, uv, 0.); }`)
    source = swap(source, 'let delta = radius * taps[i].y * dir;', `let tap = select(taps[i].xy, taps[i].zw, narrow);
      let delta = radius * tap.y * dir;`)
    source = swap(source, 'sum += taps[i].x *', 'sum += tap.x *')
  } else {
    source = swap(source, 'vec4 color = texture(source, uv) * kernel[0].x;', 'vec4 color = vec4(0.);')
    const loop = 'for (int i = 1; i <= int(kernel[0].y); i++) {'
    source = swap(source, loop, `bool narrow = radius < 1.;
      if (narrow) color = textureLod(source, uv, 0.) * kernel[0].z;
      ${loop}
        vec2 tap = narrow ? kernel[i].zw : kernel[i].xy;`)
    source = swap(source, 'vec2 delta = radius * kernel[i].y * direction;', 'vec2 delta = radius * tap.y * direction;')
    source = swap(source, ' * kernel[i].x;', ' * tap.x;')
  }
  function guard18(sigma) {
    const split = split18(sigma)
    const stock = gaussian(sigma)
    for (let i = 0; i < split.length; i += 4) {
      split[i+2] = stock[i]
      split[i+3] = stock[i+1]
    }
    return split
  }
  return split18.toString() + '\n' + guard18.toString() + '\n' + source
}

// In a fully excluded area the whole contribution is zero. Branch per
// sample so even a single non-opaque neighbor still supplies linear light.
function cover(source, gpu) {
  if (gpu) {
    const sample = 'let color = decodeSRGB(textureSampleLevel(camera, linear, uv, 0.).rgb);'
    const mask = 'let coverage = 1. - textureSampleLevel(mask, linear, uv, 0.).r;'
    return swap(source, sample + '\n    ' + mask,
      mask + '\n    if (coverage == 0.) { return vec4f(0.); }\n    ' + sample)
  }
  const color = 'vec3 color = texture(source, p).rgb;'
  const mask = "float coverage = ${exclude ? '1. - texture(matte, p).r' : '1.'};"
  const check = 'if (coverage == 0.) return vec4(0.);'
  return swap(source, color + '\n      ' + mask, mask +
    '\n      ${exclude ? ' + JSON.stringify(check) + ' : ""}\n      vec3 color = ${exclude ? "textureLod(source, p, 0.)" : "texture(source, p)"}.rgb;')
}

// For nonlinear decode write t^2.4 as t^2 times the .8 power of sqrt(t).
// The remaining power is smooth at the knee. Encoding takes a cubic in
// the fourth root of linear light. Use a separate fit for each interval.
export const cubic18 = {
  decode: [.05543475293, 1.175845617, -.3215514291, .09027105888],
  encode: [-.07096733065, .2526120752, .9558434538, -.1374881983]
}

function cubic(source, gpu) {
  const vec = gpu ? 'vec3f' : 'vec3'
  const body = gpu ? 'let' : vec
  const op = gpu ? 'select' : 'mix'
  function horner(list) {
    const [a,b,c,d] = list.map(n => vec + '(' + n + ')')
    return '((' + d + '*s + ' + c + ')*s + ' + b + ')*s + ' + a
  }
  source = swap(source, 'return ' + op + '(pow((c+.055)/1.055,' + vec + '(2.4)),',
    body + ' t = (c+.055)/1.055;\n    ' + body + ' s = sqrt(t);\n    return ' + op + '(t*t*(' + horner(cubic18.decode) + '),')
  source = swap(source, 'return ' + op + '(1.055*pow(max(c,' + vec + '(0.)),' + vec + '(1./2.4))-.055,',
    body + ' s = sqrt(sqrt(max(c,' + vec + '(0.))));\n    return ' + op + '(' + horner(cubic18.encode) + ',')
  return source
}

// Two compatible views of one upload. Raw code values are still required
// for the model and joint guidance. Read the sRGB view at the exact output
// pixel for the final linear blend only, never for the bilinear input box.
function colorView(source) {
  source = swap(source, 'size: [w, h], format,',
    "size: [w, h], format, viewFormats: useBlur && format === 'rgba8unorm' ? ['rgba8unorm-srgb'] : [],")
  const back = '@group(0) @binding(3) var back: texture_2d<f32>;'
  source = swap(source, back, back + "\n    ${useBlur ? '@group(0) @binding(4) var light: texture_2d<f32>;' : ''}")
  source = swap(source, 'return vec4f(mix(bg, decodeSRGB(color), a), 1.);',
    'return vec4f(mix(bg, textureLoad(light, vec2u(p.xy), 0).rgb, a), 1.);')
  source = swap(source, 'finishGroups = masks.map(mask => resources(finish, camera, sampler, mask, ...(scene ? [scene] : [])))',
    `const light18 = useBlur ? source.createView({ format: 'rgba8unorm-srgb' }) : null
      finishGroups = masks.map(mask => resources(finish, camera, sampler, mask, ...(scene ? [scene] : []), ...(light18 ? [light18] : [])))`)
  return source
}

// All four weights are divided by their sum. Multiplying every weight
// by the product of the four denominators cancels four reciprocals.
function cofactor(source, gpu) {
  const head = gpu ? 'fn guided(uv: vec2f, rgb: vec3f) -> f32 {' : 'float guided(vec2 p, vec3 rgb) {'
  const ret = gpu ? 'return clamp(acc.x / acc.y, 0., 1.);' : 'return acc.x / acc.y;'
  const acc = gpu ? 'var acc = vec2f(0.);' : 'vec2 acc = vec2(0.);'
  const start = source.lastIndexOf(head)
  const end = source.indexOf(ret,start)
  const marker = source.indexOf(acc,start)
  assert.ok(start >= 0 && marker > start && end > marker,'Missing color-guided interpolation')
  const close = source.indexOf('}',end)
  assert.ok(close > end)
  const old = source.slice(start,close+1)
  const v2 = gpu ? 'vec2f' : 'vec2', v4 = gpu ? 'vec4f' : 'vec4'
  const v3 = gpu ? 'let' : 'vec3', iv = gpu ? 'vec2i' : 'ivec2'
  const two = gpu ? 'let' : 'vec2', four = gpu ? 'let' : 'vec4'
  const read = gpu ? 'textureLoad(mask,' : 'texelFetch(matte,'
  const samples = Array.from({length:4},(_,i) =>
    `${four} v${i} = ${read} clamp(lo + ${iv}(${i%2}, ${i>>1}), ${iv}(0), last), 0);
        ${v3} d${i} = rgb - v${i}.gba;`).join('\n        ')
  const math = `${gpu ? 'let last = vec2i(dim) - 1;\n        ' : ''}${samples}
        ${four} den = 1. + 45. * ${v4}(dot(d0,d0),dot(d1,d1),dot(d2,d2),dot(d3,d3));
        ${two} pairs = den.xz * den.yw;
        ${two} g = 1. - f;
        ${four} space = ${v4}(g.x,f.x,g.x,f.x) * ${v4}(g.yy,f.yy);
        ${four} score = space * (den.yxwz * pairs.yyxx);
        ${two} acc = ${v2}(dot(score,${v4}(v0.r,v1.r,v2.r,v3.r)),dot(score,${v4}(1.)));
        `
  const guided = source.slice(start,marker) + math + source.slice(end,close+1)
  // WebGL stage transforms store the same function as a literal. The
  // WebGPU stage is inserted later and extracts the first guided body.
  if (!gpu && source.includes(JSON.stringify(old))) {
    source = swap(source, JSON.stringify(old), '(blur ? ' + JSON.stringify(guided) + ' : ' + JSON.stringify(old) + ')')
  }
  return swap(source, old, '${' + (gpu ? 'useBlur' : 'blur') + ' ? `' + guided + '` : ' + JSON.stringify(old) + '}')
}

// Replace two full-surface passes with one. The shared stripe contains
// 128 texels and two 24-texel halos. All 128 lanes load the stripe before
// the barrier, including on a short final group. Only the horizontal pass
// changes to manual interpolation. The vertical pass still uses a sampler.
export function stripe18(split) {
  return `
  @group(0) @binding(3) var<uniform> taps: array<vec4f, 13>;
  @group(0) @binding(4) var across18: texture_storage_2d<rgba16float, write>;
  var<workgroup> stripe: array<vec4f, 176>;

  @compute @workgroup_size(128)
  fn horizontal18(@builtin(workgroup_id) group: vec3u, @builtin(local_invocation_index) lane: u32) {
    let area = textureDimensions(across18);
    let size = vec2f(area);
    let origin = group.x * 128u;
    let halo = u32(taps[0].y) * 2u;
    let stepUV = .25 / size;
    let d = vec2f(stepUV.x, -stepUV.y);
    for (var i = lane; i < 128u + 2u * halo; i += 128u) {
      let x = clamp(i32(origin + i) - i32(halo), 0, i32(area.x) - 1);
      let pt = (vec2f(f32(x), f32(group.y)) + .5) / size;
      stripe[i] = quantizeToF16(.25 * (sampleAt(pt + stepUV) + sampleAt(pt - stepUV)
                                    + sampleAt(pt + d) + sampleAt(pt - d)));
    }
    workgroupBarrier();
    if (origin + lane >= area.x) { return; }
    let p = vec2u(origin + lane, group.y);
    let uv = (vec2f(p) + .5) * (1. / size);
    let radius = 1. - .55 * smoothstep(.02, .92, textureSampleLevel(mask, linear, uv, 0.).r);
    let center = halo + lane;
    var sum = ${split ? 'vec4f(0.)' : 'taps[0].x * stripe[center]'};
    for (var i = 1u; i <= u32(taps[0].y); i++) {
      let pos = taps[i].y * radius;
      let off = u32(pos);
      let l = center - off;
      let r = center + off;
      let f = fract(pos);
      sum += taps[i].x * (mix(stripe[r], stripe[r+1u], f) + mix(stripe[l], stripe[l-1u], f));
    }
    textureStore(across18, p, sum);
  }`
}

function fused(source, split) {
  const start = source.indexOf('  @fragment fn fs(', source.indexOf('const isolate = '))
  const end = source.indexOf('`\n\nconst blur = ', start)
  assert.ok(start > 0 && end > start && source.slice(start, end).includes('sampleAt(uv + stepUV)'))
  source = source.slice(0, start) + stripe18(split) + source.slice(end)
  source = swap(source, 'const isolate = `${plane}${transfer}', 'const isolate = `${transfer}')
  source = swap(source, "pipeline(isolate)\n      pipeline(blur, 'rgba16float', { horizontal: 1 })",
    `jobs.push(compute.call(device, {
        layout: 'auto', compute: { module: device.createShaderModule({ code: isolate }), entryPoint: 'horizontal18' }
      }))`)
  source = swap(source, 'finish, reduce, across, down]', 'finish, reduce, down]')
  source = swap(source, 'reduceGroups, acrossGroups, downGroups', 'reduceGroups, downGroups')
  source = swap(source, "const texture = (w, h, format = 'rgba16float')", "const texture = (w, h, format = 'rgba16float', extra = 0)")
  source = swap(source, 'usage: GPUTextureUsage.TEXTURE_BINDING', 'usage: extra | GPUTextureUsage.TEXTURE_BINDING')
  source = swap(source, 'const small = () => texture(Math.max(2, Math.round(w / 4)), Math.max(2, Math.round(h / 4)))',
    "const small = extra => texture(Math.max(2, Math.round(w / 4)), Math.max(2, Math.round(h / 4)), 'rgba16float', extra)")
  source = swap(source, `temp = small()
        reduceGroups = masks.map(mask => resources(reduce, camera, sampler, mask))
        acrossGroups = masks.map(mask => resources(across, reduced.createView(), sampler, { buffer: taps }, mask))`,
    `temp = small(GPUTextureUsage.STORAGE_BINDING)
        reduceGroups = masks.map(mask => resources(reduce, camera, sampler, mask, { buffer: taps }, temp.createView()))`)
  return swap(source, `draw(encoder, reduce, reduceGroups[index], reduced.createView())
            draw(encoder, across, acrossGroups[index], temp.createView())`,
    `const horizontal = encoder.beginComputePass()
            horizontal.setPipeline(reduce)
            horizontal.setBindGroup(0, reduceGroups[index])
            horizontal.dispatchWorkgroups(Math.ceil(temp.width / 128), temp.height)
            horizontal.end()`)
}

export const blurModes18 = ['tap18', 'color18', 'edge18', 'fast18', 'tile18', 'near18', 'srgb18', 'guard18', 'cover18', 'sample18', 'dual18', 'cubic18', 'cofactor18']

export function blur18(source, mode, file) {
  const name = file.split(/[\\/]/).at(-1)
  const gpu = name === 'longpipe-webgpu.js'
  if (!gpu && name !== 'longpipe-webgl.js') return source
  const options = mode.split('+').flatMap(m => m === 'fast18' ? ['tap18','edge18','color18'] : [m])
  const has = m => options.includes(m)
  for (const m of options) assert.ok(blurModes18.includes(m), 'Unknown blur variant ' + m)
  assert.equal(options.length, new Set(options).size, 'Repeated blur substitution')
  const hardware = has('srgb18') || has('dual18')
  const shortcuts = ['edge18','near18','sample18'].filter(has)
  assert.ok(gpu || !(has('tile18') || has('near18') || has('sample18') || hardware), 'WebGPU only')
  assert.ok(shortcuts.length <= 1, 'Choose a single coverage shortcut')
  assert.ok(['color18','cubic18','srgb18','dual18'].filter(has).length <= 1, 'Choose a single transfer experiment')
  assert.ok(!(has('guard18') && (has('tap18') || has('tile18'))), 'Guarded taps require the original sampler paths')
  if (has('cofactor18')) source = cofactor(source, gpu)
  if (has('guard18')) source = guarded(source, gpu)
  if (has('cover18')) source = cover(source, gpu)
  if (has('tap18')) source = pair(source, gpu)
  if (has('color18')) source = color(source, gpu)
  if (has('cubic18')) source = cubic(source, gpu)
  if (hardware) source = display(source)
  if (has('dual18')) source = colorView(source)
  if (shortcuts.length) {
    source = gpu ? edgeGPU(source, has('near18'), hardware, has('dual18'), has('sample18')) : edgeGL(source)
  }
  if (has('tile18')) source = fused(source, has('tap18'))
  return source
}
