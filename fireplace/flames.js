// The simulation lives in hearth space, independent of display resolution
// and zoom. Three scalar fields pass behind, between and in front of the logs.
// Each uses a different section of a periodic turbulent velocity field.
export const vertex = `
out vec2 uv;
void main() {
  uv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(uv * 2. - 1., 0., 1.);
}`

export const shared = `
precision highp float;
uniform vec4 env; // time, fire, coals, air
uniform vec4 lens; // width, height, x and y of the lower left
uniform vec3 light;
uniform sampler2D field;
uniform sampler2D turbulence;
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
`

export const advect = `
in vec2 uv;
out vec4 result;
uniform float dt;
uniform vec4 source[7]; // center x, y, slope, strength

vec2 wind(vec2 p, vec2 offset) {
  vec2 q = p - vec2(0., t * .57);
  vec4 eddies = noise4(.52 * q + offset + vec2(.04 * t, 0.)) - .5;
  vec2 roll = noise4(1.12 * (q + eddies.xy * .054) + offset + vec2(-.061 * t, -.14 * t)).xy - .5;
  vec2 flow = eddies.xy * .92 + roll * .69 + eddies.zw * .28;
  if (detail > 0) flow += .22 * (noise4(q * 3.2 + vec2(.17*t,.33*t) + offset).xy - .5);
  float h = smoothstep(.13, .67, p.y);
  // Inward entrainment increases with height. Hot gas accelerates upwards.
  return vec2(flow.x * (.55 + .85 * h) - p.x * (.26 + h * .64),
              .33 + .26 * air + .19 * power + flow.y * 1.25 + .12 * h);
}

float feed(vec2 p, vec4 s, float width, float seed) {
  vec2 d = p - s.xy;
  vec2 r = vec2(d.x, d.y - d.x * s.z);
  vec4 gas = noise4(vec2(.87 * p.x + seed, t * .092 + seed));
  float jet = .48 + .64 * gas.x + .34 * (gas.z - .5);
  float ridge = 1. - smoothstep(.08, 1., sq(r.x / width) + sq((r.y + .023 * (gas.y - .5)) / .046));
  return ridge * jet * s.w;
}

void main() {
  vec2 p = vec2((uv.x - .5) * 1.6, uv.y);
  vec2 v1 = wind(p, vec2(.2, .6));
  vec2 v2 = wind(p, vec2(.73, .18));
  vec2 v3 = wind(p, vec2(.42, .02));
  vec4 rear = textureLod(field, toUV(p - dt * v1), 0.);
  vec4 middle = textureLod(field, toUV(p - dt * v2), 0.);
  vec4 front = textureLod(field, toUV(p - dt * v3), 0.);
  vec3 body = vec3(rear.r, middle.g, front.b);
  vec4 eddies = noise4(1.45 * p + vec2(.03, -.91) * t);
  // Linear heat loss plus rapid cooling where fuel has mixed with air.
  float fade = 1.34 / (.46 + .75 * power);
  body -= dt * (fade * vec3(.77, 1.2, 1.86) + (eddies.xyz - .5) * 1.1
    + .8 * (1. - smoothstep(vec3(.0), vec3(.2), body)));
  vec3 fuel = vec3(0.);
  fuel.x = max(feed(p, source[0], .34, .03), feed(p, source[1], .31, .57));
  fuel.y = max(feed(p, source[2], .33, .17), feed(p, source[3], .32, .34));
  fuel.z = max(feed(p, source[4], .31, .06), feed(p, source[5], .29, .21));
  fuel.z = max(fuel.z, feed(p, source[6], .28, .83));
  vec3 jets = noise4(vec2(p.x * 1.64, t * .16 - p.y * .23)).xyz;
  fuel *= (.76 + .35 * power) * smoothstep(vec3(.25), vec3(.66), jets);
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
