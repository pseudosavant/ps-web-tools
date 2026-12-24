// The fullscreen vertices estimate brightness and color noise at
// 96 sites. Small diagonal differences cancel smooth ramps. A third of
// the sites span eight pixels to catch broader color patches. Fixed offsets
// avoid lining every sample up with the same chroma or codec block.
//
// Each vertex passes inverse variances to the whole triangle. This
// keeps thresholds constant and avoids dividing by them for every pixel.
// Both renderers smooth brightness along the quieter axis. Color uses a
// wider neighborhood with separate checks for saturation and hard edges.
// With a background effect only opaque foreground pixels reach this code.
// The difference in curvature protects thin lines. In smooth areas the
// wider samples also reduce brightness noise without extra texture reads.
// See benchmarks/hd/STUDY27.md for the motion and playback comparisons.

export const noiseWGSL = {
  vertex: `
    struct Field {
      @builtin(position) pos: vec4f,
      @location(0) @interpolate(flat) grain: vec4f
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
      let noise = disturbance();
      let gate = smoothstep(vec2f(1.35, 1.6)/255., vec2f(3.3, 2.8)/255., noise);
      let sigma = max(vec2f(1.8, 2.)/255., noise*vec2f(.77, 1.));
      return Field(pos, vec4f(gate, 1./(sigma*sigma)));
    }`,
  fragment: `
    fn cleanCamera(rgb: vec3f, uv: vec2f, grain: vec4f) -> vec3f {
      let gate = grain.xy;
      if (max(gate.x, gate.y) <= 0.) { return rgb; }
      let pixel = 1./vec2f(textureDimensions(camera));
      let d = 1.5*pixel;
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
      let turn = (.45*delta*delta + .72*bend*bend)*grain.z;
      let normalized = turn + vec2f(1.1);
      let w = normalized*normalized;
      let axisY = w.x/(w.x+w.y);
      let strength = .81*(1.-smoothstep(1.7, 6., min(turn.x, turn.y)));
      let dy = mix(bend.x, bend.y, axisY)*strength;
      let base = rgb + vec3f(dy*gate.x);
      if (gate.y <= 0.) { return base; }
      let p1 = 2.5*pixel;
      let p2 = vec2f(2.5, -2.5)*pixel;
      let f = textureSampleLevel(camera, linear, uv-p1, 0.).rgb;
      let g = textureSampleLevel(camera, linear, uv+p1, 0.).rgb;
      let h = textureSampleLevel(camera, linear, uv-p2, 0.).rgb;
      let i = textureSampleLevel(camera, linear, uv+p2, 0.).rgb;
      let offset = mix(.25*(f+g+h+i)-rgb, .5*(x+y), .25);
      let wideLuma = dot(offset, guide);
      let chroma = offset - vec3f(wideLuma);
      let curvature = wideLuma - .5*(bend.x+bend.y);
      let energy = max(max(turn.x, turn.y), 1.15*curvature*curvature*grain.z);
      let line = bend.x-bend.y;
      let detail = line*line*grain.z;
      let guarded = max(energy, 3.8*detail);
      let flatness = 1.-smoothstep(1.35, 5.2, guarded);
      let accent = .32*smoothstep(.6, 2.1, detail);
      let outY = mix(dy*(1.-accent), .92*wideLuma, .58*flatness);
      let weight = 1.-smoothstep(6., 25., dot(chroma, chroma)*grain.w);
      let edge = 1.-smoothstep(8., 40., max(turn.x, turn.y));
      return rgb + vec3f(outY*gate.x) + chroma*edge*weight*gate.y*.94;
    }`,
}

export const noiseGLSL = {
  vertex: `
    out vec2 uv;
    uniform highp sampler2D source;
    flat out vec4 grain;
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
      vec2 noise = disturbance();
      vec2 gate = smoothstep(vec2(1.35, 1.6)/255., vec2(3.3, 2.8)/255., noise);
      vec2 sigma = max(vec2(1.8, 2.)/255., noise*vec2(.77, 1.));
      grain = vec4(gate, 1./(sigma*sigma));
    }`,
  fragment: `
    flat in vec4 grain;
    vec3 cleanCamera(vec3 rgb, vec2 p) {
      vec2 gate = grain.xy;
      if (max(gate.x, gate.y) <= 0.) { return rgb; }
      vec2 pixel = 1./vec2(textureSize(source, 0));
      vec2 d = 1.5*pixel;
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
      vec2 turn = (.45*delta*delta + .72*bend*bend)*grain.z;
      vec2 normalized = turn + vec2(1.1);
      vec2 w = normalized*normalized;
      float axisY = w.x/(w.x+w.y);
      float strength = .81*(1.-smoothstep(1.7, 6., min(turn.x, turn.y)));
      float dy = mix(bend.x, bend.y, axisY)*strength;
      vec3 base = rgb + vec3(dy*gate.x);
      if (gate.y <= 0.) { return base; }
      vec2 p1 = 2.5*pixel;
      vec2 p2 = vec2(2.5, -2.5)*pixel;
      vec3 f = textureLod(source, p-p1, 0.).rgb;
      vec3 g = textureLod(source, p+p1, 0.).rgb;
      vec3 h = textureLod(source, p-p2, 0.).rgb;
      vec3 i = textureLod(source, p+p2, 0.).rgb;
      vec3 offset = mix(.25*(f+g+h+i)-rgb, .5*(x+y), .25);
      float wideLuma = dot(offset, guide);
      vec3 chroma = offset - vec3(wideLuma);
      float curvature = wideLuma - .5*(bend.x+bend.y);
      float energy = max(max(turn.x, turn.y), 1.15*curvature*curvature*grain.z);
      float line = bend.x-bend.y;
      float detail = line*line*grain.z;
      float guarded = max(energy, 3.8*detail);
      float flatness = 1.-smoothstep(1.35, 5.2, guarded);
      float accent = .32*smoothstep(.6, 2.1, detail);
      float outY = mix(dy*(1.-accent), .92*wideLuma, .58*flatness);
      float weight = 1.-smoothstep(6., 25., dot(chroma, chroma)*grain.w);
      float edge = 1.-smoothstep(8., 40., max(turn.x, turn.y));
      return rgb + vec3(outY*gate.x) + chroma*edge*weight*gate.y*.94;
    }`
}
