// The three fullscreen vertices estimate brightness and color noise at
// 96 sites. Small diagonal differences cancel smooth ramps. A third of
// the sites span eight pixels to catch broader color patches. Fixed offsets
// avoid lining every sample up with the same chroma or codec block.
//
// Both renderers smooth brightness along the quieter axis. Color uses a
// wider neighborhood with separate checks for saturation and hard edges.
// With a background effect only opaque foreground pixels reach this code.
// See benchmarks/hd/STUDY27.md for the motion and playback comparisons.

export const noiseWGSL = {
  vertex: `
    struct Field {
      @builtin(position) pos: vec4f,
      @location(0) @interpolate(flat) grain: vec2f
    }
    fn disturbance() -> vec2f {
      let size = textureDimensions(camera);
      if (min(size.x, size.y) < 720u) { return vec2f(0.); }
      var total = vec4f(0.);
      for (var i = 0u; i < 96u; i++) {
        let cell = vec2u(19u, 7u)*i % vec2u(96u);
        let p = size * (100u + 8u*cell) / 960u + (vec2u(5u, 3u)*i % 8u);
        let wide = i % 3u == 0u;
        let stepSize = select(2u, 8u, wide);
        let nearWeight = select(1., 0., wide);
        let a = textureLoad(camera, p, 0).rgb;
        let b = textureLoad(camera, p+vec2u(stepSize, 0), 0).rgb;
        let c = textureLoad(camera, p+vec2u(0, stepSize), 0).rgb;
        let d = textureLoad(camera, p+vec2u(stepSize, stepSize), 0).rgb;
        let delta = (a+d)-(b+c);
        let gray = dot(delta, vec3f(.299, .587, .114));
        let chroma = .5*(abs(delta.r-gray)+abs(delta.b-gray));
        let span = max(abs(a-d), abs(b-c));
        let edge = max(span.r, max(span.g, span.b));
        let weight = 1.-smoothstep(24./255., 68./255., edge);
        total += vec4f(nearWeight*min(abs(gray), 20./255.), min(chroma, 32./255.), nearWeight, 1.)*weight;
      }
      return total.xy / max(total.zw, vec2f(21., 34.));
    }
    @vertex fn vs(@builtin(vertex_index) i: u32) -> Field {
      let pos = vec4f(select(-1., 3., i==1), select(-1., 3., i==2), 0., 1.);
      return Field(pos, disturbance());
    }`,
  fragment: `
    fn cleanCamera(rgb: vec3f, uv: vec2f, grain: vec2f) -> vec4f {
      let gate = smoothstep(vec2f(1.35, 1.6)/255., vec2f(3.3, 2.8)/255., grain);
      if (max(gate.x, gate.y) <= 0.) { return vec4f(rgb, 0.); }
      let sigma = max(vec2f(1.8, 2.)/255., grain*vec2f(.77, 1.));
      let d = 1.5/vec2f(textureDimensions(camera));
      let u = vec2f(d.x, 0.);
      let v = vec2f(0., d.y);
      let a = textureSampleLevel(camera, linear, uv-u, 0.).rgb;
      let b = textureSampleLevel(camera, linear, uv+u, 0.).rgb;
      let c = textureSampleLevel(camera, linear, uv-v, 0.).rgb;
      let e = textureSampleLevel(camera, linear, uv+v, 0.).rgb;
      let guide = vec3f(.299, .587, .114);
      let x = .5*(a+b)-rgb;
      let y = .5*(c+e)-rgb;
      let delta = vec2f(dot(a-b, guide), dot(c-e, guide));
      let bend = vec2f(dot(x, guide), dot(y, guide));
      let turn = .45*delta*delta + .72*bend*bend;
      let variance = sigma.x*sigma.x;
      let normalized = turn + vec2f(1.1*variance);
      let w = normalized*normalized;
      let axisY = w.x/(w.x+w.y);
      let strength = .81*(1.-smoothstep(1.7*variance, 6.*variance, min(turn.x, turn.y)));
      let dy = mix(bend.x, bend.y, axisY)*strength;
      let base = rgb + vec3f(dy*gate.x);
      let key = max(.004, dot(.25*(a+b+c+e), guide));
      if (gate.y <= 0.) { return vec4f(base, key); }
      let p1 = (u+v)*1.6666667;
      let p2 = (u-v)*1.6666667;
      let f = textureSampleLevel(camera, linear, uv-p1, 0.).rgb;
      let g = textureSampleLevel(camera, linear, uv+p1, 0.).rgb;
      let h = textureSampleLevel(camera, linear, uv-p2, 0.).rgb;
      let i = textureSampleLevel(camera, linear, uv+p2, 0.).rgb;
      let offset = mix(.25*(f+g+h+i)-rgb, .5*(x+y), .25);
      let chroma = offset - vec3f(dot(offset, guide));
      let varC = sigma.y*sigma.y;
      let weight = 1.-smoothstep(6.*varC, 25.*varC, dot(chroma, chroma));
      let edge = 1.-smoothstep(8.*variance, 40.*variance, max(turn.x, turn.y));
      let resultColor = base + chroma*edge*weight*gate.y*.94;
      return vec4f(resultColor, key);
    }`,
  // Only the standalone desktop filter can receive a previous sample.
  // Alpha holds the local mean luma. Zero means no usable observation.
  temporal: `
    @group(0) @binding(3) var prior: texture_2d<f32>;
    struct Filtered {
      @location(0) display: vec4f,
      @location(1) history: vec4f
    }
    fn stabilize(now: vec3f, estimate: vec4f, old: vec4f, grain: vec2f) -> vec3f {
      if (old.a == 0.) { return estimate.rgb; }
      let luma = vec3f(.299, .587, .114);
      let center = estimate.rgb - old.rgb;
      let dy = dot(center, luma);
      let colorChange = center - dy;
      let surrounding = estimate.a - old.a;
      let detail = dot(estimate.rgb, luma) - estimate.a;
      let scale = max(vec2f(1.35, 1.8)/255., grain*vec2f(.63, 1.28));
      let variance = scale*scale;
      let difference = max(dy*dy/variance.x, .25*dot(colorChange, colorChange)/variance.y);
      let shift = max(.33*difference, surrounding*surrounding/(.215*variance.x));
      let stable = 1.-smoothstep(.65, 2.5, max(shift, detail*detail/(2.2*variance.x)));
      // Favor this frame at edges. Restore some original texture in a
      // stable patch where time averaging can suppress the remaining noise.
      let current = mix(estimate.rgb, now, .45*stable);
      let change = old.rgb-current;
      let gate = smoothstep(vec2f(1.2, 1.6)/255., vec2f(3.4, 3.)/255., grain);
      return current + .66*stable*(gate.y*change + (gate.x-gate.y)*dot(change, luma));
    }`
}

export const noiseGLSL = {
  vertex: `
    out vec2 uv;
    uniform highp sampler2D source;
    flat out vec2 grain;
    vec2 disturbance() {
      ivec2 size = textureSize(source, 0);
      if (min(size.x, size.y) < 720) { return vec2(0.); }
      vec4 total = vec4(0.);
      for (int i = 0; i < 96; i++) {
        ivec2 cell = ivec2(19, 7)*i % 96;
        ivec2 p = size * (100 + 8*cell) / 960 + (ivec2(5, 3)*i % 8);
        bool wide = i % 3 == 0;
        int stepSize = wide ? 8 : 2;
        float nearWeight = wide ? 0. : 1.;
        vec3 a = texelFetch(source, p, 0).rgb;
        vec3 b = texelFetch(source, p+ivec2(stepSize, 0), 0).rgb;
        vec3 c = texelFetch(source, p+ivec2(0, stepSize), 0).rgb;
        vec3 d = texelFetch(source, p+ivec2(stepSize, stepSize), 0).rgb;
        vec3 delta = (a+d)-(b+c);
        float gray = dot(delta, vec3(.299, .587, .114));
        float chroma = .5*(abs(delta.r-gray)+abs(delta.b-gray));
        vec3 span = max(abs(a-d), abs(b-c));
        float edge = max(span.r, max(span.g, span.b));
        float weight = 1.-smoothstep(24./255., 68./255., edge);
        total += vec4(nearWeight*min(abs(gray), 20./255.), min(chroma, 32./255.), nearWeight, 1.)*weight;
      }
      return total.xy / max(total.zw, vec2(21., 34.));
    }
    void main() {
      uv = vec2(gl_VertexID == 1 ? 2. : 0., gl_VertexID == 2 ? 2. : 0.);
      gl_Position = vec4(2.*uv-1., 0., 1.);
      grain = disturbance();
    }`,
  fragment: `
    flat in vec2 grain;
    vec3 cleanCamera(vec3 rgb, vec2 p) {
      vec2 gate = smoothstep(vec2(1.35, 1.6)/255., vec2(3.3, 2.8)/255., grain);
      if (max(gate.x, gate.y) <= 0.) { return rgb; }
      vec2 sigma = max(vec2(1.8, 2.)/255., grain*vec2(.77, 1.));
      vec2 d = 1.5/vec2(textureSize(source, 0));
      vec2 u = vec2(d.x, 0.);
      vec2 v = vec2(0., d.y);
      vec3 a = textureLod(source, p-u, 0.).rgb;
      vec3 b = textureLod(source, p+u, 0.).rgb;
      vec3 c = textureLod(source, p-v, 0.).rgb;
      vec3 e = textureLod(source, p+v, 0.).rgb;
      vec3 guide = vec3(.299, .587, .114);
      vec3 x = .5*(a+b)-rgb;
      vec3 y = .5*(c+e)-rgb;
      vec2 delta = vec2(dot(a-b, guide), dot(c-e, guide));
      vec2 bend = vec2(dot(x, guide), dot(y, guide));
      vec2 turn = .45*delta*delta + .72*bend*bend;
      float variance = sigma.x*sigma.x;
      vec2 normalized = turn + vec2(1.1*variance);
      vec2 w = normalized*normalized;
      float axisY = w.x/(w.x+w.y);
      float strength = .81*(1.-smoothstep(1.7*variance, 6.*variance, min(turn.x, turn.y)));
      float dy = mix(bend.x, bend.y, axisY)*strength;
      vec3 base = rgb + vec3(dy*gate.x);
      if (gate.y <= 0.) { return base; }
      vec2 p1 = (u+v)*1.6666667;
      vec2 p2 = (u-v)*1.6666667;
      vec3 f = textureLod(source, p-p1, 0.).rgb;
      vec3 g = textureLod(source, p+p1, 0.).rgb;
      vec3 h = textureLod(source, p-p2, 0.).rgb;
      vec3 i = textureLod(source, p+p2, 0.).rgb;
      vec3 offset = mix(.25*(f+g+h+i)-rgb, .5*(x+y), .25);
      vec3 chroma = offset - vec3(dot(offset, guide));
      float varC = sigma.y*sigma.y;
      float weight = 1.-smoothstep(6.*varC, 25.*varC, dot(chroma, chroma));
      float edge = 1.-smoothstep(8.*variance, 40.*variance, max(turn.x, turn.y));
      vec3 resultColor = base + chroma*edge*weight*gate.y*.94;
      return resultColor;
    }`
}
