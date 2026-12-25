// Small WebGPU launch and guide-cache experiment. Apply to 0.15.0
// in the intercepted test page only. See STUDY34.md for the tradeoff.
import { change } from './profile18.mjs'

export function packed34(source) {
  let s = source.replaceAll('\r\n','\n')
  const swap = (old, value) => { s = change(s,old,value) }
  // Combine output planes only if at least eight lanes would be
  // inactive in each 64-thread group on average.
  swap('function pointwise(gpu,',`function combinePlanes(gpu, count) {
  return !gpu.xl && count <= 56 * Math.ceil(count / 64)
}

function pointwise(gpu,`)
  swap('    return gpu.xl.project(gpu, buffers, w, h, groups, out, skip, output)\n  }',
    `    return gpu.xl.project(gpu, buffers, w, h, groups, out, skip, output)
  }
  const pixels = w * h, pairs = out / 2
  const combined = combinePlanes(gpu, pixels)`)
  swap('    fn main(@builtin(global_invocation_id) id:vec3u) {\n      if (id.x >= ${w*h}u) { return; }\n      let j = id.y * 2u;',
    `    fn main(@builtin(global_invocation_id) coord:vec3u) {
      \${combined ? \`if (coord.x >= \${pixels*pairs}u) { return; }
      let id = vec2u(coord.x % \${pixels}u, coord.x / \${pixels}u);\` : \`let id = coord.xy;
      if (id.x >= \${pixels}u) { return; }\`}
      let j = id.y * 2u;`)
  swap('buffers, Math.ceil(w * h / 64), out / 2)',
    'buffers, Math.ceil(pixels * (combined ? pairs : 1) / 64), combined ? 1 : pairs)')
  swap('  const flat = gpu.xl ? gpu.xl.flat : Math.ceil(w * h / 128)',
    `  const pairs = w * h / 2
  const combined = combinePlanes(gpu, pairs)
  const flat = gpu.xl ? gpu.xl.flat : combined || Math.ceil(pairs / 64)`)
  swap("    fn main(@builtin(global_invocation_id) id:vec3u) {\n      let x = ${flat ?",
    `    fn main(@builtin(global_invocation_id) coord:vec3u) {
      \${combined ? \`if (coord.x >= \${pairs*out}u) { return; }
      let id = vec3u(coord.x % \${pairs}u, 0u, coord.x / \${pairs}u);\` : 'let id = coord;'}
      let x = \${flat ?`)
  swap('flat ? Math.ceil(w * h / 128) : Math.ceil(w / 16), flat ? 1 : Math.ceil(h / 8), out)',
    `flat ? Math.ceil(pairs * (combined ? out : 1) / 64) : Math.ceil(w / 16),
    flat ? 1 : Math.ceil(h / 8), combined ? 1 : out)`)

  // Each 16 × 16 group stages its guide colors with a one-pixel border.
  swap('var<workgroup> tile:array<vec2h,324>;', 'var<workgroup> tile:array<vec2h,324>;\n    var<workgroup> colors:array<V,324>;')
  swap('          tile[i]=vec2h(.75*lo+.25*hi);',`          tile[i]=vec2h(.75*lo+.25*hi);
          colors[i]=rgb[xy.y*\${w}u+xy.x];
        } else {
          tile[i]=vec2h(0);
          colors[i]=V(0);`)
  const start = s.indexOf('        let x = id.x + ${i%3}u - 1u;')
  const end = s.indexOf('      }`)}\n      dst[id.y*${w}u+id.x]',start)
  swap(s.slice(start,end),`        let p = (local.y+\${Math.floor(i/3)}u)*18u+local.x+\${i%3}u;
        v += dot(weights[\${i}].xy, tile[p]);
        v += dot(weights[\${i+9}].xyz, colors[p].xyz);
`)
  return s
}
