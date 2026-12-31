import { vertex } from './flames.js'

// A fixed view of the opening plus a narrow strip of the surround.
// The border stays clear, so sampling beyond the map is safe at any zoom.
const width = 128, height = 80
const history = `
uniform highp sampler2DArray deposits;
const vec2 span = vec2(2.08,1.30);
const vec2 origin = vec2(.5,0.);
`

export const soot = history + `
float sootAt(vec2 p) {
  // Linear filtering preserves the value across low-byte carries.
  vec2 film = textureLod(deposits,vec3(p/span+origin,0.),0.).rg;
  return dot(film,vec2(256.,1.)/257.);
}`

const accumulate = history + `
in vec2 uv;
out vec4 result;
uniform highp sampler3D gases;
uniform vec4 plate;
uniform float opening;
uniform float arch;
uniform float burnStep;
uniform float exposure;
uniform float phase;

void main() {
  vec2 p = (uv-origin)*span;
  float side = abs(p.x)/plate.w;
  float lintel = opening-arch*sq(side);
  float gap = lintel-p.y;
  float area = smoothstep(.07,.33,p.y)*smoothstep(-.16,.015,gap)
    * (1.-smoothstep(.965,1.025,side));
  if (area == 0.) {
    result = vec4(0.);
    return;
  }

  // Smoke rises into the throat and spreads along the underside of
  // the lintel. Probe upstream so the side walls see some of that flow.
  float rise = smoothstep(.18,.84,p.y);
  float lip = 1.-smoothstep(.015,.22,gap);
  float corner = smoothstep(.54,.98,side);
  vec4 grain = noise4(vec2(1.7,1.08)*p);
  vec2 q = toUV(vec2(p.x*(.93-.23*rise-.16*corner-.11*lip),
                    min(p.y,lintel)-.028-.09*lip) + .032*(grain.xy-.5));
  // Weight the back of the column along the lining. At the mouth,
  // smoke near the front contributes more to the lip and jambs.
  vec2 cloud = vec2(0.);
  float bias = 1.23*max(lip,.7*corner)-.76;
  for (int i=0; i<6; i++) {
    float z = (float(i)+.5)/6.;
    vec2 sampleRA = textureLod(gases,vec3(q,z),0.).ra;
    cloud += sampleRA * (1.+bias*(2.*z-1.))/6.;
  }
  float trail = textureLod(field,q,4.6+.55*float(detail)).a;
  float density = max(0.,cloud.y-.012)+.32*trail;

  // Approximate transfer to cooler masonry. Deposition slows as the
  // surface warms. A weak turbulent component persists between gusts.
  vec4 old = texelFetch(deposits,ivec3(ivec2(gl_FragCoord.xy),0),0);
  float gradient = max(0.,cloud.x-old.b);
  float transfer = .29+.71*smoothstep(0.,.27,gradient);
  float wall = mix(old.b,.61*cloud.x,burnStep/(76.+burnStep));
  float dose = .021*exposure*density*transfer*(.32+.58*rise+.56*lip);
  float capacity = area*(.57+.24*rise+.17*lip)*(.77+.23*grain.z);

  // Quantize only the increment. Slow deposition must survive thousands
  // of samples and an empty column must never alter the stored film.
  float film = floor(dot(old.rg,vec2(65280.,255.))+.5);
  float gain = max(0.,65535.*capacity-film)*dose/(1.+dose);
  float offset = fract(dot(gl_FragCoord.xy,vec2(.75487767,.5698403))+phase);
  film += floor(gain+offset);
  float upper = floor(film/256.);
  result = vec4(upper,film-256.*upper,floor(wall*255.+offset),0.)/255.;
}`

// Unit 24 holds the travel map on its 2D binding. A different sampler
// target lets each program keep its own binding across quality changes.
function map(gl) {
  const tex = gl.createTexture()
  const type = gl.TEXTURE_2D_ARRAY
  gl.bindTexture(type,tex)
  gl.texStorage3D(type,1,gl.RGBA8,width,height,1)
  gl.texParameteri(type,gl.TEXTURE_MIN_FILTER,gl.LINEAR)
  gl.texParameteri(type,gl.TEXTURE_MAG_FILTER,gl.LINEAR)
  gl.texParameteri(type,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE)
  gl.texParameteri(type,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE)
  const fb = gl.createFramebuffer()
  gl.bindFramebuffer(gl.FRAMEBUFFER,fb)
  gl.framebufferTextureLayer(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,tex,0,0)
  if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
    throw Error('Could not allocate soot history')
  }
  return {tex,fb,width,height}
}

export class Deposits {
  constructor(gl,program) {
    this.pass = program(gl,vertex,accumulate)
    gl.activeTexture(gl.TEXTURE24)
    this.next = map(gl)
    this.current = map(gl)
    gl.activeTexture(gl.TEXTURE0)
    this.restart()
  }

  restart() {
    this.scene = null
    this.elapsed = this.burnStep = this.exposure = this.phase = 0
  }

  update(renderer,dt,state) {
    const {gl,scene,settings} = renderer
    if (this.scene !== scene) {
      this.restart()
      this.scene = scene
      gl.bindFramebuffer(gl.FRAMEBUFFER,this.current.fb)
      gl.clear(gl.COLOR_BUFFER_BIT)
    }
    const smoke = settings.smoke ?? 50
    if (scene === 'toy' || !smoke || state.paused || !(dt > 0)) return
    // Integrate changes in both controls during each sampling interval.
    // Keep the GPU cadence independent of the accelerated burn clock.
    const step = dt*state.speed
    this.elapsed += dt
    this.burnStep += step
    this.exposure += step*smoke/35
    if (this.elapsed < .2-1e-8) return
    const {current,next,pass} = this
    gl.bindFramebuffer(gl.FRAMEBUFFER,next.fb)
    gl.viewport(0,0,width,height)
    renderer.use(pass)
    this.phase = (this.phase+.61803398875)%1
    gl.uniform1f(pass.phase,this.phase)
    gl.uniform1f(pass.burnStep,this.burnStep)
    gl.uniform1f(pass.exposure,this.exposure)
    gl.drawArrays(gl.TRIANGLES,0,3)
    this.current = next
    this.next = current
    gl.activeTexture(gl.TEXTURE24)
    gl.bindTexture(gl.TEXTURE_2D_ARRAY,next.tex)
    gl.activeTexture(gl.TEXTURE0)
    this.elapsed = this.burnStep = this.exposure = 0
  }
}
