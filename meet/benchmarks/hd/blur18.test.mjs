import assert from 'node:assert/strict'
import { beta17 } from './source18.mjs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'
import { blurStrength } from '../../background-settings.js'
import { gaussian } from '../../longpipe-kernel.js'
import { detailWGSL, detailGLSL } from '../../longpipe-detail.js'
import { blur18, blurModes18, cubic18, split18, transfer18 } from './blur18.mjs'
import { liveCorrection17 } from './trial17.mjs'
import { wgStage18 } from './wgstage18.mjs'

const gl = 'longpipe-webgl.js'
const gpu = 'longpipe-webgpu.js'
const original = beta17
const sigmas = [8,11].flatMap(k => Object.values(blurStrength).map(scale => k * scale))

function emit(source, tail, context = {}) {
  const body = source.replace(/^import .*$/mg,'').replace(/^export /mg,'')
  return runInNewContext(body + '\n' + tail, { detailWGSL, detailGLSL, gaussian, ...context })
}

function finishGL(body, blur) {
  const head = body.slice(body.indexOf('const transfer ='),body.indexOf('function downsample('))
  const tail = body.slice(body.indexOf('const finish = pass'),body.indexOf('const crop = finish.uniform'))
  return emit(head,tail + '\nfinish', { gl:{}, blur, pass:(_,shader) => shader })
}

test('blur transforms reject unknown inputs or incompatible paths', async () => {
  const source = await original(gpu)
  for (const mode of ['other','fast18+color18','color18+srgb18','srgb18+dual18','dual18+cubic18','sample18+edge18','edge18+near18','guard18+tap18','guard18+tile18']) {
    assert.throws(() => blur18(source,mode,gpu))
  }
  for (const mode of ['near18','srgb18','tile18','sample18','dual18']) assert.throws(() => blur18(source,mode,gl))
  assert.throws(() => blur18('', 'edge18',gpu))
  assert.equal(blur18('stock','edge18','longpipe-kernel.js'),'stock')
})

test('all generated WebGPU programs preserve the replacement and input shaders', async () => {
  const body = await original(gpu)
  const inspect = code => emit(code,'({isolate, blur, input:inferenceShaders(448,256,"f16"), replace:composite(false), finish:composite(true)})')
  const ref = inspect(body)
  const modes = [...blurModes18,'tile18+fast18','cofactor18+sample18+dual18','tile18+sample18+dual18','near18+dual18','near18+srgb18+tile18+tap18','guard18+cover18+edge18']
  for (const mode of modes) {
    const source = blur18(body,mode,gpu)
    const actual = inspect(source)
    assert.equal(actual.replace.trim().replace(/\s+/g,' '),ref.replace.trim().replace(/\s+/g,' '),mode)
    assert.equal(actual.input.input,ref.input.input)
    assert.equal(actual.input.matte,ref.input.matte)
    assert.ok(actual.finish.includes('refineDetail(uv, color, guided(uv, color))'))
    const hardware = mode.includes('srgb18') || mode.includes('dual18')
    assert.equal(actual.finish.includes('@binding(4) var light'),mode.includes('dual18'))
    assert.equal(actual.finish.includes('textureLoad(light,'),mode.includes('dual18'))
    const staged = wgStage18(source,{risk:'// test',lift:'// stage'})
    if (mode.includes('cofactor18')) {
      assert.ok(actual.finish.includes('den.yxwz * pairs.yyxx'))
      assert.equal(staged.split('den.yxwz * pairs.yyxx').length - 1,2)
      assert.ok(!actual.replace.includes('den.yxwz'))
    }
    assert.ok(staged.includes('let a = guided(uv, color);'))
    assert.ok(staged.includes('finishGroups = shown18.map(mask => resources('))
    assert.equal(actual.finish.includes('return vec4f(encodeSRGB(mix'),!hardware)
    assert.equal(source.includes('viewFormats: [display18]'),hardware)
    assert.equal(source.includes('createView({ format: display18 })'),hardware)
    const tiled = mode.includes('tile18')
    assert.equal(source.includes('acrossGroups'),!tiled)
    assert.equal(actual.isolate.includes('@fragment'),!tiled)
    assert.equal(actual.isolate.includes('@compute'),tiled)
    if (tiled) {
      assert.ok(actual.isolate.includes('var<workgroup> stripe: array<vec4f, 176>'))
      assert.ok(actual.isolate.indexOf('workgroupBarrier();') < actual.isolate.indexOf('if (origin + lane'))
      assert.ok(source.includes('temp = small(GPUTextureUsage.STORAGE_BINDING)'))
      assert.ok(source.includes('resources(reduce, camera, sampler, mask, { buffer: taps }, temp.createView())'))
      assert.ok(actual.isolate.includes('@binding(4) var across18: texture_storage_2d<rgba16float, write>'))
      assert.ok(source.includes('horizontal.dispatchWorkgroups(Math.ceil(temp.width / 128), temp.height)'))
      assert.ok(source.includes('finish, reduce, down]'))
    }
  }
})

test('WebGL changes keep both staged and per-pixel correction reachable', async () => {
  const base = await original(gl)
  for (const level of [null,false,true]) {
    const originalGL = level == null ? base : liveCorrection17(base, { level, local:'// fit', map:'// map' })
    for (const mode of ['tap18','color18','cubic18','cofactor18','edge18','fast18','guard18','cover18','guard18+cover18+edge18']) {
      const source = blur18(originalGL,mode,gl)
      emit(source,'void 0')
      const replace = finishGL(source,false), blur = finishGL(source,true)
      if (mode === 'cofactor18') {
        assert.ok(blur.includes('den.yxwz * pairs.yyxx'))
        assert.ok(!replace.includes('den.yxwz'))
        assert.equal(source.split('den.yxwz').length - 1,level == null ? 1 : 2)
      }
      assert.ok(replace.includes('texture(backdrop,'))
      assert.ok(!replace.includes('encodeSRGB('))
      assert.ok(blur.includes('max(bg.a, .0001)'))
      if (mode.includes('edge18') || mode === 'fast18') {
        assert.ok(blur.indexOf('if (a >= 1.)') < blur.lastIndexOf('textureLod(backdrop'))
        if (level === false) {
          assert.ok(blur.indexOf('a=local17(') > 0)
          assert.ok(blur.indexOf('a=local17(') < blur.indexOf('if (a <= 0.)'))
        } else {
          assert.ok(blur.indexOf('if (a <= 0.)') > 0)
          assert.ok(blur.indexOf('if (a <= 0.)') < blur.indexOf('vec3 rgb = textureLod(source'))
        }
      }
    }
  }
})

function kernelMoments(taps) {
  let mass = taps[0], variance = 0
  for (let i = 1; i <= taps[1]; ++i) {
    const weight = 2 * taps[i*4]
    const pos = taps[i*4+1], x = Math.floor(pos)
    variance += weight * (x*x + (pos - x)*(2*x + 1))
    mass += weight
  }
  return { mass, variance }
}

test('paired taps preserve unit mass and the full-radius second moment at 720p and 1080p', async () => {
  const guarded = blur18(await original(gpu),'guard18',gpu)
  const guard = emit(guarded,'guard18')
  for (const sigma of sigmas) {
    const reference = gaussian(sigma)
    const split = split18(sigma), both = guard(sigma)
    assert.equal(split[0],0)
    assert.equal(reference[1],split[1])
    assert.ok(Math.abs(kernelMoments(split).mass - 1) < .0000001)
    assert.ok(Math.abs(kernelMoments(split).variance - kernelMoments(reference).variance) < .0003)
    for (let i = 0; i < split.length; i += 4) {
      assert.equal(both[i],split[i])
      assert.equal(both[i+1],split[i+1])
      assert.equal(both[i+2],reference[i])
      assert.equal(both[i+3],reference[i+1])
    }
  }
})

test('the shared stripe includes every interpolated neighbor at both halos and partial rows', () => {
  for (const width of [2,127,128,129,270,320,479,480]) {
    const limit = x => Math.max(0,Math.min(width-1,x))
    for (const sigma of sigmas) for (const taps of [gaussian(sigma),split18(sigma)]) {
      const halo = taps[1] * 2
      assert.ok(128 + 2 * halo <= 176)
      for (let origin = 0; origin < width; origin += 128) {
        const stripe = Array.from({length:128+2*halo},(_,i) => limit(origin + i - halo))
        for (const lane of [0,Math.min(127,width-1-origin)]) {
          const center = halo + lane
          for (let i = 1; i <= taps[1]; i++) for (const radius of [.45,.73,1]) {
            const off = Math.floor(radius * taps[i*4+1])
            for (const d of [off,off+1,-off,-off-1]) assert.equal(stripe[center+d],limit(origin+lane+d))
          }
        }
      }
    }
  }
})

test('nonlinear transfer approximations stay monotone and within .01 output levels on 16-bit inputs', () => {
  for (const direction of ['decode','encode']) {
    const [a,b,c,d,e,f] = transfer18[direction]
    const decode = direction === 'decode'
    let last = 0, largest = 0
    for (let i = 0; i <= 65535; ++i) {
      const v = i / 65535, x = decode ? v : Math.sqrt(v)
      const line = decode ? v / 12.92 : v * 12.92
      const lower = v <= (decode ? .04045 : .0031308)
      const exact = lower ? line : decode ? ((v+.055)/1.055)**2.4 : 1.055*v**(1/2.4)-.055
      const actual = lower ? line : (((d*x+c)*x+b)*x+a)/((f*x+e)*x+1)
      if (actual < last) assert.fail('Non-monotone ' + direction)
      largest = Math.max(largest,255 * Math.abs(actual-exact))
      last = actual
    }
    assert.ok(largest < .01)
    assert.ok(Math.abs(last-1) < 1e-8)
  }
})

test('factored cubics stay monotone and within .08 levels over 16-bit inputs', () => {
  for (const decode of [true,false]) {
    const [a,b,c,d] = decode ? cubic18.decode : cubic18.encode
    let prev = 0, max = 0
    for (let i = 0; i <= 65535; ++i) {
      const v = i / 65535, t = decode ? (v+.055)/1.055 : v
      const z = decode ? Math.sqrt(t) : Math.sqrt(Math.sqrt(t))
      const line = decode ? v / 12.92 : v * 12.92
      const lower = v <= (decode ? .04045 : .0031308)
      const exact = lower ? line : decode ? t**2.4 : 1.055*v**(1/2.4)-.055
      const fitted = lower ? line : (decode ? t*t : 1)*(((d*z+c)*z+b)*z+a)
      if (fitted < prev) assert.fail('Non-monotone cubic')
      max = Math.max(max,255*Math.abs(fitted-exact))
      prev = fitted
    }
    assert.ok(max < (decode ? .025 : .08))
    assert.ok(Math.abs(prev-1)<1e-8)
  }
})

test('cofactor weights preserve the normalized four-corner interpolation', () => {
  const a = [.2,.55,.8,.94]
  for (const d of [[1,136,23,61],[136,136,136,136],[87.93,3.51,1.07,111.3],[1,1,1,1]]) {
    const p = d[0]*d[1], q = d[2]*d[3]
    const factors = [d[1]*q,d[0]*q,d[3]*p,d[2]*p]
    const mean = w => w.reduce((s,v,i) => s + v*a[i],0) / w.reduce((s,v) => s + v)
    for (const x of [0,.017,.5,.7,1]) for (const y of [0,.34,.5,.99,1]) {
      const area = [(1-x)*(1-y),x*(1-y),(1-x)*y,x*y]
      const ref = mean(area.map((v,i) => v / d[i]))
      const got = mean(area.map((v,i) => v * factors[i]))
      assert.ok(Math.abs(got - ref) < 1e-12)
    }
  }
})
