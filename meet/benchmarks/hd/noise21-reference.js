// Reference for the historical 0.8.0 filter comparisons. See d8b8004.
// Optional foreground color correction. Use only where the final compositing
// mask is fully opaque. The fullscreen triangle estimates grain on the GPU
// using 96 diagonal differences. Ramps cancel. Large edges count less.
// The vertex and fragment stages share the existing camera texture.
//
// In a noisy image, four bilinear lookups estimate the horizontal and vertical
// corrections. A brightness guide favors the quieter axis, while a separate
// full-color check protects saturated edges. Broad changes suppress brightness
// smoothing while still allowing small color repairs. No prior frame is read.
// Thresholds are in 8-bit code values, with squared terms divided by 255².
// See benchmarks/hd/noise21.md for the paired sweep and integration checks.

export const noiseWGSL = {
  vertex: `
    struct Field {
      @builtin(position) pos: vec4f,
      @location(0) @interpolate(flat) grain: f32
    }
    fn maximum(c: vec3f) -> f32 {
      return max(c.r, max(c.g, c.b));
    }
    fn disturbance() -> f32 {
      let size = textureDimensions(camera);
      if (min(size.x, size.y) < 720u) { return 0.; }
      var total = 0.;
      for (var i = 0u; i < 96u; i++) {
        let cell = vec2u(19u, 7u)*i % vec2u(96u);
        let p = (size * (100u + 8u*cell)) / 960u;
        let a = textureLoad(camera, p, 0).rgb;
        let b = textureLoad(camera, p+vec2u(2, 0), 0).rgb;
        let c = textureLoad(camera, p+vec2u(0, 2), 0).rgb;
        let d = textureLoad(camera, p+vec2u(2, 2), 0).rgb;
        let signal = maximum(abs((a+d)-(b+c)));
        let span = maximum(max(abs(a-d), abs(b-c)));
        total += smoothstep(6./255., 22./255., signal) * (1.-smoothstep(28./255., 70./255., span));
      }
      return smoothstep(.18, .52, total/96.);
    }
    @vertex fn vs(@builtin(vertex_index) i: u32) -> Field {
      let pos = vec4f(select(-1., 3., i==1), select(-1., 3., i==2), 0., 1.);
      return Field(pos, disturbance());
    }`,
  fragment: `
    fn cleanCamera(rgb: vec3f, uv: vec2f, grain: f32) -> vec3f {
      if (grain <= 0.) { return rgb; }
      let d = 1.625/vec2f(textureDimensions(camera));
      let u = vec2f(d.x, 0.);
      let v = vec2f(0., d.y);
      let a = textureSampleLevel(camera, linear, uv-u, 0.).rgb;
      let b = textureSampleLevel(camera, linear, uv+u, 0.).rgb;
      let c = textureSampleLevel(camera, linear, uv-v, 0.).rgb;
      let e = textureSampleLevel(camera, linear, uv+v, 0.).rgb;
      let x = .5*(a+b)-rgb;
      let y = .5*(c+e)-rgb;
      let guide = vec3f(.45, .95, .3);
      let delta = vec2f(dot(c-e, guide), dot(a-b, guide));
      let bend = vec2f(dot(y, guide), dot(x, guide));
      let turn = 170./65025. + delta*delta + 1.2*bend*bend;
      let w = turn*turn;
      let diff = mix(y, x, w.x/(w.x+w.y));
      let amount = grain*(1.-smoothstep(180./65025., 1400./65025., dot(diff, diff)));
      let tone = dot(diff, vec3f(.2126, .7152, .0722));
      let smoothTone = .79 * (1. - smoothstep(550./65025., 1500./65025., min(turn.x, turn.y)));
      return rgb + amount * (diff + (smoothTone - 1.) * tone);
    }`
}

export const noiseGLSL = {
  vertex: `
    out vec2 uv;
    uniform highp sampler2D source;
    flat out float grain;
    float maximum(vec3 c) {
      return max(c.r, max(c.g, c.b));
    }
    float disturbance() {
      ivec2 size = textureSize(source, 0);
      if (min(size.x, size.y) < 720) return 0.;
      float total = 0.;
      for (int i = 0; i < 96; i++) {
        ivec2 cell = ivec2(19, 7)*i % 96;
        ivec2 p = (size * (100+8*cell))/960;
        vec3 a = texelFetch(source, p, 0).rgb;
        vec3 b = texelFetch(source, p+ivec2(2, 0), 0).rgb;
        vec3 c = texelFetch(source, p+ivec2(0, 2), 0).rgb;
        vec3 d = texelFetch(source, p+ivec2(2, 2), 0).rgb;
        float signal = maximum(abs((a+d)-(b+c)));
        float span = maximum(max(abs(a-d), abs(b-c)));
        total += smoothstep(6./255., 22./255., signal) * (1.-smoothstep(28./255., 70./255., span));
      }
      return smoothstep(.18, .52, total/96.);
    }
    void main() {
      uv = vec2(gl_VertexID == 1 ? 2. : 0., gl_VertexID == 2 ? 2. : 0.);
      gl_Position = vec4(2.*uv-1., 0., 1.);
      grain = disturbance();
    }`,
  fragment: `
    flat in float grain;
    vec3 cleanCamera(vec3 rgb, vec2 p) {
      if (grain <= 0.) return rgb;
      vec2 d = 1.625/vec2(textureSize(source, 0));
      vec2 u = vec2(d.x, 0.);
      vec2 v = vec2(0., d.y);
      vec3 a = textureLod(source, p-u, 0.).rgb;
      vec3 b = textureLod(source, p+u, 0.).rgb;
      vec3 c = textureLod(source, p-v, 0.).rgb;
      vec3 e = textureLod(source, p+v, 0.).rgb;
      vec3 x = .5*(a+b)-rgb;
      vec3 y = .5*(c+e)-rgb;
      vec3 guide = vec3(.45, .95, .3);
      vec2 delta = vec2(dot(c-e, guide), dot(a-b, guide));
      vec2 bend = vec2(dot(y, guide), dot(x, guide));
      vec2 turn = 170./65025. + delta*delta + 1.2*bend*bend;
      vec2 w = turn*turn;
      vec3 diff = mix(y, x, w.x/(w.x+w.y));
      float amount = grain*(1.-smoothstep(180./65025., 1400./65025., dot(diff, diff)));
      float tone = dot(diff, vec3(.2126, .7152, .0722));
      float smoothTone = .79 * (1. - smoothstep(550./65025., 1500./65025., min(turn.x, turn.y)));
      return rgb + amount * (diff + (smoothTone - 1.) * tone);
    }`
}
