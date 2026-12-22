// This lab pass only accepts packed alpha and camera RGB from the network.
// At either confidence limit the compositor can avoid nearly all mask, color
// transfer and backdrop work. Explicit LOD avoids derivatives across branches.
import { microWeights } from './fast-detail-weights.js'

// Each of the four ring taps contributes to the mean opacity, the opacity
// weighted by color distance and a color-to-opacity regression. Compare the
// camera color both to the ring mean and to the bilinear center sample.
function microDetail([neurons, bias]) {
  const f = x => x.toFixed(8)
  const vector = a => 'vec4(' + a.map(f).join(',') + ')'
  return `
    float recover(vec2 p, vec4 center, vec3 rgb) {
      float a = center.r;
      if (a <= .005 || a >= .995) return a;
      vec2 r = 2.5 / vec2(textureSize(matte, 0));
      vec4 mean = vec4(0.);
      vec3 joint = vec3(0.);
      float energy = 0., weighted = 0., norm = 0.;
      float lo = 1., hi = 0.;
      for (int i = 0; i < 4; ++i) {
        vec2 d = i < 2 ? vec2(r.x, 0.) : vec2(0., r.y);
        vec4 v = textureLod(matte, p + ((i & 1) == 0 ? d : -d), 0.);
        vec3 delta = v.gba - rgb;
        float distance2 = dot(delta, delta);
        float weight = 1. / (.004 + distance2);
        weighted += weight * v.r;
        norm += weight;
        joint += delta * v.r;
        energy += distance2;
        mean += vec4(v.r, delta);
        lo = min(lo, v.r);
        hi = max(hi, v.r);
      }
      mean *= .25;
      float variance = max(0., .25 * energy - dot(mean.gba, mean.gba));
      vec3 slope = (.25 * joint - mean.gba * mean.r) / (.003 + variance);
      vec3 residual = center.gba - rgb;
      vec4 x = vec4(2. * a - 1., 2. * (mean.r - a), 2. * (weighted / norm - a), hi - lo);
      vec4 y = vec4(clamp(-2. * dot(mean.gba, slope), -2., 2.),
                    clamp(-3. * dot(residual, slope), -2., 2.),
                    variance / (variance + .01), min(1., 5. * dot(residual, residual)));
      float correction = ${f(bias)};
      ${neurons.map(row => `correction += ${f(row[9])} * max(0., dot(x, ${vector(row.slice(0,4))})
        + dot(y, ${vector(row.slice(4,8))}) + (${f(row[8])}));`).join('\n      ')}
      return clamp(a + 1.75 * (a - .005) * (.995 - a) * correction, 0., 1.);
    }`
}

export function fastFinish(options, upsample, transfer, blur) {
  const { fastDetail, mask } = options
  const skip = fastDetail === 'skip'
  if (!['micro','microXL','skip'].includes(fastDetail) || options.student || options.fusion ||
      options.edge || !options.learned || !options.lens || (!mask && !blur)) {
    throw Error('Fast detail requires a packed mask, learned edges and linear blur')
  }
  const fit = fastDetail === 'microXL' ? microWeights.mixed : microWeights.labels
  return `
    ${mask ? '' : transfer}
    ${skip ? upsample : microDetail(fit)}
    void main() {
      vec2 p = vec2(uv.x, 1. - uv.y);
      vec4 center = textureLod(matte, p, 0.);
      if (center.r >= .99975) {
        result = ${mask ? 'vec4(1.)' : 'vec4(textureLod(source, p, 0.).rgb, 1.)'};
        return;
      }
      ${mask ? '' : `
      vec4 bg = textureLod(backdrop, p, 0.);
      bg.rgb /= max(bg.a, .0001);`}
      if (center.r <= .00025) {
        result = ${mask ? 'vec4(0.,0.,0.,1.)' : 'vec4(encodeSRGB(bg.rgb), 1.)'};
        return;
      }
      vec3 rgb = textureLod(source, p, 0.).rgb;
      float a = ${skip ? 'refineDetail(p, rgb, clamp(guided(p, rgb), 0., 1.))' : 'recover(p, center, rgb)'};
      ${mask ? 'result = vec4(vec3(a), 1.);'
        : 'result = vec4(encodeSRGB(mix(bg.rgb, decodeSRGB(rgb), a)), 1.);'}
    }`
}
