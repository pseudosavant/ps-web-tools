// Longpipe XL on WebGPU. These kernels are specific to the two packaged
// mask sizes and the E wrapper. The public Small path never imports them.
import { installPackedGraph, repeat, scratch, kernel, operation, dot } from './longpipe-integer.js'

function check(condition) {
  if (!condition) throw new Error('Unexpected XL network layout')
}

// Maximum words per input pixel for each class of single-reader buffer.
// XL's additional 2x reduction precedes the first depthwise operation.
const capacity = { wide: 9 / 16, narrow: 3 / 16, scale: 1 / 64 }

// Only the XL graph owns both readers of the original camera tensor.
// Store three independent halves. A vec3h array would still have a fourth
// padding lane. Recreate the constant one for the input convolution.
export const inputChannels = 3
const rgb = `array<f16>;
    fn colorAt(i: u32) -> V {
      let p = 3u * i;
      return V(camera[p], camera[p+1u], camera[p+2u], 1.);
    }`

// The input convolution downsamples an even grid. Its last tap lands on
// the final pixel, so only the top and left edges need a zero-padding check.
function stem(gpu, x, layer, cfg) {
  const w = x.w / 2, h = x.h / 2
  check(x.w === gpu.canvas.width && x.h === gpu.canvas.height && x.c === inputChannels && cfg.outChannels === 4 &&
    layer.weights instanceof Uint16Array && layer.bias instanceof Uint16Array &&
    cfg.activation === 'relu' && layer.weights.length === 144 && layer.bias.length === 4)
  const output = gpu.tensor(h, w, 4)
  // Adjacent threads read adjacent RGB pairs. The smaller grid benefits
  // from keeping a full 64-wide row together on the tested integrated GPU.
  const [sx, sy] = gpu.xl.flat ? [16, 8] : [64, 2]
  const run = kernel(gpu, `
    @group(0) @binding(0) var<storage,read> camera:${rgb}
    @group(0) @binding(1) var<storage,read> weights:array<mat4x4h>;
    @group(0) @binding(2) var<storage,read> bias:array<V>;
    @group(0) @binding(3) var<storage,read_write> dst:array<V>;
    @compute @workgroup_size(${sx},${sy})
    fn main(@builtin(global_invocation_id) id:vec3u) {
      if (id.x >= ${w}u || id.y >= ${h}u) { return; }
      let at = (id.y*${x.w}u + id.x)*2u;
      var sum = bias[0];
      ${repeat(9, k => {
        const dx = k % 3 - 1, dy = Math.floor(k / 3) - 1
        const guard = [dx < 0 && 'id.x != 0u', dy < 0 && 'id.y != 0u'].filter(Boolean)
        const index = dy * x.w + dx
        return `${guard.length ? 'if (' + guard.join(' && ') + ') ' : ''}{
          sum += weights[${k}u]*colorAt(at ${index < 0 ? '-' : '+'} ${Math.abs(index)}u);
        }`
      })}
      dst[id.y*${w}u + id.x] = max(sum,V(0));
    }`, [x.buffer, gpu.upload(layer.weights).buffer, gpu.upload(layer.bias).buffer, output.buffer],
    Math.ceil(w / sx), Math.ceil(h / sy))
  return operation(gpu, output, run)
}

// On the 1024 grid the smallest feature maps have very few pixels. Compute
// one group of output channels per thread and unroll the input loop by two.
function project(gpu, buffers, w, h, groups, out, skip, output) {
  const width = w * h <= 32 ? 32 : 64
  check(groups % 2 === 0)
  const run = kernel(gpu, `
    @group(0) @binding(0) var<storage,read> src:array<u32>;
    @group(0) @binding(1) var<storage,read> weights:array<vec4u>;
    @group(0) @binding(2) var<storage,read> params:array<vec4f>;
    @group(0) @binding(3) var<storage,read_write> dst:array<V>;
    ${skip ? '@group(0) @binding(4) var<storage,read> residual:array<V>;' : ''}
    @compute @workgroup_size(${width})
    fn main(@builtin(global_invocation_id) id:vec3u) {
      let pixel = id.x;
      let channel = id.y;
      if (pixel >= ${w*h}u) { return; }
      var v = vec4i(0);
      for (var k=0u; k<${groups}u; k+=2u) {
        ${repeat(2, i => `{
          let a = src[(k+${i}u)*${w*h}u+pixel];
          let m = weights[channel*${groups}u+k+${i}u];
          v += ${dot('a')};
        }`)}
      }
      let p = channel*${w*h}u + pixel;
      let value = V(vec4f(v)*params[${out}u+channel]+params[channel]);
      dst[p] = ${skip ? 'value + residual[p]' : 'value'};
    }`, buffers, Math.ceil(w * h / width), out)
  return operation(gpu, output, run)
}

// Both reconstruction stages fuse a deferred 2x resize with a 3x3 filter.
// Keep the two upsampled features and the four detail channels in a tile
// with a one-pixel border. The first stage produces two values per pixel.
// The RGB stage computes four adjacent pixels per thread and emits opacity.
function head(gpu, low, detail, layer, intermediate) {
  const { w, h } = low
  const scale = intermediate ? 2 : 1
  check(w * scale === gpu.canvas.width && h * scale === gpu.canvas.height &&
    low.deferred && low.c === 4 && detail.w === w && detail.h === h && detail.c === (intermediate ? 4 : inputChannels) &&
    layer.weights instanceof Uint16Array && layer.bias instanceof Uint16Array &&
    low.buffer === gpu.scratch[intermediate ? 'narrow' : 'wide'] && low.buffer?.size >= w * h &&
    layer.weights.length === (intermediate ? 108 : 72) &&
    layer.bias.length === (intermediate ? 2 : 1))
  // Keep only opacity at full resolution. All supported widths divide by 64.
  const output = intermediate
    ? { w, h, c: 4, pair: true, buffer: scratch(gpu, 'wide', w * h) }
    : gpu.tensor(h, w, 1)
  const bias = new Uint16Array(4)
  bias.set(layer.bias)
  // Both intermediate passes produce a 64 x 4 tile. On the smaller
  // grid each thread reuses its taps across four adjacent outputs. On
  // the larger grid keep one output per thread and a longer shared row.
  const lanes = intermediate && gpu.xl.flat ? 1 : 4
  const sx = intermediate && gpu.xl.flat ? 64 : 16
  const dx = sx * lanes, dy = intermediate ? 4 : 8
  const pitch = dx + 2, n = pitch * (dy + 2)
  const run = kernel(gpu, `
    @group(0) @binding(0) var<storage,read> src:array<vec2h>;
    @group(0) @binding(1) var<storage,read> ${intermediate ? 'detail:array<V>;' : 'camera:' + rgb}
    @group(0) @binding(2) var<storage,read> weights:array<${intermediate ? 'mat3x2h' : 'V'}>;
    @group(0) @binding(3) var<storage,read> bias:array<V>;
    @group(0) @binding(4) var<storage,read_write> dst:array<${intermediate ? 'vec2h' : 'f16'}>;
    var<workgroup> tile:array<vec2h,${n}>;
    var<workgroup> colors:array<V,${n}>;
    @compute @workgroup_size(${sx},${dy})
    fn main(@builtin(workgroup_id) team:vec3u,@builtin(local_invocation_id) lane:vec3u) {
      let anchor = team.xy*vec2u(${dx}u,${dy}u);
      for (var i=lane.y*${sx}u+lane.x; i<${n}u; i+=${sx*dy}u) {
        let pos = anchor+vec2u(i%${pitch}u,i/${pitch}u)-vec2u(1u);
        if (pos.x<${w}u && pos.y<${h}u) {
          let p = pos/2u;
          let q = vec2u(clamp(vec2i(p)+2*vec2i(pos%2u)-vec2i(1),vec2i(0),vec2i(${w/2-1},${h/2-1})));
          let top = .75*vec2f(src[p.y*${w/2}u+p.x])+.25*vec2f(src[p.y*${w/2}u+q.x]);
          let bottom = .75*vec2f(src[q.y*${w/2}u+p.x])+.25*vec2f(src[q.y*${w/2}u+q.x]);
          tile[i] = vec2h(.75*top+.25*bottom);
          let pixel = pos.y*${w}u+pos.x;
          colors[i] = ${intermediate ? 'detail[pixel]' : 'colorAt(pixel)'};
        } else {
          tile[i] = vec2h(0);
          colors[i] = V(0);
        }
      }
      workgroupBarrier();
      let pos = anchor+vec2u(lane.x*${lanes}u,lane.y);
      if (pos.x>=${w}u || pos.y>=${h}u) { return; }
      let at = lane.y*${pitch}u+lane.x*${lanes}u;
      ${repeat(lanes, l => `{
        var v = bias[0].${intermediate ? 'xy' : 'x'};
        ${repeat(9, k => `{
          let i = at+${Math.floor(k/3)*pitch+k%3+l}u;
          ${intermediate ? `v += weights[${2*k}u]*vec3h(tile[i],colors[i].x);
          v += weights[${2*k+1}u]*colors[i].yzw;` :
          `v += dot(weights[${k}u].xy,tile[i]);
          v += dot(weights[${9+k}u].xyz,colors[i].xyz);`}
        }`)}
        dst[pos.y*${w}u+pos.x+${l}u] = ${intermediate ? 'max(v,vec2h(0))' : '1./(1.+exp(-v))'};
      }`)}
    }`, [low.buffer, detail.buffer, gpu.upload(layer.weights).buffer, gpu.upload(bias).buffer, output.buffer],
    Math.ceil(w / dx), Math.ceil(h / dy))
  return operation(gpu, output, run)
}

export function installIntegerKernels(backend, jobs) {
  const { width, height } = backend.canvas
  const long = Math.max(width, height), short = Math.min(width, height)
  const flat = long === 1280 && short === 768
  if (!flat && !(long === 1024 && short === 640)) return false
  return installPackedGraph(backend, jobs, { capacity, stem, head, flat, project: flat ? null : project })
}
