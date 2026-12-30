// A high-resolution tracer for fine folds behind, between and in front
// of the logs. Each tracer follows the wind at its local center of heat.
export const vertex = `
out vec2 uv;
void main() {
  uv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(uv * 2. - 1., 0., 1.);
}`

export const shared = `
precision highp float;
precision highp int;
uniform vec4 env; // time, fire, coals, air
uniform vec4 lens; // width, height, x and y of the lower left
uniform vec3 light;
uniform sampler2D field;
uniform sampler2D turbulence;
uniform sampler2D emitters;
uniform int detail;
#define t env.x
#define power env.y
#define coals env.z
#define air env.w
vec2 toUV(vec2 p) { return vec2(p.x * .625 + .5, p.y); }
vec2 view(vec2 st) { return st * lens.xy + lens.zw; }
vec4 noise4(vec2 p) { return textureLod(turbulence, p, 0.); }
float sat(float x) { return clamp(x, 0., 1.); }
float sq(float x) { return x*x; }
// Three area lights share the same center of emission across the room,
// firebox, grate and timber passes. The map never leaves the GPU.
vec4 firelight(int zone) {
  vec4 data = texelFetch(emitters,ivec2(zone,0),0);
  return vec4((float(zone)-1.)*.30 + (data.r-.5)*.38,
              .12 + .76*data.g, (data.b-.5)*.56, data.a*1.5);
}
`

export const advect = `
in vec2 uv;
out vec4 result;
uniform float dt;
uniform float swirl;
uniform sampler2D freshGas;
uniform sampler2D activity;
uniform sampler2D projectedWind;

// The curl of a scalar field turns in on itself without compressing
// the plume into solid blocks or pulling it apart at the lattice lines.
uniform sampler2D vortices;
vec2 whirl(vec2 p) {
  return textureLod(vortices,p,0.).xy - .5;
}

vec2 wind(vec2 p, vec2 offset) {
  vec2 q = vec2(p.x * 1.12,p.y * .79 - t * .50);
  q.x += .017 * sin(13. * p.y - swirl + offset.y * 13.) * (.45 + p.y);
  vec2 eddies = whirl(.52 * q + offset + vec2(.047 * t, 0.));
  vec2 roll = whirl(1.31 * (q + eddies * .026) + offset + vec2(-.061 * t, -.14 * t));
  // Lift the small eddies with the column so the edges fold without
  // boiling in place. A second, finer wake breaks up long straight jets.
  vec2 flow = eddies * 1.02 + roll * .81;
  if (detail > 0) flow += .43 * whirl((q + roll * .051) * 3.25 + vec2(.17*t,-.45*t) + offset);
  if (detail > 1) flow += .115 * whirl(6.3 * q + vec2(-.024*t,-.83*t) + offset);
  float h = smoothstep(.13, .67, p.y);
  // Inward entrainment increases with height. Hot gas accelerates upwards.
  return vec2(flow.x * (.59 + .24 * h) - p.x * (.16 + h * .52),
              max(.18, .36 + .26 * air + .21 * power + flow.y * .72 + .15 * h));
}

void main() {
  vec2 p = vec2((uv.x - .5) * 1.6, uv.y);
  vec2 v1 = wind(p, vec2(.2, .6));
  vec2 v2 = wind(p, vec2(.73, .18));
  vec2 v3 = wind(p, vec2(.42, .02));
  vec4 source = textureLod(freshGas,uv,0.);
  vec4 velocity = 2.*(textureLod(projectedWind,uv,0.)-128./255.);
  vec2 nearFlow = 2.*(vec2(textureLod(activity,uv,0.).a,source.a)-128./255.);
  v1 = v1 * vec2(.83,.81) + velocity.xy*vec2(1.22,.49);
  v2 = v2 * vec2(.83,.80) + velocity.zw*vec2(1.18,.48);
  v3 = v3 * vec2(.85,.81) + nearFlow*vec2(1.2,.47);
  vec4 rear = textureLod(field, toUV(p - dt * v1), 0.);
  vec4 middle = textureLod(field, toUV(p - dt * v2), 0.);
  vec4 front = textureLod(field, toUV(p - dt * v3), 0.);
  vec3 body = vec3(rear.r, middle.g, front.b);
  vec4 eddies = noise4(1.45 * p + vec2(.03, -.91) * t);
  // Linear heat loss plus rapid cooling where fuel has mixed with air.
  float fade = 1.25 / (.46 + .75 * power);
  body -= dt * (fade * vec3(.91, 1.12, 1.24) + (eddies.xyz - .5) * 1.1
    + .8 * (1. - smoothstep(vec3(.0), vec3(.2), body)));
  // Match the gas jets on both sides of every fracture. A cool gap
  // between two separated pieces can no longer ignite a tracer.
  vec3 fuel = source.rgb;
  vec3 jets = noise4(vec2(p.x * 1.35, t * .21 - p.y * .54)).xyz;
  vec3 veins = noise4(vec2(p.x * 4.5 + .14 * p.y, t * .31 - p.y * .9)).xyz;
  jets = jets * .55 + veins * .45;
  fuel *= vec3(1.22,.91,.83) * (.19+.85*smoothstep(vec3(.27),vec3(.705),jets));
  body = max(body, fuel);
  // Smoke is a longer lived tracer that gathers above cooling flames.
  float smoke = rear.a - dt * .44;
  smoke = max(smoke, dot(body, vec3(.68,.48,.19)) * eddies.y);
  result = vec4(body, smoke) * smoothstep(0.,.025,p.y);
}`

// Generate smooth multiscale random vectors once. Noise is periodic in both
// axes, so scrolling it never requires updating a texture from the CPU.
export function windTexture() {
  const size = 256
  const data = new Uint8Array(size * size * 4)
  for (let c = 0; c < 4; c++) {
    const f = c < 2 ? 8 : 32
    const grid = Float32Array.from({length: f * f}, () => Math.random())
    const get = (x,y) => grid[(y % f) * f + (x % f)]
    const ease = n => n*n*(3-2*n)
    for (let y = 0; y < size; y++) {
      const iy = Math.floor(y*f/size), b = ease(y*f/size - iy)
      for (let x = 0; x < size; x++) {
        const ix = Math.floor(x*f/size), a = ease(x*f/size - ix)
        const lo = get(ix, iy) * (1-a) + get(ix+1, iy) * a
        const hi = get(ix, iy+1) * (1-a) + get(ix+1, iy+1) * a
        data[(y * size + x)*4+c] = Math.round(255 * ((1-b)*lo + b*hi))
      }
    }
  }
  return data
}

export function curlTexture(data) {
  const out = new Uint8Array(data.length)
  const at = (x,y) => data[(((y & 255) << 8) + (x & 255)) * 4]
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      const k = (y * 256 + x) * 4
      out[k] = Math.min(255,Math.max(0,128 + 1.51 * (at(x,y+4) - at(x,y-4))))
      out[k+1] = Math.min(255,Math.max(0,128 - 1.51 * (at(x+4,y) - at(x-4,y))))
    }
  }
  return out
}
