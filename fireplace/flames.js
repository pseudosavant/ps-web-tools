// The simulation lives in hearth space, independent of display resolution
// and zoom. Three scalar fields pass behind, between and in front of the logs.
// Each uses a different section of a periodic turbulent velocity field.
export const vertex = `
out vec2 uv;
void main() {
  uv = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  // Only the room uses depth testing on this full-screen triangle.
  gl_Position = vec4(uv * 2. - 1., .999, 1.);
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
uniform sampler2D flowField;
uniform sampler2D thermal;
uniform vec4 source[7]; // center x, y, slope, strength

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
  return vec2(flow.x * (.64 + .27 * h) - p.x * (.16 + h * .52),
              max(.18, .33 + .26 * air + .19 * power + flow.y * .76 + .12 * h));
}

float feed(vec2 p, vec4 s, float width, float seed, int index) {
  vec2 d = p - s.xy;
  vec2 r = vec2(d.x, d.y - d.x * s.z);
  if (abs(r.y) > .068 || abs(r.x) > width || s.w < .001) return 0.;
  vec4 gas = noise4(vec2(.87 * p.x + seed, t * .092 + seed));
  float jet = .53 + .51 * gas.x + .24 * (gas.z - .5);
  float ridge = 1. - smoothstep(.08, 1., sq(r.x / width) + sq((r.y + .068 * (gas.y - .5)) / .028));
  // Vapour comes off the hotter parts of each split. The source follows
  // its local heat and exposure as a neighbouring billet collapses.
  if (index >= 0) {
    float u = sat(.5 + .5 * r.x / width);
    float v = .67 + .18 * (gas.g - .5);
    vec4 skin = textureLod(thermal,vec2((.5+47.*u)/48.,(16.*float(index)+.5+15.*v)/112.),0.);
    jet *= .56 + .39 * skin.r + .23 * skin.a + .15 * (skin.r - skin.b);
  }
  return ridge * jet * s.w;
}

void main() {
  vec2 p = vec2((uv.x - .5) * 1.6, uv.y);
  vec2 v1 = wind(p, vec2(.2, .6));
  vec2 v2 = wind(p, vec2(.73, .18));
  vec2 v3 = wind(p, vec2(.42, .02));
  if (detail > 0) {
    vec2 plume = textureLod(flowField,uv,0.).rg - 128./255.;
    vec2 lift = vec2(1.83,1.24) * plume;
    v1 = v1 * vec2(.88,.84) + lift;
    v2 = v2 * vec2(.89,.83) + lift * .91;
    v3 = v3 * vec2(.91,.84) + lift * .74;
  }
  vec4 rear = textureLod(field, toUV(p - dt * v1), 0.);
  vec4 middle = textureLod(field, toUV(p - dt * v2), 0.);
  vec4 front = textureLod(field, toUV(p - dt * v3), 0.);
  vec3 body = vec3(rear.r, middle.g, front.b);
  vec4 eddies = noise4(1.45 * p + vec2(.03, -.91) * t);
  // Linear heat loss plus rapid cooling where fuel has mixed with air.
  float fade = 1.25 / (.46 + .75 * power);
  body -= dt * (fade * vec3(.91, 1.12, 1.46) + (eddies.xyz - .5) * 1.1
    + .8 * (1. - smoothstep(vec3(.0), vec3(.2), body)));
  vec3 fuel = vec3(0.);
  fuel.x = max(feed(p, source[0], .34, .03,0), feed(p, source[1], .31, .57,1));
  fuel.y = max(feed(p, source[2], .33, .17,2), feed(p, source[3], .32, .34,3));
  fuel.z = max(feed(p, source[4], .28, .06,4), feed(p, source[5], .29, .21,5));
  fuel.z = max(fuel.z, feed(p, source[6], .28, .83,6));
  if (detail > 0) {
    // The nearer end of either lower split also releases gas into the
    // draft on the camera side of the stack.
    fuel.z = max(fuel.z,.91*max(feed(p,source[2],.226,.93,2),feed(p,source[3],.302,.83,3)));
  }
  // Hot gases from the other billets still reach the chimney when one
  // side of the rear layer has burned out.
  float gap = 1. - smoothstep(.05,.85,min(source[0].w,source[1].w));
  if (gap > 0.) {
    float live = max(max(source[2].w,source[3].w),max(source[4].w,max(source[5].w,source[6].w)));
    float center = gap * min(1.04,max(.92 * max(source[0].w,source[1].w),1.16 * live));
    fuel.x = max(fuel.x,feed(p,vec4(.0,.306,.015,center),.235,.42,-1));
  }
  vec3 jets = noise4(vec2(p.x * 1.35, t * .21 - p.y * .54)).xyz;
  vec3 veins = noise4(vec2(p.x * 4.5 + .14 * p.y, t * .31 - p.y * .9)).xyz;
  jets = jets * .55 + veins * .45;
  fuel *= vec3(.97, .94, 1.08) * (.75 + .42 * power) * smoothstep(vec3(.27), vec3(.705), jets);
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
