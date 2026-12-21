// Tiny edge-only residual network. Each local projection asks whether the
// full-resolution color follows the local change in foreground coverage.
// Both the trainer and the benchmark run this exact feature extractor.
export const detailFeatures = `
  vec4 localEvidence(vec2 p, vec3 rgb, float a, vec2 r) {
    vec4 mean = vec4(0.);
    vec3 crossTerm = vec3(0.);
    float energy = 0., weighted = 0., sum = 0.;
    float lo = 1., hi = 0.;
    for (int i = 0; i < 4; i++) {
      vec2 d = i < 2 ? vec2(r.x, 0.) : vec2(0., r.y);
      vec4 value = textureLod(matte, p + ((i & 1) == 0 ? d : -d), 0.);
      vec3 delta = value.gba - rgb;
      float dist = dot(delta, delta);
      float w = 1. / (.005 + dist);
      weighted += w * value.r;
      sum += w;
      crossTerm += delta * value.r;
      energy += dist;
      mean += vec4(value.r, delta);
      lo = min(lo, value.r);
      hi = max(hi, value.r);
    }
    mean *= .25;
    vec3 cov = .25 * crossTerm - mean.gba * mean.r;
    float projection = -dot(cov, mean.gba) / (.004 + .25 * energy - dot(mean.gba, mean.gba));
    return vec4(mean.r - a, weighted / sum - a, clamp(projection, -1., 1.), hi - lo);
  }
  void detailInputs(vec2 p, vec3 rgb, float a, out vec4 x, out vec4 y) {
    vec2 stepUV = 1. / vec2(textureSize(matte, 0));
    vec4 nearField = localEvidence(p, rgb, a, stepUV * 1.5);
    vec4 farField = localEvidence(p, rgb, a, stepUV * 3.75);
    x = vec4(2. * a - 1., 3. * nearField.xyz);
    y = vec4(2. * farField.xyz, farField.w);
  }
`

// Refit with train-detail.mjs. Only P3M-500-NP rows 0 through 5 are used.
// Each row stores eight input coefficients, a bias and an output coefficient.
// The residual fades towards both ends of the range. Confident pixels bypass it.
const weights = [
  [-1.923079, 0.607109, -0.314373, -0.580022, -0.383341, 0.815092, 0.259796, -0.228913, -0.005834, -0.706482],
  [1.434372, 0.22275, 0.059515, -0.44122, -0.463537, 0.882771, 0.367341, -0.382547, -0.262237, 1.044015],
  [-0.438125, 0.254093, 0.044579, -0.839033, -0.687948, -0.287512, -1.86114, -0.248069, -0.385729, 1.641173],
  [-1.070018, -0.038444, 0.01153, 0.450495, 0.477143, -0.060538, -0.221181, 0.179691, 1.047899, 0.999317],
  [-2.268746, 0.431183, -0.10714, 0.014148, 0.096745, 0.805367, 1.017628, -0.659556, -1.338909, 2.643205],
  [-0.35452, -0.615553, 0.356526, -0.414711, -0.931768, 0.428347, -1.679204, 0.378546, 0.295597, -1.023336],
  [-0.194052, 0.330199, -0.669321, -0.212552, 0.108128, -0.813411, -1.795741, 0.30878, 0.351191, -0.676939],
  [0.085382, 0.601114, -0.031, 0.349619, 0.304368, -1.162077, -1.28419, -0.16848, 0.239423, -0.835949],
]

const vec = values => 'vec4(' + values.map(v => v.toFixed(6)).join(',') + ')'
export const learnedDetail = `${detailFeatures}
  float refineDetail(vec2 p, vec3 rgb, float a) {
    if (a <= .02 || a >= .98) return a;
    vec4 x, y;
    detailInputs(p, rgb, a, x, y);
    float correction = 0.;
    ${weights.map(row => `correction += ${row[9].toFixed(6)} * max(0.,
      dot(x, ${vec(row.slice(0, 4))}) + dot(y, ${vec(row.slice(4, 8))}) + (${row[8].toFixed(6)}));`).join('\n    ')}
    float bound = 1.2 * (a - .02) * (.98 - a);
    return clamp(a + bound * clamp(correction, -1., 1.), 0., 1.);
  }
`
