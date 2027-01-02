import { campsite, material, campPile, shadowFaces } from './campsite.js'

// One moving shadow origin shared by the six depth faces and the visible
// geometry. The three light measurements come from the current gas volume.
const light = `
vec4 heart() {
  vec4 a = firelight(0), b = firelight(1), c = firelight(2);
  float energy = a.w+b.w+c.w;
  vec3 center = (a.xyz*a.w+b.xyz*b.w+c.xyz*c.w)/max(energy,.001);
  vec3 p = vec3(center.x*.83,.26+.64*center.y,center.z*.72);
  return vec4(p,.35*energy+.13*coals);
}
`

// Perspective depth for a near plane at .2 and a far plane at 10.
const shadowVertex = light + `
layout(location=0) in vec3 point;
uniform int face;
void main() {
  vec3 d = point - heart().xyz;
  vec3 v;
  if (face == 0) v = vec3(-d.z,-d.y,d.x);
  else if (face == 1) v = vec3(d.z,-d.y,-d.x);
  else if (face == 2) v = vec3(d.x,d.z,d.y);
  else if (face == 3) v = vec3(d.x,-d.z,-d.y);
  else if (face == 4) v = vec3(d.x,-d.y,d.z);
  else v = vec3(-d.x,-d.y,-d.z);
  gl_Position = vec4(v.xy,(51.*v.z-20.)/49.,v.z);
}`

const surfaceVertex = light + `
layout(location=0) in vec3 point;
layout(location=1) in vec3 normal;
layout(location=2) in vec3 tint;
layout(location=3) in vec3 st;
out vec3 world;
out vec3 base;
out vec3 n;
out vec2 uv;
flat out int kind;
flat out vec4 lamp;
uniform float crosswind;
void main() {
  lamp = heart();
  kind = int(st.z);
  world = point;
  if (kind == ${material.foliage}) {
    float gust = sin(4.3*world.x+1.9*world.z+t*2.8)+.45*sin(t*5.6-world.z);
    world.x += (.33*crosswind+(.029+.043*air)*gust)*(world.y-.064);
    world.y += .003*gust*st.y;
  }
  n = normal;
  uv = st.xy;
  base = tint;
  float w = 1.-world.z/3.1;
  vec2 p = world.xy-vec2(0.,.5)+vec2(0.,.5)*w;
  gl_Position = vec4(2.*(p-lens.zw*w)/lens.xy-w,-.18*world.z,w);
}`

const night = `
uniform sampler2D surround;
uniform vec4 plate;
vec3 forest(vec2 p) {
  vec2 st = plate.xy+p*vec2(.5625,1.)*plate.z;
  vec3 sky = texture(surround,st).rgb;
  // Slow moonlit veils between the more distant trunks.
  float mist = noise4(st*vec2(2.7,3.2)-vec2(.009*t,0.)).x;
  float gap = smoothstep(.21,.55,st.y)*(1.-smoothstep(.55,.86,st.y));
  return sky*vec3(.73,.82,.97) + vec3(.013,.025,.035)*mist*gap;
}`
const skyVertex = `
out vec2 uv;
void main() {
  uv = vec2((gl_VertexID<<1)&2,gl_VertexID&2);
  gl_Position = vec4(uv*2.-1.,.999,1.);
}`
const backdrop = night + `
in vec2 uv;
out vec4 result;
void main() {
  result = vec4(forest(view(uv)),0.);
}`

// Let escaping smoke travel beyond the top of the hot gas grid. Advect
// just the cool tracer here. At this height it no longer emits light.
const drift = `
uniform sampler2D trail;
uniform float crosswind, dt;
in vec2 uv;
out float density;
void main() {
  vec2 p = vec2((uv.x-.5)*2.,.74+uv.y*1.21);
  vec2 eddy = noise4(p*vec2(1.07,.68)-vec2(.047,.33)*t).xy-.5;
  vec2 flow = vec2(crosswind*(1.+uv.y)+.25*eddy.x,.44+.19*air+.18*eddy.y);
  vec2 from = uv-dt*flow/vec2(2.,1.21);
  float old = texture(trail,from).r*(1.-dt*.91);
  float fresh = 0.;
  if (p.y<.88 && abs(p.x)<.74) {
    vec4 tracer = textureLod(field,toUV(p),2.);
    fresh = sat(2.9*tracer.a+.24*dot(tracer.rgb,vec3(1.)));
  }
  density = max(old,fresh*(1.-smoothstep(.77,.88,p.y)));
}`
const mistVertex = light + `
out vec2 uv;
flat out vec4 lamp;
void main() {
  lamp = heart();
  uv = vec2(gl_VertexID & 1,gl_VertexID >> 1);
  vec2 p = uv*vec2(2.,1.21)+vec2(-1.,.74);
  gl_Position = vec4(2.*(p-lens.zw)/lens.xy-1.,0.,1.);
}`
const mist = `
uniform sampler2D trail;
uniform float smokeAmount;
flat in vec4 lamp;
in vec2 uv;
out vec4 result;
void main() {
  vec2 scroll = uv-vec2(.028,.36)*t;
  vec3 eddy = noise4(scroll*vec2(2.3,1.24)).xyz-.5;
  float mass = texture(trail,uv+.036*eddy.xy).r;
  float fade = smoothstep(.0,.19,uv.y)*(1.-smoothstep(.43,.96,uv.y))
    *(1.-smoothstep(.4,.5,abs(uv.x-.5)));
  float scattering = mass*fade*(.53+.6*eddy.z)*smokeAmount;
  float warmth = lamp.w/(1.+8.*uv.y);
  result = vec4(vec3(.18,.221,.29)+vec3(.7,.257,.053)*warmth,min(.48,scattering));
}`

const surface = night + `
in vec3 world;
in vec3 base;
in vec3 n;
in vec2 uv;
flat in vec4 lamp;
flat in int kind;
uniform sampler2D exterior;
uniform sampler2D mineral;
uniform sampler2D timber;
uniform sampler2D charcoal;
uniform highp samplerCubeShadow campDepth;
out vec4 result;

float visibility(vec3 d, float cosine) {
  vec3 a = abs(d);
  float z = max(a.x,max(a.y,a.z));
  float depth = (50.-10./max(.21,z-.009-.018*(1.-cosine)))/49.;
  if (detail == 0) return texture(campDepth,vec4(d,depth));
  // Spread the light across the emitting sheet. Nearby contact shadows
  // remain sharp while shadows farther out in the clearing soften.
  vec3 u = normalize(cross(d,abs(d.y)>.92*length(d) ? vec3(1.,0.,0.) : vec3(0.,1.,0.)));
  vec3 v = normalize(cross(d,u));
  float radius = min(.029,.004+.012*max(z-.6,0.));
  u *= radius;
  v *= radius;
  return .25*(texture(campDepth,vec4(d+u,depth))+texture(campDepth,vec4(d-u,depth))
    +texture(campDepth,vec4(d+v,depth))+texture(campDepth,vec4(d-v,depth)));
}

void main() {
  vec3 eye = vec3(0.,.5,3.1)-world;
  vec3 normal = normalize(n);
  if (dot(normal,eye)<0.) normal = -normal;
  vec3 albedo = base;
  float rough = .94;
  vec3 self = vec3(0.);
  float contact = 1.;
  vec2 xz = world.xz;
  vec2 grainUV = vec2(world.x+.37*world.z,world.y-.78*world.z);
  if (kind == ${material.ground}) {
    vec2 tile = mat2(.44,.19,-.19,.44)*xz+vec2(.64,.12)+.032*noise4(xz*.26).xy;
    vec3 earth = texture(exterior,1.-abs(mod(tile,2.)-1.)).rgb;
    float ash = 1.-smoothstep(.62,.96,length(xz*vec2(1.,1.12))+.14*(earth.r-.4));
    albedo = mix(earth*1.26,vec3(.18,.167,.16)*(.35+earth.r*1.57),ash);
    // Keep contact shadows on the moonlit side of the clearing.
    float ring = abs(length(xz*vec2(1.,1.15))-.79);
    float block = length(xz-vec2(1.17,.54))-.163;
    vec2 pile = xz-vec2(-1.2,.38);
    float logs = length(vec2(pile.x-pile.y,.76*(pile.x+pile.y)))-.34;
    contact = (.24+.76*smoothstep(.08,.231,ring))*(.18+.82*smoothstep(0.,.16,min(block,logs)));
    vec2 grit = noise4(xz*14.).xy-.5;
    normal = normalize(normal+vec3(grit.x,0.,grit.y)*.55);
    rough = .77;
  } else if (kind == ${material.granite}) {
    vec3 face = normalize(cross(dFdx(world),dFdy(world)));
    vec2 st = grainUV*1.06;
    vec2 texel = vec2(.0023,0.);
    float stone = texture(mineral,st).r;
    float layer = texture(mineral,st*.218).r;
    vec3 grit = noise4(grainUV*3.2).rgb-.5;
    vec2 slope = vec2(texture(mineral,st+texel).r,texture(mineral,st+texel.yx).r)-stone;
    normal = normalize(mix(normal,face,.21)+vec3(slope.x,slope.y,-slope.x)*1.9+.45*grit);
    float scorch = 1.-smoothstep(.49,.82,length(xz)+.14*(layer-.5));
    contact = .34+.66*smoothstep(.056,.143,world.y);
    albedo *= (.11+1.19*stone+.71*layer+.28*grit.r)*(1.-.78*scorch);
    rough = .71+.23*layer;
  } else if (kind == ${material.bark}) {
    vec2 st = world.z< -1. ? vec2(world.y*.75,uv.x*2.) : uv.yx;
    vec2 grain = texture(charcoal,1.-abs(mod(st,2.)-1.)).rg;
    float ridge = texture(mineral,st*vec2(.31,1.26)).r;
    float fissure = grain.g-.28*grain.r+.25*ridge;
    albedo *= (.28+1.98*fissure)*(.58+1.12*ridge);
    normal = normalize(normal+vec3(.74*(fissure-.32),.32*(ridge-.43),.64*(ridge-.46)));
    contact = .32+.68*smoothstep(.05,.21,world.y);
  } else if (kind == ${material.cut}) {
    vec2 center = uv-.5;
    float r = length(center);
    vec2 checks = noise4(uv*.72+floor(world.y*6.)*.137).xy-.5;
    float radius = length(center+.068*checks+.045*sin(21.*world.y));
    float rings = sin(236.*radius+2.2*sin(34.*radius));
    float fibre = texture(mineral,uv*.29).r;
    albedo *= (.37+.074*rings+fibre+.62*texture(timber,uv).r)*(1.-.69*smoothstep(.417,.48,r+.038*checks.y));
    normal = normalize(normal+vec3(.105*rings,.35*(fibre-.48),0.));
  } else if (kind == ${material.timber}) {
    albedo *= .43+.78*texture(timber,uv.yx).r;
  } else if (kind == ${material.canvas}) {
    vec2 seams = min(uv,1.-uv);
    float rim = min(seams.x,seams.y);
    float fold = sin(24.*uv.x+14.*uv.y)+.47*sin(53.*uv.x-11.*uv.y);
    normal = normalize(normal+vec3(.11,.075,.021)*fold);
    albedo *= (.84+.29*noise4(uv*23.).b)*(.61+.39*smoothstep(.009,.026,rim));
    self = albedo*.144*lamp.w/(.8+dot(xz,xz));
    albedo += .12*(1.-smoothstep(.001,.004,abs(rim-.042)))*step(.39,fract(48.*(uv.x+uv.y)));
  } else if (kind == ${material.metal}) {
    rough = .19;
  } else if (kind == ${material.ceramic}) {
    rough = .32;
  } else if (kind == ${material.fly}) {
    vec2 spot = vec2(world.x-1.68,world.y-.58);
    float panel = abs(fract(4.*uv.x)-.5);
    vec3 fold = noise4(uv*vec2(6.,1.6)).rgb-.5;
    float crease = sin(uv.x*154.+uv.y*26.+4.*sin(9.*uv.y));
    // Creases radiate from the tied corners of the fly. The inset
    // mesh window and the rain cap transmit less light than the nylon.
    float seam = min(uv.x,1.-uv.x);
    float pull = atan(uv.y-.077,abs(.125-seam)*4.+.01);
    float ridges = sin(31.*pull+4.6*fold.y+9.*sin(4.*pull)+7.*uv.y);
    float glow = (.132+.592/(1.+6.7*dot(spot,spot)))*(1.+.043*crease+.19*fold.x+.055*ridges);
    float door = length(vec2(seam/.093,(uv.y-.078)/.54));
    glow *= .62+.38*smoothstep(.0,.067,panel);
    glow *= .61+.39*smoothstep(.008,.021,abs(door-1.));
    float cap = smoothstep(.679,.69,uv.y-.21*panel);
    float vent = (1.-smoothstep(.90,.92,door))*smoothstep(.41,.416,uv.y);
    glow *= (1.-.16*step(1.,door))*(1.-.73*cap-.51*vent);
    glow *= .42+.58*smoothstep(.0007,.002,seam);
    glow *= smoothstep(.064,.083,uv.y)*(1.-.34*smoothstep(.68,.99,uv.y));
    self = glow*vec3(1.,.43+.29*glow,.10+.125*glow);
    albedo *= .23;
  } else if (kind == ${material.foliage}) {
    rough = .38;
    self = albedo*vec3(.14,.125,.11)*lamp.w;
  }

  vec3 d = world-lamp.xyz;
  float dist2 = dot(d,d);
  vec3 L = -d*inversesqrt(max(dist2,.001));
  float cosine = max(0.,dot(normal,L));
  float shadow = visibility(d,cosine);
  vec3 moon = vec3(.128,.215,.339)*(.61+.87*max(0.,dot(normal,vec3(-.64,.69,-.34))));
  moon += vec3(.15,.24,.31)*sq(1.-sat(dot(normal,normalize(eye))))*smoothstep(.11,.65,world.y);
  vec3 tentOffset = world-vec3(1.55,.38,-3.04);
  vec3 lantern = vec3(.52,.249,.058)/(.55+2.5*dot(tentOffset,tentOffset));
  float bounce = .097*coals/(.276+dist2);
  float fire = lamp.w*(.13+.87*shadow)/(.26+.8*dist2);
  vec3 warm = vec3(1.,.483,.197);
  vec3 color = albedo * (moon+lantern+warm*(bounce+fire*(.41+1.13*cosine)))*contact;
  float spec = sat(dot(normal,normalize(L+normalize(eye))));
  float gloss = sq(1.-rough);
  color += vec3(1.,.67,.34)*fire*gloss*pow(spec,11.+72.*gloss);
  color += self;
  float farFade = smoothstep(4.2,7.2,-world.z);
  if (farFade>0.) {
    vec2 p = (world.xy-vec2(0.,.5))/(1.-world.z/3.1)+vec2(0.,.5);
    color = mix(color,forest(p),farFade);
  }
  result = vec4(color,sat((world.z+.65)/1.4));
}`

// A few dim flashes among the trunks. Draw before the fire composite so
// the geometry, smoke, exposure and selected look all apply to the insects.
const insectVertex = `
uniform float pixels;
out float brightness;
void main() {
  float id = float(gl_VertexID)+1.;
  vec4 seed = fract(vec4(.617,.372,.243,.821)*id);
  float cycle = t*(.077+.094*seed.w)+id*3.73;
  float flash = abs(fract(cycle)-.5);
  brightness = (1.-smoothstep(.017,.113,flash))*(.42+.57*seed.x);
  vec3 p = vec3((seed.x-.5)*6.7,.35+.95*seed.z,-.97-3.6*seed.y);
  p.x += .35*sin(.43*t+id)+.18*cos(.79*t+3.*id);
  p.y += .21*sin(.66*t+id)+.041*sin(2.2*t+id);
  float w = 1.-p.z/3.1;
  vec2 projected = (p.xy-vec2(0.,.5))/w+vec2(0.,.5);
  gl_Position = vec4(2.*(projected-lens.zw)/lens.xy-1.,-.18*p.z/w,1.);
  gl_PointSize = max(2.,.076*pixels/(w*lens.y));
}`
const insect = `
in float brightness;
out vec4 result;
void main() {
  vec2 p = gl_PointCoord-.5;
  float r2 = dot(p,p);
  float pulse = exp2(-380.*r2)+.165*exp2(-29.*r2);
  result = vec4(vec3(.86,1.,.34)*pulse*brightness,0.);
}`

export class Evergreen {
  constructor(gl,program,target) {
    this.pile = campPile
    this.cast = program(gl,shadowVertex,'void main() {}')
    this.land = program(gl,surfaceVertex,surface)
    this.sky = program(gl,skyVertex,backdrop)
    this.flies = program(gl,insectVertex,insect)
    this.drift = program(gl,skyVertex,drift)
    this.mist = program(gl,mistVertex,mist)
    this.target = target
    const mesh = campsite()
    this.count = mesh.indices.length
    const faces = shadowFaces(mesh)
    const indices = new Uint16Array(faces.reduce((n,f)=>n+f.length,this.count))
    indices.set(mesh.indices)
    let start = this.count
    this.casters = faces.map(face=>{
      indices.set(face,start)
      const offset = 2*start
      start += face.length
      return {offset,count:face.length}
    })
    this.vao = gl.createVertexArray()
    gl.bindVertexArray(this.vao)
    gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER,mesh.vertices,gl.STATIC_DRAW)
    for (let i=0;i<4;i++) {
      gl.enableVertexAttribArray(i)
      gl.vertexAttribPointer(i,3,gl.FLOAT,false,48,12*i)
    }
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,gl.createBuffer())
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,indices,gl.STATIC_DRAW)
    gl.bindVertexArray(null)
  }

  releaseShadow(gl) {
    if (!this.depth) return
    gl.deleteTexture(this.depth)
    gl.deleteFramebuffer(this.fb)
    this.depth = this.fb = null
  }

  release(gl) {
    this.releaseShadow(gl)
    this.trail?.release()
    this.next?.release()
    this.trail = this.next = null
  }

  smoke(renderer,dt) {
    const {gl,settings} = renderer
    if (!settings.smoke) {
      this.clear = true
      return
    }
    // The room lighting sampler is idle outdoors. Return its binding
    // after drawing the plume. Both R8 images together use 60 KiB.
    gl.activeTexture(gl.TEXTURE15)
    if (!this.trail) {
      this.trail = this.target(gl,224,136,false,gl.R8)
      this.next = this.target(gl,224,136,false,gl.R8)
      this.clear = true
    }
    if (this.clear) {
      gl.bindFramebuffer(gl.FRAMEBUFFER,this.trail.fb)
      gl.clear(gl.COLOR_BUFFER_BIT)
      this.clear = false
    }
    if (dt>0) {
      gl.viewport(0,0,this.trail.width,this.trail.height)
      gl.bindFramebuffer(gl.FRAMEBUFFER,this.next.fb)
      gl.bindTexture(gl.TEXTURE_2D,this.trail.tex)
      renderer.use(this.drift)
      gl.uniform1f(this.drift.dt,dt)
      gl.drawArrays(gl.TRIANGLES,0,3)
      const temp = this.next
      this.next = this.trail
      this.trail = temp
    }
    gl.bindTexture(gl.TEXTURE_2D,this.trail.tex)
    gl.activeTexture(gl.TEXTURE0)
  }

  shadows(renderer) {
    const {gl,detail} = renderer
    const size = renderer.recovery || !detail ? 192 : detail === 1 ? 320 : 512
    if (!this.depth || size !== this.size) {
      this.releaseShadow(gl)
      this.size = size
      this.depth = gl.createTexture()
      this.fb = gl.createFramebuffer()
      gl.activeTexture(gl.TEXTURE14)
      const target = gl.TEXTURE_CUBE_MAP
      gl.bindTexture(target,this.depth)
      gl.texStorage2D(target,1,gl.DEPTH_COMPONENT16,size,size)
      gl.texParameteri(target,gl.TEXTURE_MIN_FILTER,gl.LINEAR)
      gl.texParameteri(target,gl.TEXTURE_MAG_FILTER,gl.LINEAR)
      gl.texParameteri(target,gl.TEXTURE_COMPARE_MODE,gl.COMPARE_REF_TO_TEXTURE)
      gl.texParameteri(target,gl.TEXTURE_COMPARE_FUNC,gl.LEQUAL)
      gl.activeTexture(gl.TEXTURE0)
      gl.bindFramebuffer(gl.FRAMEBUFFER,this.fb)
      gl.drawBuffers([gl.NONE])
      gl.readBuffer(gl.NONE)
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER,this.fb)
    gl.viewport(0,0,size,size)
    gl.enable(gl.DEPTH_TEST)
    renderer.use(this.cast)
    gl.bindVertexArray(this.vao)
    for (let i=0;i<6;i++) {
      gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.TEXTURE_CUBE_MAP_POSITIVE_X+i,this.depth,0)
      gl.clear(gl.DEPTH_BUFFER_BIT)
      const {count,offset} = this.casters[i]
      if (!count) continue
      gl.uniform1i(this.cast.face,i)
      gl.drawElements(gl.TRIANGLES,count,gl.UNSIGNED_SHORT,offset)
    }
    gl.bindVertexArray(null)
    gl.disable(gl.DEPTH_TEST)
  }

  draw(renderer) {
    const {gl} = renderer
    gl.bindVertexArray(this.vao)
    renderer.use(this.land)
    gl.drawElements(gl.TRIANGLES,this.count,gl.UNSIGNED_SHORT,0)
    gl.bindVertexArray(null)
    // Render the distant tree line behind the clearing.
    renderer.use(this.sky)
    gl.drawArrays(gl.TRIANGLES,0,3)
    renderer.use(this.flies)
    gl.uniform1f(this.flies.pixels,gl.drawingBufferHeight)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE,gl.ONE)
    gl.depthMask(false)
    gl.drawArrays(gl.POINTS,0,22)
    if (renderer.settings.smoke) {
      gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ZERO,gl.ONE)
      renderer.use(this.mist)
      gl.drawArrays(gl.TRIANGLE_STRIP,0,4)
      gl.activeTexture(gl.TEXTURE15)
      gl.bindTexture(gl.TEXTURE_2D,renderer.bounced.tex)
      gl.activeTexture(gl.TEXTURE0)
    }
    gl.depthMask(true)
    gl.disable(gl.BLEND)
    gl.disable(gl.DEPTH_TEST)
  }
}
