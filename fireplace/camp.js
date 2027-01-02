import { campsite, material, campPile, shadowFaces, treetops } from './campsite.js'
import { stars } from './stars.js'

// Mean sidereal time at a fixed clearing in the Cascades, 47 N, 121 W.
// US Naval Observatory approximation, using UTC for UT1.
// https://aa.usno.navy.mil/faq/GAST
export function siderealAngle(ms) {
  const days = (ms-Date.UTC(2000,0,1,12))/86400000
  const hours = 18.697375 + 24.065709824279*days - 121/15
  return (hours%24)*Math.PI/12
}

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

// Keep the displaced rim identical in the shadow cube and the visible
// mesh. The power weights wrap the height field around all three axes.
const stoneRelief = `
layout(location=0) in vec3 point;
layout(location=1) in vec3 normal;
layout(location=2) in vec3 tint;
layout(location=3) in vec3 st;
uniform sampler2D mineral;
vec3 rockPoint() {
  vec3 p = point*1.48+tint.zxy*4.;
  vec3 w = normal*normal;
  vec3 height = vec3(textureLod(mineral,p.yz,4.).r,textureLod(mineral,p.zx,4.).r,
    textureLod(mineral,p.xy,4.).r);
  return point+normal*(.024*(dot(w*w,height)/dot(w,w)-.43));
}`

// Perspective depth for a near plane at .2 and a far plane at 10.
const shadowVertex = light + stoneRelief + `
uniform int face;
void main() {
  vec3 d = (int(st.z)==${material.granite} ? rockPoint() : point) - heart().xyz;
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

const surfaceVertex = light + relief + stoneRelief + `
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
  if (kind == ${material.granite}) {
    world = rockPoint();
  } else if (kind == ${material.trunk}) {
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
    // A passing gust is shared locally. Each blade or fern frond has
    // one tint, so its own flex and lag stay continuous across leaflets.
    vec2 seed = fract(tint.rg*vec2(171.71,293.53));
    float phase = dot(point.xz,vec2(3.8,2.6));
    float wave = sin(phase+2.36*t)+.39*cos(4.1*t-3.6*point.z);
    float tip = kind==${material.grass} ? st.y*st.y : smoothstep(.053,.32,point.y);
    float flex = kind==${material.grass} ? .077*tip : max(0.,point.y-.054)*(.49+.51*tip);
    float sway = sin(6.283*seed.x+(2.2+2.7*seed.y)*t-1.6*tip+phase);
    float flutter = sin(19.*point.x-13.*point.z+t*(4.3+2.3*seed.x)+seed.y*6.283);
    float force = (.042+.069*air)*(.62+.78*seed.x);
    vec2 bend = vec2(.23*crosswind,0.)+force*vec2(.61*wave+.86*sway+.3*tip*flutter,
      .52*flutter+.25*sway);
    world.xz += flex*bend;
    world.y -= flex*(.6*dot(bend,bend)+.012*tip*flutter);
    n = normal-vec3(0.,tip*dot(bend,normal.xz),0.);
  } else {
    n = normal;
  }
  base = tint;
  float w = 1.-world.z/3.1;
  vec2 p = world.xy-vec2(0.,.5)+vec2(0.,.5)*w;
  gl_Position = vec4(2.*(p-lens.zw*w)/lens.xy-w,-.18*world.z,w);
}`

const night = `
uniform sampler2D surround;
uniform vec4 plate;
// The blue channel separates the open sky from the needles. Increase
// the threshold at the horizon, where the distant ridge is also blue.
float clearingMask(vec2 st,vec3 source) {
  float haze = 1.-smoothstep(.59,1.,st.y);
  float low = .089+.205*haze;
  float edge = smoothstep(.394,.425,st.x)*(1.-smoothstep(.774,.814,st.x));
  return edge*smoothstep(.566,.582,st.y)*smoothstep(low,low+.074,source.b);
}
float clouds(vec2 st) {
  // Two wind speeds shear the wisps. Domain warping keeps the edges
  // soft while opening gaps through which the stars can shine.
  vec2 p = vec2(st.x,st.y-.23*st.x);
  vec2 w = p*vec2(1.27,3.61)-vec2(.0018,.0002)*t;
  vec4 haze = noise4(w);
  vec4 folds = noise4(p*vec2(2.71,7.14)-vec2(.0042,.0004)*t+.14*haze.xy);
  vec2 streaks = noise4(w*4.+.27*folds.xy).xy;
  float density = .51*haze.y+.26*folds.x+.13*streaks.y+.1*folds.z;
  return smoothstep(.5,.835,density)*(1.-.81*smoothstep(.72,.96,st.y));
}
vec3 forest(vec2 p) {
  vec2 st = plate.xy+p*vec2(.5625,1.)*plate.z;
  vec3 sky = texture(surround,st).rgb;
  // Slow moonlit veils between the more distant trunks.
  float mist = noise4(st*vec2(2.7,3.2)-vec2(.009*t,0.)).x;
  float gap = smoothstep(.21,.55,st.y)*(1.-smoothstep(.55,.86,st.y));
  vec3 dark = sky*vec3(.294,.353,.435) + vec3(.004,.009,.014)*mist*gap;
  float mask = clearingMask(st,sky);
  if (mask>0.) {
    vec3 zenith = vec3(.012,.027,.066);
    vec3 horizon = vec3(.075,.129,.216);
    vec3 airglow = mix(zenith,horizon,pow(sat((1.04-st.y)*2.18),1.64));
    dark = mix(dark,airglow+vec3(.103,.128,.169)*clouds(st),mask);
  }
  // Low mist crosses in front of the saddle, below the moving sky.
  float valley = 1.-smoothstep(.64,1.,length((st-vec2(.637,.562))/vec2(.102,.052)));
  if (valley>0.) {
    vec2 q = st*vec2(2.63,8.2)-vec2(.0022,.0002)*t;
    vec4 bank = noise4(q);
    float fog = smoothstep(.315,.74,.59*bank.r+.41*noise4(q*2.+.14*bank.xy).g);
    vec3 ridge = min(dark,vec3(.025,.05,.097));
    float inSky = smoothstep(.573,.597,st.y);
    dark = mix(dark,ridge+vec3(.051,.075,.108)*fog,valley*(1.-inSky));
  }
  return dark;
}`

// Animate small silhouettes in front of the distant forest. Trunks
// share the broad wind with the smoke. Individual boughs flex later
// towards their tips, with a little torsion about the stem.
const branchVertex = `
layout(location=0) in vec4 root;
layout(location=1) in vec4 tip;
layout(location=2) in vec4 spray;
uniform float crosswind, pixels;
out vec3 needle;
vec3 flex(vec4 joint) {
  vec3 p = joint.xyz;
  float high = smoothstep(1.18,5.2,p.y);
  float lag = .56*p.x-.29*p.z;
  float gust = sin(.92*t-lag)+.35*sin(1.73*t+.81*p.z);
  float sway = high*(.038*gust+.26*crosswind);
  float u = joint.w;
  float flutter = sin(2.17*t+spray.z-1.3*u)+.39*sin(3.6*t+2.1*spray.z);
  float bend = u*(.017+.013*air)*(.72*gust+.77*flutter);
  p.x += sway+bend;
  p.y += bend*.67+.018*u*crosswind;
  p.z += .54*sway+.68*bend;
  return p;
}
void main() {
  vec3 a = flex(root), b = flex(tip);
  vec2 center = vec2(0.,.5);
  float wa = 1.-a.z/3.1, wb = 1.-b.z/3.1;
  vec2 from = (a.xy-center)/wa, to = (b.xy-center)/wb;
  vec2 axis = to-from;
  vec2 side = vec2(-axis.y,axis.x)*inversesqrt(max(1.e-10,dot(axis,axis)));
  float v = float(gl_VertexID>>1);
  float signX = float(gl_VertexID&1)*2.-1.;
  float width = mix(spray.x/wa,spray.y/wb,v);
  float pixel = lens.y/pixels;
  vec2 p = mix(from,to,v)+center+side*signX*(width+.47*pixel);
  gl_Position = vec4(2.*(p-lens.zw)/lens.xy-1.,.996,1.);
  needle = vec3(signX,width/pixel,spray.w);
}`

const branch = `
in vec3 needle;
out vec4 result;
void main() {
  float coverage = sat((1.-abs(needle.x))*(needle.y+.47))*sat(needle.y*2.);
  result = vec4(vec3(.012,.024,.037)*needle.z,coverage);
}`

const starVertex = `
layout(location=0) in vec3 entry;
uniform float sidereal, pixels;
uniform vec4 plate;
flat out vec2 locationUV;
flat out vec3 tint;
void main() {
  float hour = sidereal-entry.x*(6.28318530718/65535.);
  float dec = entry.y*(1.57079632679/65535.);
  // Equatorial to local east, north and altitude. The camera looks
  // 23 degrees west of north, just to the left of the celestial pole.
  float meridian = cos(hour)*cos(dec);
  float east = -sin(hour)*cos(dec);
  float north = .6820*sin(dec)-.73135*meridian;
  float up = .73135*sin(dec)+.6820*meridian;
  float forward = .920505*north-.390731*east;
  float right = .920505*east+.390731*north;
  vec2 p = vec2(right,up)*(.99/max(.01,forward))+vec2(0.,.5);
  locationUV = plate.xy+p*vec2(.5625,1.)*plate.z;
  gl_Position = vec4(2.*(p-lens.zw)/lens.xy-1.,.998,1.);
  if (forward<.2 || locationUV.y<.566 || locationUV.x<.394 || locationUV.x>.814)
    gl_Position.x = 3.;
  float magnitude = floor(entry.z/8.)*.01-2.;
  float warm = smoothstep(1.,6.,mod(entry.z,8.));
  float light = min(1.38,.214*exp2(.536*(6.-magnitude)));
  tint = mix(vec3(.77,.86,1.),vec3(1.,.825,.595),warm)*light;
  gl_PointSize = max(3.,(4.5+3.9*light)*clamp(sqrt(pixels/(402.*lens.y)),.81,2.));
}`
const starlight = night + `
flat in vec2 locationUV;
flat in vec3 tint;
out vec4 result;
void main() {
  vec2 d = gl_PointCoord-.5;
  float r = dot(d,d);
  float transmission = clearingMask(locationUV,textureLod(surround,locationUV,0.).rgb)
    *(1.-.96*clouds(locationUV));
  result = vec4(tint*(exp2(-58.*r)+.115*exp2(-18.*r))*transmission,0.);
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
const plume = `
uniform sampler2D vortices;
uniform float crosswind;
// Rotate the field and its velocity together. The small curls ride on
// the large ones, with a little shear as the plume slows and spreads.
const mat2 turn = mat2(.8,.6,-.6,.8);
vec2 billow(vec2 p) {
  // Project the rise onto each axis. Whole texture repeats at the
  // 5000 second clock wrap keep the smoke continuous through it.
  vec2 q = turn*(.59*p)+.047*p.yx-vec2(-.1366,.2058)*t;
  vec2 a = (textureLod(vortices,q,0.).xy-.5)*turn;
  vec2 b = textureLod(vortices,(1.37*p+.21*a)*turn-vec2(.347,.4694)*t,0.).xy-.5;
  return a+.48*(turn*b);
}
`
const drift = plume + `
uniform sampler2D trail;
uniform float dt;
in vec2 uv;
out float density;
void main() {
  vec2 p = vec2((uv.x-.5)*2.,.74+uv.y*1.21);
  vec2 eddy = billow(p);
  vec2 flow = vec2(crosswind*(1.+uv.y)+.13*p.x,.49+.19*air-.12*uv.y)+.46*eddy;
  vec2 from = uv-dt*flow/vec2(2.,1.21);
  // Mix a little surrounding air into each parcel as it climbs.
  vec2 spread = vec2(.0045,.0019)*(.6+uv.y);
  float old = texture(trail,from).r;
  float nearBy = texture(trail,from+spread).r+texture(trail,from-spread).r;
  old = mix(old,.5*nearBy,min(.46,dt*12.))*(1.-dt*.96);
  // Don't repeatedly pull from the clamped bottom texel. Even a small
  // remaining concentration can round back to the same R8 value.
  old *= smoothstep(0.,.015,from.y);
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
const mist = plume + `
uniform sampler2D trail;
uniform float smokeAmount;
flat in vec4 lamp;
in vec2 uv;
out vec4 result;
void main() {
  vec2 p = vec2((uv.x-.5)*2.,.74+uv.y*1.21);
  vec2 eddy = billow(p);
  vec2 st = uv+vec2(.033,.052)*eddy;
  float mass = texture(trail,st).r;
  // A second soft slice through the same volume breaks up thin edges.
  // Light only what the fire emitted. No scrolling brightness mask.
  if (detail>0) {
    vec2 offset = vec2(.011,-.017)+.029*eddy.yx;
    mass = .62*mass+.19*(texture(trail,st+offset).r+texture(trail,st-offset).r);
  }
  float fade = smoothstep(.0,.19,uv.y)*(1.-smoothstep(.43,.96,uv.y))
    *(1.-smoothstep(.4,.5,abs(uv.x-.5)));
  float scattering = mass*fade*.54*smokeAmount;
  vec2 d = p-lamp.xy;
  float warmth = lamp.w/(.78+3.9*dot(d,d));
  result = vec4(vec3(.17,.21,.27)+vec3(.68,.28,.074)*warmth,scattering/(1.+scattering));
}`

// The ring and roundwood fill a small part of the screen. Compile their
// material paths separately so the landscape can use a lighter shader.
const barkRelief = `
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
    contact = (.32+.68*smoothstep(.04,cutWood ? .17 : .32,world.y))*(.37+.63*smoothstep(.1,.52,chip));
    if (cutWood) self = albedo*lamp.w*vec3(.113,.052,.022)*contact;
    rough = .67;`

const foreground = `
  if (kind == ${material.granite}) {
    vec3 w = normal*normal;
    w = w*w/dot(w,w);
    vec3 st = world*1.48+base.zxy*4.;
    float layer = dot(granite(st*.259),w);
    vec3 sight = (V-normal*dot(V,normal))/max(.32,dot(V,normal));
    if (detail>0) st += sight*(.019*(layer-.44));
    vec3 grains = granite(st);
    float stone = dot(grains,w);
    vec3 slope = graniteSlope(st,.0038,grains,w);
    // Fine pits sit in the larger plates. Fade their contrast as they
    // get smaller than a pixel, and let the mip filter integrate the rest.
    float flecks = 0.;
    if (detail>0 && lens.y<2.32) {
      float zoom = 1.-smoothstep(1.07,2.32,lens.y);
      vec3 fine = 3.23*(st+sight*(.007*(stone-.44)))+.47;
      vec3 chips = granite(fine);
      flecks = zoom*(dot(w,chips)-.433);
      slope += zoom*.79*graniteSlope(fine,.0046,chips,w);
    }
    // Thin mineral seams follow a crooked bedding plane through each
    // rock. A recessed seam catches firelight on just one of its lips.
    vec3 strata = normalize(vec3(.51*sin(43.*base.g),1.,.6*sin(64.*base.r)));
    float band = 14.*dot(st,strata)+2.6*(layer-.42)+.59*(stone-.44);
    float width = max(.034,.47*fwidth(band));
    float edge = abs(fract(band+.5)-.5);
    float fissure = (1.-smoothstep(.0,width+.036,edge))*(1.-smoothstep(.07,.22,width));
    fissure *= smoothstep(.41,.58,layer-.42*flecks);
    slope += .102*fissure*strata*sign(fract(band+.5)-.5);
    if (detail>0) {
      vec3 ray = L-normal*dot(L,normal);
      float lip = dot(granite(st+.014*ray),w)-stone;
      microShadow = 1.-.82*smoothstep(.021,.213,lip-.38*flecks-.18*max(0.,dot(L,normal)));
    }
    normal = normalize(mix(normal,face,.09)-3.88*(slope-normal*dot(slope,normal)));
    float scorch = 1.-smoothstep(.52,.82,length(xz)+.15*(layer-.5));
    float pits = smoothstep(.21,.45,stone+.58*flecks);
    float quartz = smoothstep(.538,.646,stone+.43*(layer-.42)+.85*flecks);
    contact = (.36+.64*smoothstep(.05,.144,world.y))*(.52+.48*pits)*(1.-.51*fissure);
    albedo *= max(.09,1.08*stone+.84*layer+.86*flecks+.22*quartz)*(1.-.73*scorch);
    rough = .82-.266*quartz;
  } else if (kind == ${material.firewood}) {
    const bool cutWood = true;
    mat2x3 axes = grainAxes(normal);
    vec3 U = axes[0], B = axes[1];
    vec2 st = uv*vec2(1.,world.x<0. ? .78 : .34)+base.r*vec2(14.3,9.1);
${barkRelief}
  } else if (kind == ${material.cut}) {
    vec2 center = uv-.5;
    float seed = base.r*86.;
    vec4 grain = noise4(uv*.5+base.r)-.5;
    vec2 p = center+.036*grain.xy+.042*sin(vec2(seed,1.7*seed));
    float radius = length(p);
    float phase = (161.+24.*sin(seed))*radius+2.07*sin(23.*radius+seed)+.72*grain.z;
    float filterWidth = 1.-smoothstep(1.45,3.6,fwidth(phase));
    float rings = smoothstep(.04,.93,cos(phase))*filterWidth;
    float bend = .014*grain.z+.023*grain.y+.009*(noise4(uv*1.14).w-.5);
    float check = max(splitLine(p,seed,bend,.16+.141*cos(seed*4.)),
      splitLine(p,seed+2.38+sin(seed),-bend,.29+.13*sin(7.*seed)));
    check = max(check,splitLine(p,seed-1.47,.64*bend,.405+.097*cos(seed)));
    vec2 tile = uv*.31+base.r*3.;
    vec2 du = vec2(.004,0.);
    float fibre = texture(mineral,tile).r;
    vec2 slope = vec2(texture(mineral,tile+du).r,texture(mineral,tile+du.yx).r)-fibre;
    float rim = smoothstep(.42,.471,length(center)+.025*grain.w);
    float sap = smoothstep(.29,.4,radius);
    albedo *= (.142+1.18*fibre+.61*texture(timber,uv*.82).r+.13*sap-.147*rings)
      *(1.-.69*check)*(1.-.68*rim);
    slope = 1.06*slope+.136*sin(phase)*filterWidth*p/max(radius,.008);
    normal = normalize(normal-grainAxes(normal)*slope);
    rough = .79;
  }`

const landscape = `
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
  } else if (kind == ${material.trunk}) {
    const bool cutWood = false;
    vec3 U = normalize(vec3(-normal.z,0.,normal.x));
    vec3 B = cross(U,normal);
    vec2 st = uv;
${barkRelief}
  } else if (kind == ${material.bark}) {
    vec2 st = world.z< -1. ? vec2(world.y*.75,uv.x*2.) : uv.yx;
    vec2 grain = texture(charcoal,1.-abs(mod(st,2.)-1.)).rg;
    float ridge = texture(mineral,st*vec2(.31,1.26)).r;
    float fissure = grain.g-.28*grain.r+.25*ridge;
    albedo *= (.28+1.98*fissure)*(.58+1.12*ridge);
    normal = normalize(normal+vec3(.74*(fissure-.32),.32*(ridge-.43),.64*(ridge-.46)));
    contact = .32+.68*smoothstep(.05,.21,world.y);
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
  }`

const distanceFade = `
  float farFade = smoothstep(4.2,7.2,-world.z);
  if (farFade>0.) {
    vec2 p = (world.xy-vec2(0.,.5))/(1.-world.z/3.1)+vec2(0.,.5);
    vec2 st = plate.xy+p*vec2(.5625,1.)*plate.z;
    color = mix(color,texture(surround,st).rgb*vec3(.294,.353,.435),farFade);
  }`

// Project unit normals onto both halves of an octahedron. The cache
// retains the unperturbed normal and the triangle plane separately so
// mineral pits cannot steer the depth bias or the grazing-angle fade.
const lighting = `
uniform highp samplerCubeShadow campDepth;
vec2 fold(vec2 p) {
  return (1.-abs(p.yx))*mix(vec2(-1.),vec2(1.),step(vec2(0.),p));
}
vec2 encodeDirection(vec3 d) {
  d /= dot(abs(d),vec3(1.));
  return .5+.5*(d.z<0. ? fold(d.xy) : d.xy);
}
vec3 direction(vec2 p) {
  p = p*2.-1.;
  vec3 d = vec3(p,1.-abs(p.x)-abs(p.y));
  if (d.z<0.) d.xy = fold(d.xy);
  return normalize(d);
}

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
`

const shade = `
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
  color += self;`

// Cache material properties in screen space at the exact drawing
// resolution. The fine cavity occlusion uses a steady light at the
// center of the fire. Direct lighting and cast shadows stay live.
const store = `
  if (bake) {
    float tag = 0.;
    if (kind == ${material.ground}) tag = 1.;
    if (kind == ${material.firewood}) tag = 2.;
    if (kind == ${material.canvas}) tag = 3.;
    if (kind == ${material.pebble}) {
      tag = 4.;
      rough = uv.y;
    }
    if (kind == ${material.fly}) tag = 5.+250.*self.r;
    result = vec4(sqrt(albedo*contact),rough);
    normals = vec4(encodeDirection(normal),encodeDirection(outward));
    reliefData = vec4(encodeDirection(tag==1. ? outward : face),microShadow,tag/255.);
    return;
  }`

// Mark samples that agree with the center of the cached pixel.
// Allow for the depth slope across one pixel on a grazing surface.
const classify = `
uniform highp sampler2D campRange;
uniform bool compareCenter;
out vec4 result;
void main() {
  if (compareCenter) {
    float center = texelFetch(campRange,ivec2(gl_FragCoord.xy),0).r;
    float tolerance = .001+.94*fwidth(gl_FragCoord.z);
    if (center==1. || abs(center-gl_FragCoord.z)>tolerance) discard;
  }
  result = vec4(0.);
}`

// A silhouette can cover a sample without covering the pixel center.
// For terrain edges, find a nearby center on the same triangle plane
// while its multisample depth is still available. Reuse the location,
// never its color. Shadows and firelight can change on every frame.
const neighbors = `
uniform highp sampler2D campRange;
out vec4 result;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  ivec2 size = textureSize(campRange,0);
  float z = gl_FragCoord.z;
  vec2 slope = vec2(dFdx(z),dFdy(z));
  float best = 2.;
  vec2 offset = vec2(0.);
  for (int y=-2;y<=2;y++) for (int x=-2;x<=2;x++) {
    ivec2 q = p+ivec2(x,y);
    if (any(lessThan(q,ivec2(0))) || any(greaterThanEqual(q,size))) continue;
    float depth = texelFetch(campRange,q,0).r;
    if (depth==1.) continue;
    vec2 d = vec2(x,y);
    float error = abs(depth-z-dot(d,slope))+.00035*dot(d,d);
    if (error<best) {
      best = error;
      offset = d;
    }
  }
  result = vec4((offset+2.)*.25,z,1.);
}`

// Only tiles touching a terrain silhouette need edge samples. Reduce
// the coverage channel once per stable view. Keep partial tiles on
// the right and top when the canvas dimensions are odd.
const tiles = `
uniform highp sampler2DArray campLayers;
out vec4 result;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy)*8;
  ivec2 end = textureSize(campLayers,0).xy-1;
  float activeEdge = 0.;
  for (int y=0;y<8;y++) for (int x=0;x<8;x++) {
    activeEdge = max(activeEdge,texelFetch(campLayers,ivec3(min(end,p+ivec2(x,y)),3),0).a);
  }
  result = vec4(activeEdge);
}`

const tileVertex = `
uniform highp sampler2D terrainTiles;
uniform highp sampler2DArray campLayers;
void main() {
  int columns = textureSize(terrainTiles,0).x;
  ivec2 tile = ivec2(gl_InstanceID%columns,gl_InstanceID/columns);
  vec2 size = vec2(textureSize(campLayers,0).xy);
  vec2 corner = vec2(gl_VertexID&1,gl_VertexID>>1);
  vec2 pixel = (vec2(tile)+corner)*8.;
  gl_Position = texelFetch(terrainTiles,tile,0).r>0.
    ? vec4(pixel/size*2.-1.,0.,1.) : vec4(0.,0.,2.,1.);
}`

const edgeSample = `
uniform highp sampler2DArray campLayers;
uniform highp sampler2D campRange;
uniform sampler2D solids;
out vec4 result;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 edge = texelFetch(campLayers,ivec3(p,3),0);
  if (edge.a==0.) discard;
  // The resolve averaged uncovered samples in as transparent black.
  // Divide out coverage before snapping to the nearest lit texel.
  vec3 address = edge.rgb/edge.a;
  ivec2 q = p+ivec2(round(address.xy*4.))-2;
  float depth = texelFetch(campRange,q,0).r;
  if (depth==1.) discard;
  result = texelFetch(solids,q,0);
  // Keep thin geometry at its original depth at a discontinuity.
  gl_FragDepth = abs(depth-address.z)>.01 ? address.z : depth;
}`

const copySample = `
uniform highp sampler2D campRange;
uniform sampler2D solids;
out vec4 result;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  result = texelFetch(solids,p,0);
  gl_FragDepth = texelFetch(campRange,p,0).r;
}`

const relightVertex = light + `
out vec2 uv;
flat out vec4 lamp;
void main() {
  uv = vec2((gl_VertexID<<1)&2,gl_VertexID&2);
  gl_Position = vec4(uv*2.-1.,0.,1.);
  lamp = heart();
}`

const relight = lighting + `
uniform highp sampler2DArray campLayers;
uniform highp sampler2D campRange;
uniform sampler2D surround;
uniform vec4 plate;
in vec2 uv;
flat in vec4 lamp;
out vec4 result;
void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  float depth = texelFetch(campRange,pixel,0).x;
  if (depth==1.) discard;
  gl_FragDepth = depth;
  // Invert the same perspective division as surfaceVertex.
  float ndc = depth*2.-1.;
  float z = ndc/(ndc/3.1-.18);
  vec2 center = vec2(0.,.5);
  vec3 world = vec3((view(uv)-center)*(1.-z/3.1)+center,z);
  vec4 paint = texelFetch(campLayers,ivec3(pixel,0),0);
  vec4 pair = texelFetch(campLayers,ivec3(pixel,1),0);
  vec4 reliefData = texelFetch(campLayers,ivec3(pixel,2),0);
  float tag = round(reliefData.a*255.);
  vec3 normal = direction(pair.xy), outward = direction(pair.zw);
  vec3 face = tag==1. ? vec3(0.) : direction(reliefData.xy);
  float microShadow = reliefData.b;
  vec3 albedo = paint.rgb*paint.rgb;
  float rough = paint.a;
  float contact = 1.;
  vec3 self = vec3(0.);
  if (tag==2.) self = albedo*lamp.w*vec3(.113,.052,.022);
  if (tag==3.) self = albedo*.144*lamp.w/(.8+dot(world.xz,world.xz));
  if (tag==4.) {
    self = albedo*vec3(.161,.089,.052)*lamp.w*(.4+.6*rough)/(.64+.36*rough);
    rough = .94;
  }
  if (tag>=5.) {
    float glow = (tag-5.)/250.;
    self = glow*vec3(1.,.43+.29*glow,.10+.125*glow);
  }
  vec3 V = normalize(vec3(0.,.5,3.1)-world);
  vec3 d = world-lamp.xyz;
  float dist2 = dot(d,d);
  vec3 L = -d*inversesqrt(max(dist2,.001));
${shade}
${distanceFade}
  result = vec4(color,sat((world.z+.65)/1.4));
}`

function surface(close) {
  return relief + lighting + `
uniform vec4 plate;
uniform sampler2D surround;
in vec3 world;
in vec3 base;
in vec3 n;
in vec2 uv;
flat in vec4 lamp;
flat in int kind;
uniform sampler2D mineral;
uniform sampler2D timber;
uniform sampler2D charcoal;
uniform bool bake;
layout(location=0) out vec4 result;
layout(location=1) out vec4 normals;
layout(location=2) out vec4 reliefData;

// Keep mineral grains round where the top rolls into a vertical face.
vec3 granite(vec3 p) {
  return vec3(texture(mineral,p.yz).r,texture(mineral,p.zx).r,texture(mineral,p.xy).r);
}
vec3 graniteSlope(vec3 p,float stepSize,vec3 heights,vec3 weights) {
  vec2 du = vec2(stepSize,0.);
  vec3 u = vec3(texture(mineral,p.yz+du).r,texture(mineral,p.zx+du).r,texture(mineral,p.xy+du).r);
  vec3 v = vec3(texture(mineral,p.yz+du.yx).r,texture(mineral,p.zx+du.yx).r,texture(mineral,p.xy+du.yx).r);
  return ((u-heights)*weights).zxy + ((v-heights)*weights).yzx;
}

// Tangent directions follow the log around the stack and up the block.
// Reconstruct them from the existing mesh, without another vertex stream.
mat2x3 grainAxes(vec3 N) {
  vec2 a = dFdx(uv), b = dFdy(uv);
  vec3 dx = dFdx(world), dy = dFdy(world);
  float hand = sign(a.x*b.y-b.x*a.y);
  vec3 U = hand*(b.y*dx-a.y*dy);
  vec3 B = hand*(a.x*dy-b.x*dx);
  return mat2x3(normalize(U-N*dot(U,N)),normalize(B-N*dot(B,N)));
}

float splitLine(vec2 p, float angle, float bend, float reach) {
  vec2 ray = vec2(cos(angle),sin(angle));
  float d = dot(p,ray);
  float gap = abs(dot(p,vec2(-ray.y,ray.x))+bend);
  float width = .001+.007*smoothstep(.0,.48,d);
  float aa = max(.002,.55*fwidth(gap));
  return smoothstep(reach,reach+.08,d)*(1.-smoothstep(width-aa,width+aa,gap));
}

void main() {
  vec3 eye = vec3(0.,.5,3.1)-world;
  vec3 face = normalize(cross(dFdx(world),dFdy(world)));
  vec3 normal = normalize(n);
  if (dot(normal,eye)<0.) normal = -normal;
  vec3 outward = normal;
  vec3 d = world-(bake ? vec3(0.,.49,0.) : lamp.xyz);
  float dist2 = dot(d,d);
  vec3 L = -d*inversesqrt(max(dist2,.001));
  vec3 V = normalize(eye);
  float microShadow = 1.;
  vec3 albedo = base;
  float rough = .94;
  vec3 self = vec3(0.);
  float contact = 1.;
  vec2 xz = world.xz;
${close ? foreground : landscape}
${store}
${shade}
${close ? '' : distanceFade}
  result = vec4(color,sat((world.z+.65)/1.4));
}`
}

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
    this.land = program(gl,surfaceVertex,surface(false))
    this.close = program(gl,surfaceVertex,surface(true))
    this.neighbors = program(gl,surfaceVertex,neighbors)
    this.tiles = program(gl,skyVertex,tiles)
    this.edge = program(gl,tileVertex,edgeSample)
    this.copy = program(gl,skyVertex,copySample)
    this.classify = program(gl,surfaceVertex,classify)
    this.relight = program(gl,relightVertex,relight)
    this.sky = program(gl,skyVertex,backdrop)
    this.starlight = program(gl,starVertex,starlight)
    this.catalog = gl.createVertexArray()
    gl.bindVertexArray(this.catalog)
    gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER,stars,gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0,3,gl.UNSIGNED_SHORT,false,6,0)
    gl.bindVertexArray(null)
    this.boughs = program(gl,branchVertex,branch)
    this.crowns = gl.createVertexArray()
    gl.bindVertexArray(this.crowns)
    gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer())
    const sprays = treetops()
    this.sprayCount = sprays.length/12
    gl.bufferData(gl.ARRAY_BUFFER,sprays,gl.STATIC_DRAW)
    for (let i=0;i<3;i++) {
      gl.enableVertexAttribArray(i)
      gl.vertexAttribPointer(i,4,gl.FLOAT,false,48,i*16)
      gl.vertexAttribDivisor(i,1)
    }
    gl.bindVertexArray(null)
    this.flies = program(gl,insectVertex,insect)
    this.drift = program(gl,skyVertex,drift)
    this.mist = program(gl,mistVertex,mist)
    this.target = target
    const mesh = campsite()
    this.count = mesh.indices.length
    this.fixed = mesh.fixed
    this.foreground = mesh.foreground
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
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.MIRRORED_REPEAT)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR_MIPMAP_LINEAR)
    gl.texImage2D(gl.TEXTURE_2D,0,gl.R8,gl.RED,gl.UNSIGNED_BYTE,image)
    gl.generateMipmap(gl.TEXTURE_2D)
  }

  release(gl) {
    this.releaseShadow(gl)
    this.releaseMaterials(gl)
    if (this.bark) {
      gl.deleteTexture(this.bark)
      this.bark = null
    }
    this.trail?.release()
    this.next?.release()
    this.trail = this.next = null
  }

  // Allocate and check both framebuffers before the warm-up simulation.
  // A status query afterwards can stall until every gas slice is drawn.
  prepareSmoke(gl) {
    gl.activeTexture(gl.TEXTURE15)
    this.trail = this.target(gl,288,176,false,gl.R8)
    this.next = this.target(gl,288,176,false,gl.R8)
    this.clear = true
    gl.activeTexture(gl.TEXTURE0)
  }

  smoke(renderer,dt) {
    const {gl,settings} = renderer
    if (!settings.smoke) {
      this.clear = true
      return
    }
    // The room lighting sampler is idle outdoors. Return its binding
    // after drawing the plume. Both R8 images together use 99 KiB.
    gl.activeTexture(gl.TEXTURE15)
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

  releaseMaterials(gl) {
    if (!this.materials) return
    const {fb,layers,range} = this.materials
    if (this.materials.edge) gl.deleteFramebuffer(this.materials.edge)
    this.materials.grid?.release()
    gl.deleteFramebuffer(fb)
    gl.deleteTexture(layers)
    gl.deleteTexture(range)
    this.materials = null
  }

  allocateMaterials(gl,width,height,stencil) {
    // Reuse texture units without disturbing the flow field (2D on
    // unit 17) or the gas volume (3D on unit 19).
    const fb = gl.createFramebuffer()
    const layers = gl.createTexture(), range = gl.createTexture()
    this.materials = {fb,layers,range}
    gl.bindFramebuffer(gl.FRAMEBUFFER,fb)
    gl.activeTexture(gl.TEXTURE17)
    const array = gl.TEXTURE_2D_ARRAY
    gl.bindTexture(array,layers)
    gl.texStorage3D(array,1,gl.RGBA8,width,height,stencil ? 4 : 3)
    gl.texParameteri(array,gl.TEXTURE_MIN_FILTER,gl.NEAREST)
    gl.texParameteri(array,gl.TEXTURE_MAG_FILTER,gl.NEAREST)
    const attachments = [gl.COLOR_ATTACHMENT0,gl.COLOR_ATTACHMENT1,gl.COLOR_ATTACHMENT2]
    for (let i=0;i<3;i++) gl.framebufferTextureLayer(gl.FRAMEBUFFER,attachments[i],layers,0,i)
    gl.drawBuffers(attachments)
    gl.activeTexture(gl.TEXTURE19)
    gl.bindTexture(gl.TEXTURE_2D,range)
    gl.texStorage2D(gl.TEXTURE_2D,1,gl.DEPTH_COMPONENT16,width,height)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST)
    gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,gl.TEXTURE_2D,range,0)
    gl.activeTexture(gl.TEXTURE0)
    let complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER)===gl.FRAMEBUFFER_COMPLETE
    if (complete && stencil) {
      this.materials.edge = gl.createFramebuffer()
      gl.bindFramebuffer(gl.FRAMEBUFFER,this.materials.edge)
      gl.framebufferTextureLayer(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,layers,0,3)
      complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER)===gl.FRAMEBUFFER_COMPLETE
      // Unit 25 normally holds the FXAA input, which MSAA never uses.
      gl.activeTexture(gl.TEXTURE25)
      try {
        this.materials.grid = this.target(gl,Math.ceil(width/8),Math.ceil(height/8),false,gl.R8)
      } catch {
        complete = false
      }
      gl.activeTexture(gl.TEXTURE0)
    }
    if (!complete) {
      this.releaseMaterials(gl)
      this.directOnly = true
    }
  }

  // Check the allocation before the first gas update. A framebuffer
  // status query after warm-up would wait for all of its slices.
  beginFrame(renderer) {
    const {gl,viewRevision,surface} = renderer
    this.cached = false
    const {width,height,resolve} = surface
    // At 1080p the three RGBA8 layers and 16-bit depth cost 28 MiB.
    // Only cached MSAA adds a fourth layer (8 MiB) for edge addresses.
    if ((resolve && !surface.stencil) || renderer.recovery || this.directOnly || width*height>2457600) {
      this.releaseMaterials(gl)
      return
    }
    // Use the single forward pass during a pinch or trigger zoom.
    // Refresh the layers on the first frame with a stable projection.
    const moving = this.lastView != null && this.lastView !== viewRevision
    this.lastView = viewRevision
    if (moving) return
    if (!this.materials) this.allocateMaterials(gl,width,height,surface.stencil)
    this.cached = !!this.materials
  }

  prepare(renderer) {
    if (!this.cached) return
    this.storeMaterials(renderer)
    if (renderer.surface.stencil) {
      // The resolve texture is free until the last blit. Temporarily
      // use it for the lit interior so lighting runs once per pixel.
      const {gl,surface} = renderer
      gl.bindFramebuffer(gl.FRAMEBUFFER,surface.resolve)
      renderer.use(this.relight)
      gl.drawArrays(gl.TRIANGLES,0,3)
      gl.activeTexture(gl.TEXTURE6)
      gl.bindTexture(gl.TEXTURE_2D,surface.tex)
      gl.activeTexture(gl.TEXTURE0)
    }
  }

  storeMaterials(renderer) {
    const {gl,viewRevision,detail} = renderer
    const cache = this.materials
    if (cache.view === viewRevision && cache.detail === detail) return
    gl.bindFramebuffer(gl.FRAMEBUFFER,cache.fb)
    gl.clear(gl.DEPTH_BUFFER_BIT)
    gl.enable(gl.DEPTH_TEST)
    this.mesh(renderer,true)
    if (renderer.surface.stencil) this.coverage(renderer)
    gl.disable(gl.DEPTH_TEST)
    cache.view = viewRevision
    cache.detail = detail
  }

  // First mark the nearest samples as terrain (1) or rock and wood
  // (3). Promote matches with the pixel center to (2). Sky stays at 0.
  coverage(renderer) {
    const {gl,surface} = renderer
    gl.bindFramebuffer(gl.FRAMEBUFFER,surface.fb)
    gl.clear(gl.DEPTH_BUFFER_BIT | gl.STENCIL_BUFFER_BIT)
    gl.colorMask(false,false,false,false)
    gl.bindVertexArray(this.vao)
    renderer.use(this.classify)
    gl.enable(gl.STENCIL_TEST)
    gl.stencilOp(gl.KEEP,gl.KEEP,gl.REPLACE)
    for (let pass=0;pass<2;pass++) {
      gl.stencilFunc(gl.ALWAYS,pass ? 2 : 3,3)
      if (pass) gl.depthFunc(gl.EQUAL)
      gl.uniform1i(this.classify.compareCenter,pass)
      gl.enable(gl.CULL_FACE)
      gl.drawElements(gl.TRIANGLES,this.foreground,gl.UNSIGNED_SHORT,0)
      gl.disable(gl.CULL_FACE)
      if (!pass) gl.stencilFunc(gl.ALWAYS,1,3)
      gl.drawElements(gl.TRIANGLES,this.fixed-this.foreground,gl.UNSIGNED_SHORT,this.foreground*2)
    }
    gl.stencilOp(gl.KEEP,gl.KEEP,gl.KEEP)
    // Reuse the multisample color buffer and the exact depth test
    // above. Only visible terrain edges contribute to the address.
    gl.stencilFunc(gl.EQUAL,1,3)
    gl.colorMask(true,true,true,true)
    gl.clear(gl.COLOR_BUFFER_BIT)
    renderer.use(this.neighbors)
    gl.drawElements(gl.TRIANGLES,this.fixed-this.foreground,gl.UNSIGNED_SHORT,this.foreground*2)
    gl.bindVertexArray(null)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,this.materials.edge)
    const w = surface.width, h = surface.height
    gl.blitFramebuffer(0,0,w,h,0,0,w,h,gl.COLOR_BUFFER_BIT,gl.NEAREST)
    gl.disable(gl.STENCIL_TEST)
    gl.depthFunc(gl.LESS)
    const {grid} = this.materials
    gl.bindFramebuffer(gl.FRAMEBUFFER,grid.fb)
    gl.viewport(0,0,grid.width,grid.height)
    renderer.use(this.tiles)
    gl.drawArrays(gl.TRIANGLES,0,3)
    gl.viewport(0,0,w,h)
  }

  drawClose(renderer,bake) {
    const {gl} = renderer
    renderer.use(this.close)
    gl.uniform1i(this.close.bake,bake)
    gl.enable(gl.CULL_FACE)
    gl.drawElements(gl.TRIANGLES,this.foreground,gl.UNSIGNED_SHORT,0)
    gl.disable(gl.CULL_FACE)
  }

  mesh(renderer,bake,end = this.fixed) {
    const {gl} = renderer
    gl.bindVertexArray(this.vao)
    this.drawClose(renderer,bake)
    renderer.use(this.land)
    gl.uniform1i(this.land.bake,bake)
    gl.drawElements(gl.TRIANGLES,end-this.foreground,gl.UNSIGNED_SHORT,2*this.foreground)
    gl.bindVertexArray(null)
  }

  draw(renderer) {
    const {gl} = renderer
    if (this.cached) {
      if (renderer.surface.stencil) {
        gl.enable(gl.STENCIL_TEST)
        // Keep the detailed shader on stone and wood silhouettes.
        // Their highlights can change within a single pixel.
        gl.stencilFunc(gl.EQUAL,3,3)
        gl.bindVertexArray(this.vao)
        this.drawClose(renderer,false)
        gl.bindVertexArray(null)
        gl.stencilFunc(gl.EQUAL,1,3)
        renderer.use(this.edge)
        const {grid} = this.materials
        gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,grid.width*grid.height)
        gl.stencilFunc(gl.EQUAL,2,3)
        renderer.use(this.copy)
        gl.drawArrays(gl.TRIANGLES,0,3)
        gl.disable(gl.STENCIL_TEST)
      } else {
        renderer.use(this.relight)
        gl.drawArrays(gl.TRIANGLES,0,3)
      }
      // Live fronds still use their own geometry and depth test.
      gl.bindVertexArray(this.vao)
      renderer.use(this.land)
      gl.uniform1i(this.land.bake,false)
      gl.drawElements(gl.TRIANGLES,this.count-this.fixed,gl.UNSIGNED_SHORT,2*this.fixed)
      gl.bindVertexArray(null)
    } else this.mesh(renderer,false,this.count)
    // Render the distant tree line behind the clearing.
    renderer.use(this.sky)
    gl.drawArrays(gl.TRIANGLES,0,3)
    gl.enable(gl.BLEND)
    gl.blendFunc(gl.ONE,gl.ONE)
    gl.depthMask(false)
    const top = renderer.lens[1]+renderer.lens[3]
    if (top>.89) {
      renderer.use(this.starlight)
      gl.uniform1f(this.starlight.sidereal,siderealAngle(Date.now()))
      gl.uniform1f(this.starlight.pixels,gl.drawingBufferHeight)
      gl.bindVertexArray(this.catalog)
      gl.drawArrays(gl.POINTS,0,stars.length/3)
    }
    if (top>.58) {
      gl.blendFuncSeparate(gl.SRC_ALPHA,gl.ONE_MINUS_SRC_ALPHA,gl.ZERO,gl.ONE)
      renderer.use(this.boughs)
      gl.uniform1f(this.boughs.pixels,gl.drawingBufferHeight)
      gl.bindVertexArray(this.crowns)
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP,0,4,this.sprayCount)
      gl.bindVertexArray(null)
      gl.blendFunc(gl.ONE,gl.ONE)
    }
    renderer.use(this.flies)
    gl.uniform1f(this.flies.pixels,gl.drawingBufferHeight)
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
