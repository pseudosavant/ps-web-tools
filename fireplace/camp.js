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

const relief = `
uniform sampler2D fir;
uniform sampler2D exterior;
const mat2 soilAxes = mat2(.79,.415,-.415,.79);
vec2 soilUV(vec2 xz) {
  return soilAxes*xz+vec2(.18,.42)+.049*noise4(xz*.25).xy;
}
vec2 mirrorUV(vec2 st) { return 1.-abs(mod(st,2.)-1.); }
`

const surfaceVertex = light + relief + `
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
  uv = st.xy;
  if (kind == ${material.trunk}) {
    // A coarse height field moves the silhouette. The fragment pass
    // continues the same furrows down to individual flakes.
    uv = vec2(st.x+7.3*tint.r,.748*point.y+22.*tint.r);
    float plateHeight = textureLod(fir,uv,4.).r;
    world += normal*(.43-plateHeight)*.067;
  } else if (kind == ${material.ground}) {
    vec2 tile = mirrorUV(soilUV(point.xz));
    float grain = textureLod(exterior,tile,4.).r-.34;
    world.y += .021*grain*smoothstep(.82,1.,length(point.xz));
  }
  if (kind == ${material.foliage} || kind == ${material.grass}) {
    float gust = sin(4.3*world.x+1.9*world.z+t*2.8)+.45*sin(t*5.6-world.z);
    world.x += (.33*crosswind+(.029+.043*air)*gust)*(world.y-.064);
    world.y += .002*gust*st.y;
  }
  n = normal;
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
  // Keep the small bright points above the canopy as the night deepens.
  float opening = smoothstep(.47,.57,st.x)*(1.-smoothstep(.68,.76,st.x))*smoothstep(.62,.82,st.y);
  float star = smoothstep(.105,.27,sky.g)*opening;
  vec3 dark = sky*vec3(.294,.353,.435) + vec3(.004,.009,.014)*mist*gap;
  return dark + vec3(.67,.77,.9)*star*min(.65,sky.g);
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

const surface = night + relief + `
in vec3 world;
in vec3 base;
in vec3 n;
in vec2 uv;
flat in vec4 lamp;
flat in int kind;
uniform sampler2D mineral;
uniform sampler2D timber;
uniform sampler2D charcoal;
uniform highp samplerCubeShadow campDepth;
out vec4 result;

float compareShadow(vec3 d) {
  vec3 a = abs(d);
  float z = max(.2,max(a.x,max(a.y,a.z))-.003);
  return texture(campDepth,vec4(d,(50.-10./z)/49.));
}

float visibility(vec3 d, vec3 face) {
  // At grazing angles the filter footprint can land on the receiver
  // itself. Lift the whole footprint off its geometric plane. Use the
  // real face here so grooves and rings cannot move the shadow edge.
  float z = max(abs(d.x),max(abs(d.y),abs(d.z)));
  float texel = 2.*z/float(textureSize(campDepth,0).x);
  float radius = detail == 0 ? 0. : min(.029,.004+.012*max(z-.6,0.));
  d += face*(1.75*texel+radius);
  if (detail == 0) return compareShadow(d);
  // Reproject each offset, including taps across a cube seam.
  vec3 u = normalize(cross(d,abs(d.y)>.92*length(d) ? vec3(1.,0.,0.) : vec3(0.,1.,0.)));
  vec3 v = normalize(cross(d,u));
  u *= radius;
  v *= radius;
  return .25*(compareShadow(d+u)+compareShadow(d-u)+compareShadow(d+v)+compareShadow(d-v));
}

void main() {
  vec3 eye = vec3(0.,.5,3.1)-world;
  vec3 face = normalize(cross(dFdx(world),dFdy(world)));
  vec3 normal = normalize(n);
  if (dot(normal,eye)<0.) normal = -normal;
  vec3 outward = normal;
  vec3 d = world-lamp.xyz;
  float dist2 = dot(d,d);
  vec3 L = -d*inversesqrt(max(dist2,.001));
  vec3 V = normalize(eye);
  float microShadow = 1.;
  vec3 albedo = base;
  float rough = .94;
  vec3 self = vec3(0.);
  float contact = 1.;
  vec2 xz = world.xz;
  vec2 grainUV = vec2(world.x+.37*world.z,world.y-.78*world.z);
  if (kind == ${material.ground}) {
    vec2 tile = soilUV(xz);
    vec2 tx = dFdx(tile), ty = dFdy(tile);
    // Retain lateral detail in the foreshortened foreground. Use the
    // long footprint for the distance, where single needles disappear.
    ty *= mix(.51,1.,smoothstep(.007,.035,length(ty)));
    vec2 parallax = soilAxes*V.xz*(.006/max(.25,V.y));
    if (detail>0) tile += parallax*(textureGrad(exterior,mirrorUV(tile),tx,ty).r-.33);
    vec3 earth = textureGrad(exterior,mirrorUV(tile),tx,ty).rgb;
    float delta = clamp(.57*length(ty),.0014,.009);
    vec2 dx = vec2(delta,0.);
    vec2 grad = vec2(textureGrad(exterior,mirrorUV(tile+dx),tx,ty).r,
      textureGrad(exterior,mirrorUV(tile+dx.yx),tx,ty).r)-earth.rr;
    vec2 slope = grad*soilAxes*min(2.13,.0047/delta);
    normal = normalize(normal-vec3(slope.x,0.,slope.y));
    if (detail>0) {
      float ridge = textureGrad(exterior,mirrorUV(tile+.012*(soilAxes*L.xz)),tx,ty).r;
      microShadow = 1.-.62*smoothstep(.045,.32,ridge-earth.r-.23*max(0.,L.y));
    }
    float ash = 1.-smoothstep(.62,.96,length(xz*vec2(1.,1.12))+.14*(earth.r-.4));
    float loam = .73+.57*noise4(xz*.64).r;
    albedo = mix(earth*loam*1.28,vec3(.18,.167,.16)*(.35+earth.r*1.57),ash);
    // Keep contact shadows on the moonlit side of the clearing.
    float ring = abs(length(xz*vec2(1.,1.15))-.79);
    float block = length(xz-vec2(1.17,.54))-.163;
    vec2 pile = xz-vec2(-1.2,.38);
    float logs = length(vec2(pile.x-pile.y,.76*(pile.x+pile.y)))-.34;
    contact = base.r*(.24+.76*smoothstep(.08,.231,ring))*(.18+.82*smoothstep(0.,.16,min(block,logs)));
    face = vec3(0.);
    rough = .86;
  } else if (kind == ${material.pebble}) {
    albedo *= .6+texture(mineral,grainUV).r;
    contact = .64+.36*uv.y;
    self = albedo*vec3(.161,.089,.052)*lamp.w*(.4+.6*uv.y);
    normal = normalize(normal+vec3(0.,.64,0.));
  } else if (kind == ${material.litter}) {
    albedo *= .42+.35*sin(uv.y*3.14)+.37*texture(mineral,uv).r;
  } else if (kind == ${material.granite}) {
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
  } else if (kind == ${material.trunk}) {
    vec3 U = normalize(vec3(-normal.z,0.,normal.x));
    vec3 B = cross(U,normal);
    vec2 st = uv;
    vec2 tx = dFdx(st), ty = dFdy(st);
    if (detail>0) {
      vec2 sight = vec2(dot(U,V),dot(B,V))/max(.36,dot(V,normal));
      st += .025*sight*(textureLod(fir,st,2.8).r-.45);
    }
    float chip = textureGrad(fir,st,tx,ty).r;
    vec2 du = vec2(.003,0.);
    vec2 slope = vec2(textureGrad(fir,st+du,tx,ty).r,textureGrad(fir,st+du.yx,tx,ty).r)-chip;
    vec2 ray = vec2(dot(U,L),dot(B,L));
    float rise = textureGrad(fir,st+.012*ray,tx,ty).r-chip;
    if (detail>1) rise = max(rise,.75*(textureLod(fir,st+.027*ray,3.3).r-chip));
    microShadow = 1.-.79*smoothstep(.04,.31,rise-.21*max(0.,dot(L,normal)));
    normal = normalize(normal-3.15*(U*slope.x+B*slope.y));
    albedo *= .18+2.28*chip;
    contact = (.32+.68*smoothstep(.04,.32,world.y))*(.37+.63*smoothstep(.1,.52,chip));
    rough = .67;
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
    vec2 checks = noise4(uv*.54+base.r).xy-.5;
    float radius = length(center+.062*checks+.049*sin(vec2(43.,83.)*base.r));
    float phase = (70.+94.*base.r)*radius+1.79*sin(24.*radius);
    float rings = sin(phase)*(1.-smoothstep(1.4,3.14,fwidth(phase)));
    float fibre = texture(mineral,uv*.29).r;
    albedo *= (.24+.048*rings+fibre+.67*texture(timber,uv).r)*(1.-.69*smoothstep(.417,.48,r+.038*checks.y));
    normal = normalize(normal+vec3(.071*rings,.35*(fibre-.48),0.));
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
  } else if (kind == ${material.foliage} || kind == ${material.grass}) {
    float blade = smoothstep(0.,.86,uv.y);
    float rib = 1.-smoothstep(.014,.085,abs(uv.x-.5));
    float leaf = .5+.57*blade+.23*rib+.33*noise4(uv*vec2(.82,.35)).r;
    albedo *= leaf;
    rough = .72;
    // Thin leaves transmit firelight even when seen from the shady side.
    self = albedo*vec3(.86,.47,.12)*lamp.w*(.18+.62*abs(dot(L,normal)))/(.87+dist2);
    if (kind == ${material.grass}) contact = .11+.89*smoothstep(.01,.58,uv.y);
  }

  float cosine = max(0.,dot(normal,L));
  float facing = smoothstep(-.16,.16,dot(outward,L));
  // A surface turning away from the light loses direct illumination
  // smoothly, even when the depth test straddles its silhouette.
  float shadow = facing>0. ? visibility(d,face)*facing : 0.;
  vec3 moon = vec3(.057,.093,.159)*(.61+.87*max(0.,dot(normal,vec3(-.64,.69,-.34))));
  moon += vec3(.053,.10,.15)*sq(1.-sat(dot(normal,V)))*smoothstep(.11,.65,world.y);
  vec3 tentOffset = world-vec3(1.55,.38,-3.04);
  vec3 lantern = vec3(.52,.249,.058)/(.55+2.5*dot(tentOffset,tentOffset));
  float bounce = .097*coals/(.276+dist2);
  float fire = lamp.w*(.13+.87*shadow)*microShadow/(.26+.8*dist2);
  vec3 warm = vec3(1.,.483,.197);
  vec3 color = albedo * (moon+lantern+warm*(bounce+fire*(.41+1.13*cosine)))*contact;
  float spec = sat(dot(normal,normalize(L+V)));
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

  // Unit 14 usually holds indoor relief. The trunk color and its height
  // both come from a single red channel, including the mip chain.
  bindBark(gl,image) {
    gl.activeTexture(gl.TEXTURE14)
    if (!this.bark) this.bark = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D,this.bark)
    if (!image) return
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.MIRRORED_REPEAT)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR)
    gl.texImage2D(gl.TEXTURE_2D,0,gl.R8,gl.RED,gl.UNSIGNED_BYTE,image)
    gl.generateMipmap(gl.TEXTURE_2D)
  }

  release(gl,keepMaps) {
    this.releaseShadow(gl)
    if (!keepMaps && this.bark) {
      gl.deleteTexture(this.bark)
      this.bark = null
    }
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
      gl.activeTexture(gl.TEXTURE26)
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
