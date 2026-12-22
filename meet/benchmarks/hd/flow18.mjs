// A single XL graph. A predicted image never becomes a reference.
// Only the private benchmark server applies this transform.
import assert from 'node:assert/strict'
import {change} from './profile18.mjs'
import {adaptive18} from './flow18-adaptive.mjs'
import {delay18} from './flow18-delay.mjs'

const cadence = {flowHalf18:2, flowThird18:3, flowQuarter18:4, flowAdaptive18:2, flowProbe18:2,
  flowDelay18:2, flowDelaySafe18:2}
export const flowModes18 = Object.keys(cadence)

const common = `
  enable f16;
  @group(0) @binding(0) var<storage, read> rgb: array<vec4h>;
  @group(0) @binding(1) var prior: texture_2d<f32>;
  fn bounded(p: vec2i) -> vec2i {
    return clamp(p, vec2i(0), vec2i(textureDimensions(prior))-1);
  }
  fn fresh(p: vec2i) -> vec3f {
    let q = vec2u(bounded(p));
    return vec3f(rgb[q.y * textureDimensions(prior).x + q.x].rgb);
  }
  struct Vertex {
    @builtin(position) pos: vec4f,
    @location(0) @interpolate(flat) valid: f32,
  }
  // The same nine probes and scene threshold as streamHold.
  @vertex fn vs(@builtin(vertex_index) i: u32) -> Vertex {
    var scene = 0.;
    for (var k = 0u; k < 9u; k++) {
      let p = textureDimensions(prior) * (2u * vec2u(k%3u,k/3u) + 1u) / 6u;
      let d = abs(fresh(vec2i(p)) - textureLoad(prior,p,0).gba);
      scene += max(d.r, max(d.g, d.b));
    }
    return Vertex(vec4f(select(-1.,3.,i == 1), select(-1.,3.,i == 2), 0., 1.),
                  select(0., 1., scene <= 1.4));
  }`

// Look backwards from a block of the current RGB image. Compare normalized
// three-channel patches. A clipped L1 cost bounds the influence of occlusion.
// The coarse search compares 2x2 averages on a 16-pixel grid. At the fine
// grid compare the four neighboring proposals separately before refining.
function match(coarse) {
  const stride = coarse ? 16 : 4
  return common + (coarse ? `
  @group(0) @binding(2) var linear: sampler;
  fn here(p: vec2i) -> vec3f {
    return .25 * (fresh(p) + fresh(p-vec2i(1,0)) + fresh(p-vec2i(0,1)) + fresh(p-vec2i(1)));
  }
  fn there(p: vec2i) -> vec3f {
    return textureSampleLevel(prior,linear,vec2f(p)/vec2f(textureDimensions(prior)),0.).gba;
  }` : `
  @group(0) @binding(2) var seeds: texture_2d<f32>;
  fn here(p: vec2i) -> vec3f { return fresh(p); }
  fn there(p: vec2i) -> vec3f { return textureLoad(prior,bounded(p),0).gba; }`) + `
  const dx = vec2i(${coarse ? 6 : 2},0);
  const dy = vec2i(0,${coarse ? 6 : 2});
  struct Block {
    c: vec3f, l: vec3f, r: vec3f, t: vec3f, b: vec3f,
  }
  fn sad(a: vec3f, b: vec3f) -> f32 {
    return dot(min(abs(a - b),vec3f(.25)),vec3f(1./18.));
  }
  fn evaluate(spot: vec2i, d: vec2i, cur: Block) -> vec3f {
    let q = spot + d;
    let e = 2. * sad(cur.c,there(q)) + sad(cur.l,there(q-dx)) + sad(cur.r,there(q+dx))
          + sad(cur.t,there(q-dy)) + sad(cur.b,there(q+dy));
    // Restrict motion to in-frame correspondences. A slight preference
    // for short motions avoids chasing noise in flat areas.
    let valid = all(q == bounded(q));
    return vec3f(vec2f(d), select(1., e + .00015 * length(vec2f(d)), valid));
  }
  fn search(spot: vec2i, seed: vec3f, cur: Block, radius: i32, stepSize: i32) -> vec3f {
    var best = seed;
    for (var y = -radius; y <= radius; y++) {
      for (var x = -radius; x <= radius; x++) {
        if (x == 0 && y == 0) { continue; }
        let d = vec2i(seed.xy) + stepSize * vec2i(x,y);
        let guess = evaluate(spot,d,cur);
        best = select(best,guess,guess.z < best.z);
      }
    }
    return best;
  }
  @fragment fn fs(v: Vertex) -> @location(0) vec4f {
    if (v.valid < .5) { return vec4f(0.); }
    let p = vec2i(v.pos.xy * ${stride}.);
    let cur = Block(here(p),here(p-dx),here(p+dx),here(p-dy),here(p+dy));
    var best = evaluate(p,vec2i(0),cur);
    if (best.z < .006) { return vec4f(best,1.); }
    ${coarse ? `
    best = search(p,best,cur,4,8);
    best = search(p,best,cur,1,4);` : `
    let lo = vec2i(floor(v.pos.xy * .25 - .5));
    for (var j = 0; j < 4; j++) {
      let cell = clamp(lo + vec2i(j & 1,j >> 1u),vec2i(0),vec2i(textureDimensions(seeds))-1);
      let d = vec2i(textureLoad(seeds,cell,0).xy);
      let guess = evaluate(p,d,cur);
      best = select(best,guess,guess.z < best.z);
    }
    best = search(p,best,cur,1,2);
    best = search(p,best,cur,1,1);`}
    return vec4f(best,1.);
  }`
}

// Gather competing motions instead of bilinearly interpolating a velocity
// across a silhouette. The gate fades poor matches to the protected layer.
// The RGB passed to the regular XL upsampler always belongs to this frame.
const warp = common + `
  @group(0) @binding(2) var vectors: texture_2d<f32>;
  fn residual(d: vec3f) -> f32 { return dot(d,d) / 3.; }
  fn vote(sampled: vec4f, rgbNow: vec3f, area: f32, cost: f32) -> vec2f {
    let error = residual(sampled.gba - rgbNow);
    let local = 1. / (1. + 250. * error + 80. * cost * cost);
    let weight = area * local * local;
    let trust = (1. - smoothstep(.0144,.0784,error)) * (1. - smoothstep(.09,.18,cost));
    return weight * vec2f(sampled.r * trust, 1.);
  }
  @fragment fn fs(v: Vertex) -> @location(0) vec4f {
    let p = vec2i(v.pos.xy);
    let color = fresh(p);
    if (v.valid < .5) { return vec4f(0.,color); }
    let still = textureLoad(prior,p,0);
    let nearest = textureLoad(vectors,p/4,0);
    if (all(nearest.xy == vec2f(0.)) && nearest.z < .015 && residual(still.gba - color) < .0004) {
      return vec4f(still.r,color);
    }
    let cell = v.pos.xy * .25 - .5;
    let lo = vec2i(floor(cell));
    let f = fract(cell);
    var acc = vote(still,color,.14,nearest.z);
    for (var j = 0; j < 4; j++) {
      let corner = vec2i(j & 1,j >> 1u);
      let spot = clamp(lo + corner,vec2i(0),vec2i(textureDimensions(vectors))-1);
      let motion = textureLoad(vectors,spot,0);
      let q = p + vec2i(motion.xy);
      let space = 1. - abs(f - vec2f(corner));
      if (all(q == bounded(q))) {
        acc += vote(textureLoad(prior,q,0),color,space.x * space.y,motion.z);
      }
    }
    return vec4f(clamp(acc.x / acc.y,0.,1.),color);
  }`

export function flow18(source, flags) {
  const parts = Array.isArray(flags) ? flags : (flags ?? '').split('+')
  const selected = parts.filter(k => flowModes18.includes(k))
  if (!selected.length) return source
  assert.equal(selected.length,1,'Choose one XL motion cadence')
  assert.ok(source.includes('Expected XL for this run') && source.includes('Packed XL kernels are unavailable'),
    'Apply flow after the packed XL renderer')
  assert.doesNotMatch(source,/trace18|profiler\?\.before|lift18|flowStep18/, 'Use the uninstrumented XL compositor')
  // Match the color precision used by XL history, including xlColor18.
  // The bundled RGB output is unavailable when the model does not run.
  const packed = source.includes('@binding(2) var<storage, read_write> rgb: array<u32>;')
  assert.ok(source.includes(packed ? 'gpu.tensor(height,width,2)' : 'gpu.tensor(height, width, 4)'),
    'Unknown XL input format')
  const shader = code => {
    if (packed) {
      code = change(code,'rgb: array<vec4h>;','rgb: array<u32>;')
      const sample = code.match(/(rgb\[[^\]]+\])\.rgb/)
      assert.ok(sample)
      code = change(code,sample[0],`vec3h(unpack4x8unorm(${sample[1]}).xyz)`)
    }
    return JSON.stringify(code)
  }
  const swap = (from,to) => { source = change(source,from,to) }
  swap('pipeline(shaders.matte)',`pipeline(${shader(match(true))})
    pipeline(${shader(match(false))})
    pipeline(${shader(warp)})
    pipeline(shaders.matte)`)
  swap('const [ingest, refine, finish,','const [ingest, coarse18, detail18, warp18, refine, finish,')
  swap('const smoothing = masks.map',`const grid18 = texture(width/16,height/16).createView()
    const field18 = texture(width/4,height/4).createView()
    const motion18 = masks.map(prior => [
      resources(coarse18, {buffer:input.buffer}, prior, sampler),
      resources(detail18, {buffer:input.buffer}, prior, grid18),
      resources(warp18, {buffer:input.buffer}, prior, field18)
    ])
    const smoothing = masks.map`)
  // A skipped slot is overwritten by the next key. Never feed a predicted
  // mask into a later warp or into streamHold. Its own history age is thus
  // the time between XL keys, not the time between displayed images.
  swap('let sigma, index = 0, last = -Infinity',`let flowStep18 = 0, key18 = -Infinity
    let sigma, index = 0, last = -Infinity`)
  swap('device.queue.writeBuffer(history, 0, new Float32Array([now > last && now - last < 125 ? 0.58 : 0]))',
    `const live18 = now > last && now - last < 80
        const predict18 = live18 && flowStep18 === ${cadence[selected[0]]-1}
        const history18 = live18 && now - key18 < 125 && now > key18
        device.queue.writeBuffer(history, 0, new Float32Array([history18 ? .58 : 0]))
        flowStep18 = predict18 ? 0 : live18 ? flowStep18 + 1 : 1
        if (!predict18) key18 = now`)
  swap('model.run()', 'if (!predict18) model.run()')
  swap('draw(encoder, refine, smoothing[1 - index], masks[index])',`if (predict18) {
            const groups = motion18[1-index]
            draw(encoder,coarse18,groups[0],grid18)
            draw(encoder,detail18,groups[1],field18)
            draw(encoder,warp18,groups[2],masks[index])
          } else draw(encoder, refine, smoothing[1 - index], masks[index])`)
  swap('index = 1 - index','if (!predict18) index = 1 - index')
  if (selected[0].startsWith('flowDelay')) return delay18(source,shader,selected[0]==='flowDelaySafe18')
  if (selected[0]==='flowProbe18') return probe18(adaptive18(source,shader))
  return selected[0] === 'flowAdaptive18' ? adaptive18(source,shader) : source
}

// Untimed replay only. Every label, edge and landmark measurement reads
// the red byte. Record the GPU decision beside it in the top-left pixel
// without another transfer, altering no red or alpha bytes.
function probe18(source) {
  const swap=(from,to)=>{source=change(source,from,to)}
  assert.ok(source.includes('timestamp ?? performance.now()'),'Motion counts require mask replay')
  swap('new Float32Array([history18 ? .58 : 0])',
    'new Float32Array([history18 ? .58 : 0,predict18 ? 1 : 0])')
  const binding='@group(0) @binding(3) var back: texture_2d<f32>;'
  swap(binding, binding+`
    @group(0) @binding(4) var<uniform> schedule18: vec2f;
    @group(0) @binding(5) var<storage,read> decisions18: array<vec4u>;`)
  swap('...(scene ? [scene] : [])','...(scene ? [scene] : []),{buffer:history},{buffer:adaptive18.buffer}')
  const mask='if (p.x >= 0.) { return vec4f(vec3f(a),1.); }'
  swap(mask,`if (p.x < 1. && p.y < 1.) {
        let code = select(.2,select(.5,.8,decisions18[0].x == 3u),schedule18.y > .5);
        return vec4f(a,code,1.,1.);
      }
      ${mask}`)
  return source
}

export function flowVideo18(source) {
  const swap=(from,to)=>{source=change(source,from,to)}
  swap('const result = {scene, frames:0}',
    'const result = {scene, frames:0, flowEligible18:0, flowWarped18:0}')
  swap('result.frames++',`result.frames++
      const marker18 = [51,128,204].findIndex(v=>Math.abs(mask[1]-v)<=3)
      if (mask[2]<252 || marker18<0) throw Error('Missing adaptive motion marker')
      if (marker18>0) result.flowEligible18++
      if (marker18===2) result.flowWarped18++`)
  swap('const [error,count] = sums[i]',`means.flowFrames18=rows.reduce((s,r)=>s+r.frames,0)
      means.flowEligible18=rows.reduce((s,r)=>s+r.flowEligible18,0)
      means.flowWarped18=rows.reduce((s,r)=>s+r.flowWarped18,0)
      const [error,count] = sums[i]`)
  return source
}
