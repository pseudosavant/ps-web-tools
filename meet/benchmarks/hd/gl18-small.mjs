// Retained for reproduction of the rejected desktop feature filter.
import {change} from './profile18.mjs'

// The final 32-to-2 convolution has only 144 vectors of weights. Keep
// them in uniforms and read each feature texel once for both outputs.
function featureLayer(gl, gpu, pass, target, x, params) {
  if (x.c !== 32 || x.texW !== x.w * 8) throw Error('Unexpected feature layout')
  const filters = coefficients(params.weights, 576)
  const bias = coefficients(params.bias, 2)
  const shader = pass(gl, `
    uniform vec4 filters[144];
    uniform vec2 bias;
    void main() {
      ivec2 center = ivec2(gl_FragCoord.xy);
      ivec2 size = textureSize(source, 0) / ivec2(8, 1);
      vec2 sum = bias;
      for (int k = 0; k < 9; k++) {
        ivec2 q = center + ivec2(k%3 - 1, k/3 - 1);
        if (any(lessThan(q, ivec2(0))) || any(greaterThanEqual(q, size))) continue;
        for (int g = 0; g < 8; g++) {
          vec4 v = texelFetch(source, ivec2(q.x*8 + g, q.y), 0);
          int i = (k*8 + g)*2;
          vec4 a = filters[i], b = filters[i+1];
          sum += a.xy*v.x + a.zw*v.y + b.xy*v.z + b.zw*v.w;
        }
      }
      result = vec4(max(sum, vec2(0.)), 0., 0.);
    }`)
  gl.uniform4fv(shader.uniform('filters[0]'), filters)
  gl.uniform2f(shader.uniform('bias'), bias[0], bias[1])
  const output = gpu.tensor(x.h, x.w, 4)
  const destination = target(gl, output.texture, x.w, x.h)
  return { output, run() { shader.draw(destination, x.texture) } }
}

export function smallNetwork18(original) {
  let source=change(original,'// The last one or two',featureLayer.toString()+'\n\n// The last one or two')
  source=change(source,'pass, target, sampler) {','pass, target, sampler, learned = false) {')
  const site='  const backend = Object.create(gpu)'
  return change(source,site,`  if (learned && variant === 'A' && Math.max(input.w, input.h) === 448 && Math.min(input.w, input.h) === 256) {
    const expand = ops.ConvExpand
    ops.ConvExpand = (x, params) => {
      // pass() uses the program immediately. Bypass deferred link checks
      // so a rejected shader never reaches useProgram or sets a GL error.
      try { return featureLayer(gl, gpu, pass, target, x, params) }
      catch { return expand(x, params) }
    }
  }
`+site)
}

export function smallRenderer18(original) {
  const source=change(original,'lib, createTemporalMatte }) {','lib, createTemporalMatte, learned }) {')
  return change(source,'lib, pass, target, sampler)','lib, pass, target, sampler, learned)')
}
