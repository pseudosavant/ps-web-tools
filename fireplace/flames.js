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
uniform sampler2D field;
uniform sampler2D turbulence;
uniform sampler2D emitters;
uniform int detail;
uniform bool openSky;
#define t env.x
#define power env.y
#define coals env.z
#define air env.w
float sat(float x) { return clamp(x, 0., 1.); }
float sq(float x) { return x*x; }
// In the clearing, spread the upper cells out to 1.64 hearth heights.
// The spacing and its first derivative join continuously at .60.
// Backtrace in physical space, then invert the curve for texture reads.
float gasHeight(float row) {
  return openSky ? row+4.*sq(max(0.,row-.6)) : row;
}
float gasRow(float height) {
  if (!openSky || height<=.6) return height;
  return .475+.125*sqrt(1.+16.*(height-.6));
}
vec2 toUV(vec2 p) { return vec2(p.x * .625 + .5, gasRow(p.y)); }
vec2 view(vec2 st) { return st * lens.xy + lens.zw; }
vec4 noise4(vec2 p) { return textureLod(turbulence, p, 0.); }

// The thermal map has 48 columns. Once the wood breaks, the column
// past the cut belongs to the other piece, even if the two still touch.
float timberColumn(float u,float cut,bool second) {
  float last = floor(47.*cut);
  float x = 47.*sat(u);
  return second ? max(x,last+1.) : min(x,last);
}

float draftScale() { return .69+.31*smoothstep(0.,.05,air); }
float draftSpeed() { return (.465+.29*air+.125*power)*draftScale(); }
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
uniform sampler2D freshGas;
uniform sampler2D activity;
uniform sampler2D projectedWind;
uniform sampler2D travel;

// The curl of a scalar field turns in on itself without compressing
// the plume into solid blocks or pulling it apart at the lattice lines.
uniform sampler2D vortices;
vec2 whirl(vec2 p) {
  return textureLod(vortices,p,0.).xy - .5;
}

vec2 fineWind(vec2 p, vec2 offset, float spin) {
  vec2 q = vec2(1.47*p.x,1.09*p.y-.72*t);
  vec2 roll = whirl(q + offset + vec2(.023*t,0.));
  vec2 flow = roll*(.37+.56*spin);
  if (detail > 0) flow += (.24+.61*spin)*whirl(2.39*(q+.03*roll)+offset+vec2(-.055*t,.077*t));
  if (detail > 1) flow += (.055+.24*spin)*whirl(4.8*q + vec2(.04*t,-.18*t) + offset);
  return flow*vec2(.81,.63);
}

void main() {
  vec2 p = vec2((uv.x - .5) * 1.6, gasHeight(uv.y));
  // Keep the smallest rolls near the vortices that produced them.
  // Each layer inherits the spin at its own depth in the plume.
  vec4 layer = textureLod(activity,uv,0.);
  vec3 spin = smoothstep(vec3(.276),vec3(.498),layer.rgb);
  vec2 v1 = fineWind(p, vec2(.2, .6),spin.x);
  vec2 v2 = fineWind(p, vec2(.73, .18),spin.y);
  vec2 v3 = fineWind(p, vec2(.42, .02),spin.z);
  vec4 source = textureLod(freshGas,uv,0.);
  vec4 velocity = 2.*(textureLod(projectedWind,uv,0.)-128./255.);
  vec2 nearFlow = 2.*(vec2(layer.a,source.a)-128./255.);
  vec2 draft = vec2(0.,draftSpeed());
  v1 += draft + velocity.xy;
  v2 += draft + velocity.zw;
  v3 += draft + nearFlow;
  vec4 rear = textureLod(field, toUV(p - dt * v1), 0.);
  vec4 middle = textureLod(field, toUV(p - dt * v2), 0.);
  vec4 front = textureLod(field, toUV(p - dt * v3), 0.);
  vec3 body = vec3(rear.r, middle.g, front.b);
  vec4 passage = textureLod(travel,uv,0.);
  // The other channels of each upstream tap contain the neighboring
  // layers at the same point. Backtrack by the axial velocity in layers
  // per step. Clamp to the outer layers at the edges of the volume.
  vec3 travelZ = 6.*dt*(passage.rgb-128./255.);
  vec3 behind = vec3(body.r,middle.r,front.g);
  vec3 ahead = vec3(rear.g,middle.b,body.b);
  body += max(travelZ,0.)*(behind-body) + max(-travelZ,0.)*(ahead-body);
  vec4 eddies = noise4(1.45 * p + vec2(.03, -.91) * t);
  // Linear heat loss plus rapid cooling where fuel has mixed with air.
  float fade = 1.25 / (.46 + .75 * power);
  vec3 losses = fade*vec3(.91,1.12,1.24)*(1.1+.18*spin);
  body -= dt * (losses + (eddies.xyz - .5) * 1.1
    + .8 * (1. - smoothstep(vec3(.0), vec3(.2), body)));
  // Match the gas jets on both sides of every fracture. A cool gap
  // between two separated pieces can no longer ignite a tracer.
  vec3 fuel = source.rgb;
  // During startup or a long frame a tracer can jump over a thin jet.
  // Include the halfway point along the shared updraft to keep the
  // flame continuous without running a second advection pass.
  if (dt > .019) {
    vec3 mid = textureLod(freshGas,toUV(p-vec2(0.,.5*dt*draftSpeed())),0.).rgb;
    fuel = mix(fuel, max(fuel,mid), smoothstep(.019,.025,dt));
  }
  vec3 jets = noise4(vec2(p.x * 1.35, t * .21 - p.y * .54)).xyz;
  vec3 veins = noise4(vec2(p.x * 4.5 + .14 * p.y, t * .31 - p.y * .9)).xyz;
  jets = jets * .55 + veins * .45;
  fuel *= vec3(1.22,.91,.83) * (.19+.85*smoothstep(vec3(.27),vec3(.705),jets));
  body = max(body, fuel);
  // Smoke is a longer lived tracer that gathers above cooling flames.
  float layerZ = passage.a*3.-.5;
  // Blend velocities before advection. Blending three resampled trails
  // instead would blur thin wisps every time the wind changes.
  vec2 velocityAtSmoke = mix(mix(v1,v2,sat(layerZ)),v3,sat(layerZ-1.));
  float trail = textureLod(field,toUV(p-dt*velocityAtSmoke),0.).a;
  float smoke = trail - dt * .44;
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
  const out = new Uint8Array(data.length / 2)
  const at = (x,y) => data[(((y & 255) << 8) + (x & 255)) * 4]
  for (let y = 0; y < 256; y++) {
    for (let x = 0; x < 256; x++) {
      const k = (y * 256 + x) * 2
      out[k] = Math.min(255,Math.max(0,128 + 1.51 * (at(x,y+4) - at(x,y-4))))
      out[k+1] = Math.min(255,Math.max(0,128 - 1.51 * (at(x+4,y) - at(x-4,y))))
    }
  }
  return out
}
