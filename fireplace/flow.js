// Solve a common rising current on a coarse grid. Each depth layer still
// has its own fine vortices. Velocity is relative to the chimney draft.
// Pack velocity, pressure and divergence into four channels. The same
// shader also fits RGBA8 when half-float rendering is unavailable.
const common = `
in vec2 uv;
out vec4 result;
uniform sampler2D flowField;
const float zero = 128. / 255.;
vec4 flowAt(vec2 p) {
  return textureLod(flowField,p,0.) - zero;
}
`

export const accelerate = common + `
uniform float dt;
uniform vec4 logs[14];
void main() {
  vec4 prev = flowAt(uv);
  vec2 v = prev.rg * 2.;
  vec2 p = vec2(1.6*(uv.x-.5),uv.y);
  vec2 drift = v + vec2(-p.x * .22,.51 + .27 * air);
  vec2 origin = uv - drift * vec2(.625,1.) * dt;
  v = flowAt(origin).rg * 2.;
  // Heat from all three layers entrains the cooler air between tongues.
  // Warm air rises into the flue and leaves a rolling shear at the edges.
  vec3 heat = textureLod(field,uv,detail == 1 ? 2.2 : 2.5).rgb;
  float hot = smoothstep(.015,.69,dot(heat,vec3(.9,1.,.9)));
  float lift = 3.5 * hot - .52;
  vec2 force = vec2(-.26 * p.x * hot,lift);
  // Deflect the common draft along and around the moving pile. Only
  // obstruct part of the projected flow. Air can also pass behind a log.
  if (p.y < .8 && abs(p.x) < .7) {
    vec2 wake = vec2(0.);
    for (int i=0;i<14;i+=2) {
      float r = logs[i].w;
      if (r < .004) continue;
      vec2 a = (logs[i].xy - vec2(0.,.5)) / (1.-logs[i].z/3.1);
      vec2 b = (logs[i+1].xy - vec2(0.,.5)) / (1.-logs[i+1].z/3.1);
      vec2 edge = b-a;
      vec2 from = p - vec2(0.,.5) - a;
      float u = sat(dot(from,edge)/dot(edge,edge));
      vec2 radial = (from - u*edge) / r;
      float drag = 1. - smoothstep(.48,1.76,dot(radial,radial));
      float along = 1.25*edge.y + (u-.5)*.72;
      wake += drag * vec2(along + radial.x, -.48);
    }
    force += clamp(wake,vec2(-1.),vec2(1.)) * 1.63;
  }
  v = (v + dt * force) * exp(-dt * 3.2);
  v *= smoothstep(.05,.14,p.y) * (1. - smoothstep(.61,.79,abs(p.x)));
  result = zero + vec4(.5*v,prev.b*.81,0.);
}`

export const project = common + `
uniform int stage;
void main() {
  vec2 cell = 1. / vec2(textureSize(flowField,0));
  vec4 c = flowAt(uv);
  vec4 east = flowAt(uv + vec2(cell.x,0.));
  vec4 north = flowAt(uv + vec2(0.,cell.y));
  if (stage == 2) {
    // Subtract the forward pressure gradient. Its matching backward
    // divergence gives a five-point Laplacian without checkerboard modes.
    c.xy -= vec2(east.b - c.b,north.b - c.b) / 3.;
  } else {
    vec4 west = flowAt(uv - vec2(cell.x,0.));
    vec4 south = flowAt(uv - vec2(0.,cell.y));
    if (stage == 0) c.a = (c.x - west.x) + (c.y - south.y);
    // Scale pressure by three to retain small differences on an 8-bit
    // surface. Damped Jacobi sweeps suppress alternating rounding errors.
    float target = .25 * (east.b + west.b + north.b + south.b - 3.*c.a);
    c.b = mix(c.b,target,.75);
  }
  result = zero + c;
}`
