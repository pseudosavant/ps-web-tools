// Prepend the renderer's tensor alias T. All arithmetic after loading is f32.
import { motionShader } from './motion-next.js'

// The constant matrix expressions and scalar updates use the same operators
// in both shader languages. Share their exact evaluation order with WebGL.
function correction(source) {
  const body = source.match(/vec4 h0 = [\s\S]*?result\.r = clamp\([^;]+;/)?.[0]
  if (!body) throw Error('Unexpected motion shader layout')
  return body.replace(/(?:vec[34]|float) (\w+) =/g, (_, id) => (id === 'correction' ? 'var ' : 'let ') + id + ' =')
    .replace(/vec([34])\(/g, 'vec$1f(')
    .replace('result.r =', 'let result =')
}

export function wgMatte(name) {
  const source = motionShader(name)
  return `
  @group(0) @binding(0) var<storage, read> rgb: array<T>;
  @group(0) @binding(1) var<storage, read> alpha: array<T>;
  @group(0) @binding(2) var prior: texture_2d<f32>;
  @group(0) @binding(3) var<uniform> weight: f32;
  struct Vertex {
    @builtin(position) pos: vec4f,
    @location(0) @interpolate(flat) valid: f32,
  }
  @vertex fn vs(@builtin(vertex_index) i: u32) -> Vertex {
    let size = textureDimensions(prior);
    var scene = 0.;
    for (var k = 0u; k < 9; k++) {
      let p = size * (2u * vec2u(k % 3, k / 3) + 1u) / 6u;
      let d = abs(vec3f(rgb[p.y * size.x + p.x].rgb) - textureLoad(prior, p, 0).gba);
      scene += max(d.r, max(d.g, d.b));
    }
    return Vertex(vec4f(select(-1., 3., i == 1), select(-1., 3., i == 2), 0., 1.),
                  select(0., 1., weight > 0. && scene <= 1.4));
  }

  fn measure(p: vec2i, color: vec3f, a: f32, drift: vec3f, radius: i32) -> mat2x4f {
    let size = textureDimensions(prior);
    var energy = 0.;
    var mass = 0.;
    var weighted = 0.;
    var mean = 0.;
    var lo = a;
    var hi = a;
    var projection = vec3f(0.);
    for (var j = 0; j < 4; j++) {
      let s = select(-radius, radius, j % 2 == 0);
      let shift = select(vec2i(0, s), vec2i(s, 0), j < 2);
      let q = vec2u(clamp(p + shift, vec2i(0), vec2i(size) - vec2i(1)));
      let index = q.y * size.x + q.x;
      let diff = vec3f(rgb[index].rgb) - color;
      let neighbor = f32(alpha[index].r);
      let delta = neighbor - a;
      let power = dot(diff, diff);
      let influence = 1. / (1. + 160. * power);
      energy += power;
      mass += influence;
      weighted += influence * delta;
      mean += delta * .25;
      projection += diff * delta;
      lo = min(lo, neighbor);
      hi = max(hi, neighbor);
    }
    let slope = projection / (.012 + energy);
    let implied = dot(drift, slope);
    let x = vec4f(6. * mean, 2. * (hi - lo), 6. * weighted / mass, 3. * energy);
    let y = vec4f(4. * implied, dot(slope, slope), hi - a, a - lo);
    return mat2x4f(clamp(x, vec4f(-1.), vec4f(1.)), clamp(y, vec4f(-1.), vec4f(1.)));
  }

  @fragment fn fs(inputVertex: Vertex) -> @location(0) vec4f {
    let p = vec2u(inputVertex.pos.xy);
    let i = p.y * textureDimensions(prior).x + p.x;
    let color = vec3f(rgb[i].rgb);
    let a = f32(alpha[i].r);
    let tau = min(a, 1. - a);
    if (inputVertex.valid < .5 || tau <= .005) { return vec4f(a, color); }

    let old = textureLoad(prior, p, 0);
    let drift = color - old.gba;
    let d = abs(drift);
    let change = max(d.r, max(d.g, d.b));
    let speed = dot(d, vec3f(1./3.));
    let jump = clamp(4. * (old.r - a), -1., 1.);
    let u = vec4f(2. * a - 1., 2. * old.r - 1., jump, abs(jump));
    let v = min(vec4f(1.), vec4f(change * 12., change * 2., speed * 18., tau));
    let inner = measure(vec2i(p), color, a, drift, 2);
    let x = inner[0];
    let y = inner[1];
    ${source.includes('vec4 farX') ? `let outer = measure(vec2i(p), color, a, drift, 6);
    let farX = outer[0];
    let farY = outer[1];` : ''}
    ${correction(source)}
    return vec4f(result, color);
  }`.replace(/ +$/gm, '')
}
