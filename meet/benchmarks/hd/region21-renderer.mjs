// Lab-only rewrites of the tagged renderer. Keep all production imports intact.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

export const root = fileURLToPath(new URL('../../', import.meta.url))
export const commit = 'b671fbf8d15fb011d8e19e71c3b28ec542d59d89'
export const chunk = 'vendor/background-effects/longpipe/chunk-KQYMSN5C.js'
const cache = new Map()
export function source(name) {
  if (!cache.has(name)) cache.set(name, execFileSync('git', ['show', commit + ':meet/' + name], {
    cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024, windowsHide: true
  }))
  return cache.get(name)
}

export function change(code, needle, replacement) {
  assert.equal(code.split(needle).length, 2, 'Expected one instance of ' + needle)
  return code.replace(needle, () => replacement)
}

export function plan(method, base) {
  assert.ok([1024,1280].includes(base))
  const slim = base === 1024 ? 768 : 896
  const medium = base === 1024 ? 896 : 1024
  const width = {
    base, overlay: base, tile: base, full: base, panTile: base,
    focus: base, pad: base, pan: base, fullDual: base, cross: base,
    shared: base, sharedPan: base, sharedFull: base, sharedCross: base, sharedWide: base, wideTile: base,
    sharedEase: base, sharedPanEase: base, sharedSimple: base, sharedGentle: base, sharedPanGentle: base,
    crop: slim, wide: medium, warp: slim, context: medium, smooth: slim, smoothWide: medium,
    uniform: slim, reduced: slim, balanced: medium
  }[method]
  assert.ok(width)
  const smooth = method === 'smooth' || method === 'smoothWide'
  const warped = method === 'warp' || method === 'context' || smooth
  const cropped = method === 'crop' || method === 'wide'
  const alternate = { focus: slim, pad: medium, pan: medium, fullDual: medium, cross: medium,
    shared: slim, sharedPan: medium, sharedFull: medium, sharedCross: medium, sharedWide: base-128,
    sharedEase: slim, sharedPanEase: medium, sharedSimple: slim,
    sharedGentle: slim, sharedPanGentle: medium }[method]
  const broad = method === 'sharedWide' || method === 'wideTile'
  const pan = method === 'pan' || method === 'panTile' || method.startsWith('sharedP') ||
    method === 'sharedFull' || method === 'sharedCross'
  return { method, width, height: base === 1024 ? 640 : 768, base, warped, smooth, cropped, alternate, pan, broad,
    guarded: !['base','reduced','balanced'].includes(method), scale: width / base }
}

// Preserve the full encoder for the tile variant. Dispatch less work in four
// decoder stages only. Each child depends on one adjacent pixel plus a 2x
// bilinear interpolation halo. Leave more than two parent pixels at each step.
function dispatch(files, pan) {
  let integer = files.get('longpipe-integer.js')
  const edit = (a,b) => { integer = change(integer, a, b) }
  edit('pass.dispatchWorkgroups(x, y, z)', "pass.dispatchWorkgroups(typeof x === 'function' ? x() : x, y, z)")
  edit('    @compute @workgroup_size(8,8)\n    fn main(@builtin(global_invocation_id) id:vec3u) {\n      if (id.x >= ${2*w}u',
    `    @group(0) @binding(4) var<uniform> region:vec4f;
    @compute @workgroup_size(8,8)
    fn main(@builtin(global_invocation_id) cell:vec3u) {
      let id = cell+vec3u(8u*u32(region.z),0u,0u);
      if (id.x >= \${2*w}u`)
  edit('[...buffers, output.buffer], Math.ceil(w / 4), Math.ceil(h / 4), groups / 4)',
    '[...buffers, output.buffer, gpu.region21.buffer], () => w / 4 - 2 * gpu.region21.skip, Math.ceil(h / 4), groups / 4)')
  edit('    var<workgroup> feature:array<u32,2592>;', `    @group(0) @binding(4) var<uniform> region:vec4f;
    var<workgroup> feature:array<u32,2592>;`)
  edit('fn main(@builtin(global_invocation_id) id:vec3u,@builtin(local_invocation_id) local:vec3u) {\n      for(var i=local.y*16u+local.x;i<2592u;',
    `fn main(@builtin(global_invocation_id) cell:vec3u,@builtin(local_invocation_id) local:vec3u) {
      let id = cell+vec3u(24u*u32(region.z),0u,0u);
      for(var i=local.y*16u+local.x;i<2592u;`)
  edit('[x.buffer, upload(gpu, packed), upload(gpu, params), output.buffer], Math.ceil(w / 16), Math.ceil(h / 16))',
    '[x.buffer, upload(gpu, packed), upload(gpu, params), output.buffer, gpu.region21.buffer], () => w / 16 - 3 * gpu.region21.skip, Math.ceil(h / 16))')
  if (pan) {
    // The wider pan envelope keeps the entire eighth-scale map.
    integer = change(integer, '8u*u32(region.z)', '0u*u32(region.z)')
    integer = change(integer, 'w / 4 - 2 * gpu.region21.skip', 'w / 4')
    integer = change(integer, '24u*u32(region.z)', '8u*u32(region.z)')
    integer = change(integer, 'w / 16 - 3 * gpu.region21.skip', 'w / 16 - gpu.region21.skip')
  }
  files.set('longpipe-integer.js', integer)
  let xl = files.get('longpipe-xl.js')
  xl = change(xl, '    var<workgroup> tile:array<vec2h,${n}>;', `    @group(0) @binding(5) var<uniform> region:vec4f;
    var<workgroup> tile:array<vec2h,\${n}>;`)
  xl = change(xl, 'let anchor = team.xy*vec2u(${dx}u,${dy}u);',
    'let anchor = team.xy*vec2u(${dx}u,${dy}u)+vec2u(${intermediate ? 56 : 128}u*u32(region.z),0u);')
  xl = change(xl, 'gpu.upload(bias).buffer, output.buffer],\n    Math.ceil(w / dx), Math.ceil(h / dy))',
    'gpu.upload(bias).buffer, output.buffer, gpu.region21.buffer],\n    () => w / dx - (intermediate ? 7 : 4) * gpu.region21.skip, Math.ceil(h / dy))')
  if (pan) {
    xl = change(xl, 'intermediate ? 56 : 128', 'intermediate ? 24 : 64')
    xl = change(xl, 'intermediate ? 7 : 4', 'intermediate ? 3 : 2')
  }
  files.set('longpipe-xl.js', xl)
}

// The narrower graph runs independently in the experiment. Map mask UVs
// separately from the full camera and protected background. The warp uses
// the same pixel pitch as XL in the visible 5/8 and compresses both wings.
function coordinates({ base, height, scale, warped, cropped, smooth }) {
  const s = scale.toFixed(8)
  const k = ((scale - .625) / .375).toFixed(8)
  if (smooth) {
    // A rational map has unit derivative at the join. Its analytic inverse
    // uses the same coefficient with the opposite sign. Keep mask history
    // and the camera sampling footprint in the original source coordinates.
    const slope = ((.375/(scale-.625)-1)/.1875).toFixed(8)
    const d = `abs(x21-.5)*${s}`
    const z = `max(0.,${d}-.3125)`
    return {
      image: `let d21 = abs(uv.x-.5)*${s};
      let wing21 = max(0.,d21-.3125);
      let factor21 = 1.-${slope}*wing21;
      let edge21 = min(.3125,d21)+wing21/factor21;
      let image21 = vec2f(.5+sign(uv.x-.5)*edge21,uv.y);
      let footprint21 = vec2f(${base}.*factor21*factor21,${height}.);`,
      toMask: `fn maskUV(uv:vec2f) -> vec2f {
      let d21 = abs(uv.x-.5);
      let wing21 = max(0.,d21-.3125);
      let edge21 = min(.3125,d21)+wing21/(1.+${slope}*wing21);
      return vec2f(.5+sign(uv.x-.5)*edge21/${s},uv.y);
    }`,
      sourceX: `.5+sign(x21-.5)*(min(.3125,${d})+${z}/(1.-${slope}*${z}))`
    }
  }
  if (warped) return {
    image: `let d21 = abs(uv.x-.5)*${s};
      let edge21 = min(.3125,d21)+max(0.,d21-.3125)/${k};
      let image21 = vec2f(.5+sign(uv.x-.5)*edge21,uv.y);
      let footprint21 = vec2f(${base}. * select(1.,${k},d21>.3125),${height}.);`,
    toMask: `fn maskUV(uv:vec2f) -> vec2f {
      let d21 = abs(uv.x-.5);
      let edge21 = min(.3125,d21)+max(0.,d21-.3125)*${k};
      return vec2f(.5+sign(uv.x-.5)*edge21/${s},uv.y);
    }`,
    sourceX: `.5+sign(x21-.5)*(min(.3125,abs(x21-.5)*${s})+max(0.,abs(x21-.5)*${s}-.3125)/${k})`
  }
  if (cropped) return {
    image: `let image21 = vec2f(.5+(uv.x-.5)*${s},uv.y);
      let footprint21 = vec2f(${base}.,${height}.);`,
    toMask: `fn maskUV(uv:vec2f) -> vec2f {return vec2f(.5+(uv.x-.5)/${s},uv.y);}`,
    sourceX: `.5+(x21-.5)*${s}`
  }
  return { sourceX: 'x21' }
}



// The packed graph is sequential. The second graph can reuse every temporary
// of the first, except the final opacity which must survive the transition.
// Verify topology and every byte of both sets of weights before sharing.
function graphStorage(gpu,backend) {
  const slots = backend.shared21.slots ??= []
  const replay = !!backend.fullPitch21
  let index = 0
  function resource(kind,bytes,data,make) {
    if (!replay) {
      const value = make()
      slots.push({ kind,bytes,data,value })
      return value
    }
    const original = slots[index++]
    if (!original || original.kind !== kind || bytes > original.bytes || !bytes) throw Error('XL workspace mismatch')
    if (data) {
      if (original.bytes !== bytes || data.constructor !== original.data.constructor) throw Error('XL weight type changed')
      const a = new Uint8Array(data.buffer,data.byteOffset,data.byteLength)
      const b = new Uint8Array(original.data.buffer,original.data.byteOffset,original.data.byteLength)
      for (let i = 0; i < bytes; i++) if (a[i] !== b[i]) throw Error('XL weights changed')
    }
    backend.shared21.checked = index
    return original.value
  }
  const raw = {device:gpu.device}
  gpu.reserve21 = n => resource('scratch',4*n,null,()=>storage(raw,n))
  gpu.pack21 = data => resource('packed',data.byteLength,data,()=>upload(raw,data))
  gpu.upload = data => resource('weight',data.byteLength,data,()=>backend.upload(data))
  gpu.tensor = (h,w,c) => {
    if (c === 1) return backend.tensor(h,w,c)
    const {buffer} = resource('tensor'+c,2*h*w*c,null,()=>backend.tensor(h,w,c))
    return {h,w,c,buffer}
  }
}

// Compile both shapes on the same device. Ingest the camera once at the
// normal pitch. The smaller graph reads its central rectangle on the first
// and last RGB convolution. The graphs take turns on the same four temporary
// buffers. During a six-frame transition both evaluate the same live input.
// Blend their predictions before history and never crossfade camera pixels.
function dual(files, body, config) {
  const { width:w, alternate:n } = config
  const offset = (w - n) / 2
  let xl = files.get('longpipe-xl.js')
  const changeXL = (a,b) => { xl = change(xl,a,b) }
  changeXL('  const w = x.w / 2, h = x.h / 2',`  const w = x.w / 2, h = x.h / 2
  const pitch21 = gpu.fullPitch21 || x.w, offset21 = (pitch21 - x.w) / 2`)
  changeXL('let at = (id.y*${x.w}u + id.x)*2u;', 'let at = (id.y*${pitch21}u + id.x)*2u+${offset21}u;')
  changeXL('const index = dy * x.w + dx', 'const index = dy * pitch21 + dx')
  changeXL('  const pitch = dx + 2, n = pitch * (dy + 2)', `  const pitch = dx + 2, n = pitch * (dy + 2)
  const pitch21 = intermediate ? w : (gpu.fullPitch21 || w)
  const offset21 = (pitch21-w)/2`)
  changeXL('detail[pos.y*${w}u+pos.x]', 'detail[pos.y*${pitch21}u+pos.x+${offset21}u]')
  changeXL('const flat = long === 1280 && short === 768', `const flat = (backend.fullPitch21 || long) === 1280 && short === 768`)
  changeXL('if (!flat && !(long === 1024 && short === 640)) return false',
    `if (width !== (backend.fullPitch21 ? ${n} : ${w}) || height !== ${config.height}) return false`)
  let integer = files.get('longpipe-integer.js')
  if (config.method.startsWith('shared')) {
    changeXL('low.buffer.size === w * h', 'low.buffer.size >= w * h')
    // Permanent padded decoder borders must remain in their own shapes.
    integer = change(integer, 'buffer: upload(gpu, new Uint32Array(plane * out)',
      'buffer: upload({device:gpu.device}, new Uint32Array(plane * out)')
    integer = change(integer, 'const storage = (gpu, words) => gpu.device.createBuffer',
      'const storage = (gpu, words) => gpu.reserve21 ? gpu.reserve21(words) : gpu.device.createBuffer')
    integer = change(integer, 'function upload(gpu, data) {',
      'function upload(gpu, data) {\n  if (gpu.pack21) return gpu.pack21(data)')
    integer = graphStorage.toString() + '\n' + change(integer, 'gpu.scratch = {}',
      'gpu.scratch = {}\n  graphStorage(gpu, backend)')
  } else integer = change(integer, 'gpu.scratch = {}', 'gpu.scratch = gpu.shared21')
  files.set('longpipe-xl.js', xl)
  files.set('longpipe-integer.js', integer)
  let hist = files.get('longpipe-history-wg.js')
  const mix = `  @group(0) @binding(4) var<storage,read> compact: array<f16>;
  fn sample21(p:vec2u, i:u32) -> f32 {
    if (weight.w <= 0. || p.x < ${offset}u || p.x >= ${w-offset}u) { return f32(alpha[i]); }
    let value = f32(compact[p.y*${n}u+p.x-${offset}u]);
    if (weight.z > 0.) { return value; }
    return mix(f32(alpha[i]), value, weight.w);
  }`
  hist = change(hist, '  struct Vertex {', mix + '\n  struct Vertex {')
  hist = change(hist, 'f32(alpha[index]${channel})', 'sample21(q, index)')
  hist = change(hist, 'f32(alpha[i]${channel})', 'sample21(p, i)')
  if (/Ease$|Simple$|Gentle$/.test(config.method)) {
    hist = change(hist, 'let tau = min(a, 1. - a);',
      'if (weight.w > 0. && weight.w < 1.) { return vec4f(a * visibility, color); }\n    let tau = min(a, 1. - a);')
  }
  files.set('longpipe-history-wg.js', hist)
  const swap = (a,b) => { body=change(body,a,b) }
  swap('    const integer = !!optimized', `    gpu.shared21 = {}
    const smaller = Object.assign(Object.create(gpu), {
      canvas: { width: ${n}, height }, ops: {...gpu.ops}, fullPitch21: width
    })
    const integer = !!optimized`)
  swap('    const shaders = inferenceShaders(width, height, dtype)', `    if (!optimized.installIntegerKernels(smaller, jobs)) throw Error('Unexpected secondary grid')
    const central = { buffer: input.buffer, w: ${n}, h: height, c: 4 }
    const secondary = new lib.TierModel(smaller, central, weights.base, weights.wrapper, config.wrapper, config.base)
    if (gpu.shared21.slots) {
      if (gpu.shared21.checked !== gpu.shared21.slots.length) throw Error('Incomplete XL workspace')
      gpu.shared21.slots.length = 0
    }
    const shaders = inferenceShaders(width, height, dtype)`)
  swap('{ buffer: model.output.buffer }, prior, { buffer: history }))',
    '{ buffer: model.output.buffer }, prior, { buffer: history }, { buffer: secondary.output.buffer }))')
  swap('          model.run()', `          if (!skip21) model.run()
          if (blend21 > 0) secondary.run()`)
  return body
}

export function modules(config, { trace = false, alpha = false, opaque = false } = {}) {
  const files = new Map()
  for (const name of ['webgpu','xl','integer','history-wg','packed','detail','kernel']) {
    const file = 'longpipe-' + name + '.js'
    files.set(file, source(file))
  }
  const { method, base, width, height, guarded, cropped, scale } = config
  const { image, toMask, sourceX } = coordinates(config)
  const tile = method === 'tile' || method === 'full' || method === 'panTile' || method === 'wideTile'
  const dynamic = tile || !!config.alternate
  if (tile) dispatch(files, config.pan || config.broad)
  if (width !== base) {
    files.set('longpipe-xl.js', change(files.get('longpipe-xl.js'),
      'const flat = long === 1280 && short === 768\n  if (!flat && !(long === 1024 && short === 640)) return false',
      `const flat = ${base === 1280}
  if (long !== ${width} || short !== ${height}) return false`))
  }
  let body = files.get('longpipe-webgpu.js')
  const swap = (a,b) => { body = change(body, a, b) }
  swap('async render(frame, strength = 0.15)', 'async render(frame, strength = 0.15, region21, time21)')
  swap('const now = performance.now()', 'const now = time21 ?? performance.now()')
  if (guarded) {
    if (tile) {
      swap('    const history = uniform(16)\n', '')
      swap('    const integer = !!optimized', `    const history = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST })
    gpu.region21 = { buffer: history, skip: 0 }
    const integer = !!optimized`)
    }
    swap('        device.queue.writeBuffer(history, 0, new Float32Array([recent ? 0.58 : 0, recent && !reconfigure ? 1 : 0]))',
      `        const blend21 = ${dynamic ? 'Number.isFinite(region21?.blend) ? Math.max(0, Math.min(1, region21.blend)) : 0' : '1'}
        const skip21 = ${dynamic ? (tile ? 'gpu.region21.skip = ' : '') + 'Number(blend21 === 1)' : '0'}
        device.queue.writeBuffer(history, 0, new Float32Array([recent ? 0.58 : 0, recent && !reconfigure ? 1 : 0, skip21, blend21]))`)
    const ratio = config.alternate ? config.alternate/base : cropped ? scale : 1
    const start = config.broad ? .069 : Math.max(config.pan ? .08 : .134, (1 - ratio) / 2 + .006)
    const stop = config.broad ? .071 : config.pan ? .119 : start + .02225
    let hist = files.get('longpipe-history-wg.js')
    hist = change(hist, 'weight: f32;', 'weight: vec4f;')
    hist = change(hist, 'weight > 0.', 'weight.x > 0.')
    hist = change(hist, '    let a = f32(alpha[i]${channel});', `    let x21 = (f32(p.x)+.5)/f32(textureDimensions(prior).x);
    let sourceX = ${sourceX};
    let visibility = 1.-weight.w*(1.-smoothstep(${start.toFixed(8)},${stop.toFixed(8)},min(sourceX,1.-sourceX)));
    if (visibility <= 0.) { return vec4f(0., color); }
    let a = f32(alpha[i]\${channel});`)
    hist = change(hist, 'return vec4f(a, color);', 'return vec4f(a * visibility, color);')
    hist = change(hist, 'return vec4f(result, color);', 'return vec4f(result * visibility, color);')
    if (opaque) hist = change(hist, 'let a = f32(alpha[i]${channel});', 'let a = max(1., f32(alpha[i]${channel}));')
    files.set('longpipe-history-wg.js', hist)
  }
  if (config.alternate) body = dual(files, body, config)
  if (method.endsWith('Ease') || method.endsWith('Gentle')) {
    swap('var<uniform> recent: f32;', 'var<uniform> recent: vec4f;')
    swap('if (recent <= 0. ||', 'if (recent.x <= 0. ||')
    swap('let refined = refineDetail(uv, color, guided(uv, color));',
      'let inner21 = guided(uv, color);\n      let refined = refineDetail(uv, color, inner21);')
    swap("'movingEdge(uv, refined)'", method.endsWith('Ease')
      ? "'select(movingEdge(uv, refined),inner21,recent.w>0. && recent.w<1.)'"
      : "'mix(movingEdge(uv, refined),inner21,2.4*recent.w*(1.-recent.w))'")
  }
  if (image) {
    swap('      rgb[id.y * ${width}u + id.x] = T(vec4f(box(uv, size), 1.));',
      `      ${image}
      rgb[id.y * \${width}u + id.x] = T(vec4f(box(image21, footprint21), 1.));`)
    swap('  fn sampleAt(uv: vec2f)', '  ' + toMask + '\n  fn sampleAt(uv: vec2f)')
    swap('1. - textureSampleLevel(mask, linear, uv, 0.).r;', '1. - textureSampleLevel(mask, linear, maskUV(uv), 0.).r;')

    swap('smoothstep(.02, .92, textureSampleLevel(mask, linear, uv, 0.).r);',
      'smoothstep(.02, .92, textureSampleLevel(mask, linear, maskUV(uv), 0.).r);')
    swap('  @group(0) @binding(3) var mask: texture_2d<f32>;', '  @group(0) @binding(3) var mask: texture_2d<f32>;\n  ' + toMask)
    swap('    fn guided(uv: vec2f, rgb: vec3f)', '    ' + toMask + '\n    fn guided(uv: vec2f, rgb: vec3f)')
    swap('      let uv = p.xy / size;${endpoints}', '      let imageUV = p.xy / size;\n      let uv = maskUV(imageUV);${endpoints}')
    body = body.replaceAll('textureSampleLevel(back, linear, uv, 0.)', 'textureSampleLevel(back, linear, imageUV, 0.)')
    swap('let covered = (uv - .5)', 'let covered = (imageUV - .5)')
  }
  if (alpha) swap('      ${background}', '      return vec4f(a, textureSampleLevel(back, linear, uv, 0.).a, 0., 1.);')
  if (trace) {
    body = "import { timestamp18 } from './profile18.js'\n" + body
    swap("requiredFeatures: half ? ['shader-f16'] : []", "requiredFeatures: ['timestamp-query', 'shader-f16']")
    swap('const integer = !!optimized', 'const trace = gpu.regionTrace = timestamp18(device)\n    const integer = !!optimized')
    swap('const pass = encoder.beginRenderPass({', `const stage = program === refine ? 'history' : program === finish ? 'composite' :
        program === across ? 'horizontal' : program === vertical ? 'vertical' : 'isolate'
      const pass = encoder.beginRenderPass({
        timestampWrites: trace.pass(stage),`)
    swap('      async sync() {', '      collect: () => trace.collect(),\n      async sync() {')
    files.set('profile18.js', source('benchmarks/hd/profile18.js'))
    files.set(chunk, change(source(chunk), 'this.batchEncoder().beginComputePass()',
      "this.batchEncoder().beginComputePass({timestampWrites:this.regionTrace.pass('inference')})"))
  }
  files.set('longpipe-webgpu.js', body)
  return files
}
