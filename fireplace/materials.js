import { soot } from './deposits.js'
import { woodSurface, barkCoordinates } from './wood.js'

// Two screen-spanning strips meet along the lintel. Below it the room
// sits behind the wood. Above it the arch covers even a falling log.
// Both draws can reject hidden fragments before shading the wood or wall.
export const roomVertex = `
out vec2 uv;
flat out vec3 light;
flat out vec3 glow;
flat out vec3 bands;
uniform vec4 plate;
uniform float opening;
uniform float arch;
uniform vec4 inset;
void main() {
  bool above = gl_InstanceID == 1;
  if (gl_VertexID < 130) {
    float x = float(gl_VertexID/2)/64.;
    float p = x*lens.x + lens.z;
    float top = sat((opening - arch*sq(p/plate.w) - lens.w)/lens.y);
    float y = gl_VertexID%2 == 0 ? (above ? top : 0.) : (above ? 1. : top);
    uv = vec2(x,y);
  } else {
    // Two full-height sides and the spans below and above the inset.
    vec4 strip = vec4(0.,0.,1.,1.);
    if (gl_InstanceID == 0) strip.z = inset.x;
    if (gl_InstanceID == 1) strip.x = inset.z;
    if (gl_InstanceID == 2) strip = vec4(inset.x,0.,inset.zy);
    if (gl_InstanceID == 3) strip = vec4(inset.xw,inset.z,1.);
    int i = gl_VertexID-130;
    uv = mix(strip.xy,strip.zw,vec2(i/2,i%2));
  }
  vec4 a = firelight(0), b = firelight(1), c = firelight(2);
  bands = vec3(a.x,b.x,c.x);
  vec3 energy = vec3(a.w,b.w,c.w);
  light = .49*energy + .18*power + .091*coals;
  glow = (a.xyz*a.w + b.xyz*b.w + c.xyz*c.w) / max(.001,a.w+b.w+c.w);
  gl_Position = vec4(2.*uv-1.,above ? -.999 : .999,1.);
}`

const bedBounce = `
uniform sampler2D emberBed;

// Sample the core and the faster glow of the exposed crust. The lower
// face of a log and the bevel of the rail both see these same patches.
float fromBed(vec2 xz) {
  vec4 heat = textureLod(emberBed,vec2(xz.x/1.29+.5,.55-xz.y),0.);
  float glow = .16+.85*heat.r+.97*smoothstep(.105,.65,heat.a)+.61*heat.b;
  return coals*glow*(1.-.29*heat.g);
}
`

// Scatter a thin apron of ash across the stone, with the same grains
// on the lip of the mound and the floor immediately below it.
const ashMargin = `
vec3 ashTone(vec2 xz, vec4 dust, out float grit) {
  vec2 p = mat2(.74,-.67,.67,.74)*xz + .011*dust.rb;
  float lod = clamp(log2(2.61*lens.y),0.,4.);
  float sand = textureLod(mineral,p*.81,lod).r;
  grit = sat(.32*dust.y + 1.27*sand + .24*dust.a - .38);
  float heat = .42*power+.58*coals;
  vec3 tint = vec3(.054,.049,.047)+heat*vec3(.224,.109,.041);
  return tint*(.078+.34*grit+1.24*sq(grit));
}
`

// The opaque pass writes lit surface color and the actual surface depth.
// Sampling the live temperature map lights the walls and billet edges without
// baking the brightness of any scene into the fire itself.
export const room = soot + bedBounce + `
in vec2 uv;
flat in vec3 light;
flat in vec3 glow;
flat in vec3 bands;
uniform highp sampler2DArray masonry;
uniform float polish;
out vec4 result;
uniform sampler2D surround;
uniform sampler2D irradianceMap;
uniform sampler2D exterior;
uniform sampler2D mineral;
uniform sampler2D roomLight;
uniform vec4 plate;
uniform float opening;
uniform float lining;
uniform float arch;

${ashMargin}
// Intersect the viewing ray with the floor at the edge of the ash.
// A tightly shaded contact merges into a wider penumbra on the hearth.
vec4 groundShade(vec2 p) {
  if (p.y < -.09 || p.y > .15 || abs(p.x) > .83) return vec4(0.,0.,0.,1.);
  float w = .419 / (.5-p.y);
  vec2 floorXZ = vec2(p.x*w,3.1*(1.-w));
  float radius = length((floorXZ-vec2(0.,.028))/vec2(.609,.405));
  vec4 dust = noise4(floorXZ*vec2(5.,2.5));
  float edge = smoothstep(.91,1.26,radius+.12*(dust.g-.5));
  float grit = smoothstep(.62,.885,dust.z+.25*(dust.r-.5));
  edge *= 1.-.34*grit*(1.-smoothstep(1.06,1.37,radius));
  float foot = length((abs(floorXZ-vec2(0.,.408))-vec2(.494,0.))*vec2(19.,16.));
  float shade = (.31+.69*edge)*(.085+.915*smoothstep(.31,1.06,foot));
  if (radius>1.37 || detail==0) return vec4(0.,0.,0.,shade);
  float ash;
  vec3 tint = ashTone(floorXZ,dust,ash);
  float mask = 1.-smoothstep(1.045,1.156,radius+.165*(ash-.45)+.088*(dust.z-.5));
  return vec4(tint*mask,shade*(1.-mask));
}

// Local horizon along the firelight direction. At a low lighting angle
// raised edges interrupt the light reaching mortar and shallow cavities.
float reliefShadow(vec2 st, float side, vec3 incident, float h) {
  vec2 stepUV = incident.xy / vec2(1672.,941.);
  float near = textureLod(masonry,vec3(st+1.56*stepUV,side),0.).a;
  float mid = textureLod(masonry,vec3(st+3.81*stepUV,side),1.).a;
  float far = textureLod(masonry,vec3(st+7.93*stepUV,side),2.).a;
  float slope = max(max((near-h)*.641,(mid-h)*.262),(far-h)*.126);
  return smoothstep(.017,.091,slope-.087*incident.z);
}

// Match the finer texture pitch of the firebox when the exterior
// color texels cover several screen pixels. The extra band follows
// the parallax-adjusted surface and the direction of the firelight.
void closeStone(vec2 st, float amount, inout vec3 diffuse, inout vec2 slope) {
  vec2 px = st*vec2(1672.,941.);
  float row = 941.-px.y;
  float side = abs(px.x-836.);
  float mask = smoothstep(236.,246.,row)*(1.-smoothstep(878.,888.,row));
  if (polish > .1) {
    mask *= 1.-smoothstep(577.,608.,side);
    float brace = smoothstep(450.,470.,side)*(1.-smoothstep(555.,576.,side));
    mask *= 1.-brace*(1.-smoothstep(421.,432.,row));
  } else {
    mask *= smoothstep(271.,282.,row)*(1.-smoothstep(681.,712.,side));
  }
  if (mask < .005) return;
  vec2 tile = mat2(.8,-.6,.6,.8)*px*.00356;
  const vec2 e = vec2(.00083,0.);
  float height = textureLod(mineral,tile,0.).r;
  float mean = textureLod(mineral,tile,2.35).r;
  float x = textureLod(mineral,tile-e.xy,0.).r-textureLod(mineral,tile+e.xy,0.).r;
  float y = textureLod(mineral,tile-e.yx,0.).r-textureLod(mineral,tile+e.yx,0.).r;
  float strength = mask*amount*(polish > .1 ? 1. : .74);
  diffuse *= 1.+strength*clamp(1.81*(height-mean),-.38,.30);
  slope += mat2(.8,.6,-.6,.8)*vec2(x,y)*(.79*strength);
}

vec3 roomColor(vec2 p,vec2 pitch) {
  vec2 st = plate.xy + p * vec2(.5625,1.) * plate.z;
  vec4 lighting = textureLod(roomLight,st,0.);
  vec3 soft = textureLod(roomLight,st,3.1).rgb;
  lighting.rgb = mix(lighting.rgb,soft,vec3(.79,.34,.52));
  // Keep the texture footprint fixed as the view ray moves into a joint.
  vec2 dx = vec2(pitch.x*.5625,0.)*(.75*plate.z);
  vec2 dy = vec2(0.,pitch.y)*(.75*plate.z);
  vec4 skin = textureGrad(masonry,vec3(st,0.),dx,dy);
  if (detail == 2) {
    vec2 stepUV = plate.z*vec2(.5625,1.)*(p-vec2(0.,.5))*.0036*(1.-lighting.a);
    st += stepUV*clamp(.585-skin.a,-.064,.36);
    skin = textureGrad(masonry,vec3(st,0.),dx,dy);
  }
  vec3 diffuse = textureGrad(exterior,st,dx,dy).rgb;
  vec2 slope = skin.rg*2.-1.;
  if (detail == 2 && polish < .2) {
    float stepSize = pitch.y*plate.z*941.;
    if (stepSize < .519) closeStone(st,1.-smoothstep(.248,.519,stepSize),diffuse,slope);
  }
  float ledge = lighting.a;
  vec3 incident = normalize(vec3(2.1*glow.x-p.x,mix(.06+.47*glow.y-p.y,.81,ledge),.52));
  float tilt = dot(slope,incident.xy);
  float relief = tilt - .29*dot(slope,slope);
  diffuse *= skin.b+.5;
  if (detail == 2) diffuse *= 1.-.34*reliefShadow(st,0.,incident,skin.a);
  float key = smoothstep(.06,.34,diffuse.r);
  float side = .5 + .5 * clamp(p.x,-1.,1.);
  float ambient = mix(light.x,light.z,side) * .215;
  float shade = clamp(1.+1.36*relief,.22,1.83);
  vec3 indirect = vec3(.142,.147,.186) + ambient * vec3(1.,.78,.66)
    + lighting.b * vec3(1.52,1.09,.83);
  vec3 lit = diffuse * (indirect * (.6+.4*shade) + shade * vec3(1.45,.94,.54) * lighting.r);
  lit += vec3(.93,.57,.26) * lighting.g * (.25 + .75 * key) * max(.04,1.+2.15*tilt);
  if (polish < .2 && detail > 0) {
    vec2 error = slope - .48*incident.xy;
    float flash = 1./(1.+19.*dot(error,error));
    lit += vec3(1.,.64,.33)*sq(flash)*(.029*light.y+.17*lighting.r+.26*lighting.g);
  }
  float spec = smoothstep(.45,.93,diffuse.g) * light.y;
  lit += vec3(.46,.29,.14) * spec * (.65 + 1.2 * lighting.b);
  // A broad, stretched highlight on brushed steel and shorter, broken
  // glints on the raised bronze trim. The source follows the real fire.
  if (polish > .4 && detail > 0 && p.y > -.01) {
    vec2 d = abs(p)-vec2(plate.w,opening);
    float lintel = max(d.x,d.y);
    vec2 tiltLight = incident.xy*.52 + normalize(vec3(-p.x,.5-p.y,3.)).xy*.5;
    vec2 err = slope-tiltLight;
    float shine = 1./(1.+24.*dot(err,err));
    float flare = sq(shine);
    float brass = smoothstep(.22,.55,diffuse.r)*(1.-smoothstep(.018,.06,lintel));
    float mount = 1.-smoothstep(.18,.34,lintel);
    float highlight = (.78*flare + .042*brass)*(light.y+.36*(light.x+light.z));
    if (polish > .7) {
      vec3 u = vec3(p.x-.34*slope.r)-1.77*bands;
      float v = p.y-.47*glow.y-.73*slope.g;
      vec3 reflection = 1./(1.+29.*u*u+1.46*v*v);
      highlight += dot(light,reflection)*(.126+.35*tilt);
    }
    lit += vec3(1.,.61,.31) * mount * highlight * (.28+key);
  }
  // A blurred, inverted reflection over the projecting hearthstone.
  if (lighting.a > .01 && abs(p.x) < .94) {
    vec2 reflected = vec2(p.x*(1.14 + .45*p.y),.23 - 3.55*p.y);
    reflected += slope*.068;
    vec3 flame = textureLod(field,toUV(reflected),detail == 0 ? 4. : 5.).rgb;
    vec2 bed = vec2(p.x*.94,.305+.63*p.y) + .038*slope;
    float reflectedCoals = fromBed(bed);
    float glass = (dot(flame,vec3(.54,.41,.46)) + reflectedCoals*.158)
      * (.97 + .81*tilt + (skin.b-.5)*1.6) * (.74+.45*polish);
    float edge = 1. - smoothstep(.28,.88,abs(p.x));
    if (detail > 0) glass *= .797-.316*polish;
    lit += lighting.a * edge * glass * vec3(1.,.42,.13) * (.57 + diffuse.r);
  }
  return lit * (1. - .34 * smoothstep(.28,.73,length(st - .5)));
}
void main() {
  vec2 p = view(uv);
  float lintel = opening - arch * sq(p.x / plate.w);
  float edgeDist = min(min(p.y,lintel - p.y),plate.w - abs(p.x));
  float interior = smoothstep(.0,.052,edgeDist);
  vec4 floorLight = groundShade(p);
  float ground = floorLight.a;
  // A film of charcoal mutes the warm reflected light above the fire.
  // The upper jamb and the underside of the arch share one history.
  if (p.y > .04 && edgeDist > -.18) {
    float film = sootAt(p);
    ground *= 1. - .43*film;
  }
  vec2 pitch = fwidth(p);
  vec3 room = interior < 1. ? roomColor(p,pitch)*ground : vec3(0.);
  if (interior <= 0.) {
    result = vec4(room+floorLight.rgb,0.);
    return;
  }
  vec2 st = vec2(p.x * .482 / plate.w + .5, p.y * lining / opening);
  vec2 dx = vec2(pitch.x*.482/plate.w,0.)*.75;
  vec2 dy = vec2(0.,pitch.y*lining/opening)*.75;
  vec4 skin = textureGrad(masonry,vec3(st,1.),dx,dy);
  vec2 slope = 2.*skin.rg-1.;
  vec3 l = normalize(vec3(glow.xy-p,.51+glow.z));
  float shade = clamp(1.+dot(l.xy,slope)-.32*dot(slope,slope),.34,1.58);
  vec3 base = textureGrad(surround,st,dx,dy).rgb * (.5+skin.b)*shade;
  if (detail == 2) base *= 1.-.27*reliefShadow(st,1.,l,skin.a);
  vec3 hot = textureLod(field, toUV(p), 5.).rgb;
  float plume = dot(hot, vec3(.86,.6,.43));
  float lamp = mix(light.x, light.z, st.x) + light.y * .28;
  float nearFire = 1. / (1. + 3.9 * sq(p.x) + 10. * sq(p.y - .37));
  float lux = texture(irradianceMap,st).r;
  float bounce = lamp * (.21 + nearFire * .51) + lux * 1.08 + plume * .69;
  vec3 color = base * (vec3(.061,.059,.07) + bounce * vec3(1.27,.84,.53));
  color *= 1. - .36 * smoothstep(.56, .9, length(p - vec2(0.,.42)));
  // The side walls recede into the firebox and catch raking light.
  float sides = smoothstep(.57,.82,abs(p.x)) * (1. - smoothstep(.72,.91,abs(p.x)));
  color += base * sides * vec3(.92,.51,.21) * lamp * (1. - smoothstep(.22,.68,p.y));
  // The entire bed now has depth, including the bank behind the bars.
  color *= ground;
  result = vec4(mix(room,color,interior)+floorLight.rgb,0.);
}`

export const solidVertex = barkCoordinates + bedBounce + `
layout(location=0) in vec3 pos;
layout(location=1) in vec3 tex;
uniform vec4 cutProfile; // check angles and lengths for wood, w = 3 for iron, 4 for the bed
uniform vec4 wood;
uniform sampler2D charcoal;
uniform sampler2D clinker;
uniform sampler2D emberBase;
uniform vec4 logs[28];
uniform float cuts[7];
uniform int piece;
out vec3 world;
out vec2 local;
out float thermalX;
out vec3 st;
uniform sampler2D thermal;
out vec3 radial;
out float occlusion;
out vec3 fireSide;
out vec4 nearest;
uniform highp sampler3D gases;

float radiated(vec3 p) {
  vec2 xy = (p.xy - vec2(0.,.5)) / (1.-p.z/3.1) + vec2(0.,.5);
  vec4 cell = textureLod(gases,vec3(toUV(xy),p.z+.5),0.);
  return max(0.,dot(cell.rb,vec2(.35,.84)) - .34*cell.g);
}

// Integrate the gas just outside the surface. A tongue moving behind
// the wood lights its back rim without brightening the whole front.
vec2 nearby(vec3 p,vec3 n,vec3 axis) {
  vec3 above = p + .045*n;
  vec3 lateral = cross(n,axis)*.057;
  float flux = .41*radiated(above) + .19*radiated(p + .104*n);
  flux += .2*(radiated(above + lateral) + radiated(above - lateral));
  float wash = radiated(p + .018*n);
  return vec2(flux,wash);
}

// Estimate the projected solid angle of the other logs at each vertex.
// Keeps the underside of a new billet and its contacts in shadow as it falls.
float contact(vec3 p,vec3 normal,int id,float broken) {
  float cover = 0.;
  for (int i = 0; i < 14; i++) {
    if (i == id || logs[i*2].w == 0.) continue;
    vec3 toA = logs[i*2].xyz - p;
    vec3 axis = logs[i*2+1].xyz - logs[i*2].xyz;
    float r = logs[i*2].w;
    vec3 d = toA + axis * sat(-dot(toA,axis) / dot(axis,axis));
    float inv = inversesqrt(max(1e-8,dot(d,d)));
    float attenuation = r * inv;
    float cosine = sat(dot(d,normal) * inv);
    // Let the two halves shade one another as the seam opens.
    float other = i%7 == piece ? broken : 1.;
    cover += other * min(1.,attenuation * attenuation) * (.25 + .75 * cosine);
  }
  return 1. / (1. + cover * 1.83);
}

void main() {
  fireSide = vec3(0.);
  thermalX = 0.;
  if (cutProfile.w > 2.5) {
    world = pos;
    local = vec2(0.);
    st = tex;
    radial = vec3(0.);
    occlusion = 1.;
    if (cutProfile.w > 3.5) {
      vec2 bed = vec2(pos.x/1.29+.5,.55-pos.z);
      float loss = textureLod(emberBase,bed,0.).a;
      if (tex.x < -.5) {
        // Let more light out of the seams as the chips above recede.
        float shade = textureLod(clinker,bed,3.).g;
        st.x += (-1.-st.x)*.49*loss;
        world.y += .016*(.42-shade)*(1.-smoothstep(.8,1.,tex.z));
      } else {
        radial = vec3(tex.y,sqrt(max(0.,1.-dot(tex.yz,tex.yz))),tex.z);
        st.y = radial.y;
        // Keep the original height for the chip's charred surface.
        // Stagger the settling and leave some crowns above the ash.
        st.z = pos.y;
        float delay = 1.37*fract(tex.x*47.1);
        float sink = smoothstep(delay,delay+.255,loss);
        world.y = max(.080,pos.y-(.005+.011*fract(tex.x*83.27))*sink);
      }
    }
  } else {
    float cut = cuts[piece];
    bool second = tex.x > cut;
    int id = piece + (second ? 7 : 0);
    vec4 head = logs[2*id], end = logs[2*id+1];
    vec3 axis = normalize(end.xyz - head.xyz);
    vec3 toward = normalize(cross(axis, vec3(0.,1.,0.)));
    vec3 up = cross(toward, axis);
    float roll = end.w;
    vec2 v = mat2(cos(roll),sin(roll),-sin(roll),cos(roll)) * pos.yz;
    vec3 delta = v.x * up + v.y * toward;
    radial = abs(tex.z) > .5 ? axis * sign(tex.z) : delta;
    // The two lips of the fracture share material coordinates until
    // the log parts. Keep the rim and the exposed interior watertight.
    local = tex.xy;
    float side = sign(local.x - wood.x);
    if (abs(local.x - wood.x) < .001) local.x = wood.x;
    st = tex;
    st.xy = timberUV(local,wood.w);
    thermalX = (.5+timberColumn(local.x,cut,second))/48.;
    vec2 sampleAt = vec2(thermalX, (float(piece)*16.+.5+15.*local.y)/112.);
    vec4 carbon = textureLod(thermal,sampleAt,0.);
    // Sample the same warped plate field as the surface shader.
    // Apply this before changing to end grain coordinates so the two
    // copies of each rim vertex always recede by the same distance.
    vec2 reliefUV = barkUV(st.xy,wood.w);
    vec4 plate = textureLod(charcoal,reliefUV,2.);
    float edge = smoothstep(0.,.035,min(local.y,1.-local.y));
    if (abs(tex.z) > .5) st.xy = .5 + .45 * pos.yz;
    // Lost bark follows irreversible char depth, never instantaneous heat.
    float broken = smoothstep(.245,.57,wood.z);
    float joint = 1. - smoothstep(.0,.114,abs(local.x-wood.x));
    float radius = barkRadius(plate,edge,carbon.g,broken,joint);
    float axial = second ? (pos.x-cut)/(1.-cut) : pos.x/cut;
    world = mix(head.xyz, end.xyz, axial) + delta * head.w * radius;
    // Recess the saw cut as the end chars. Use the same expression
    // on the side and the end so that their common rim stays sealed.
    float endLoss = (1.-smoothstep(.0,.063,min(local.x,1.-local.x)))
      * (1.-smoothstep(.24,.9,length(pos.yz))) * sq(carbon.g);
    world += axis * (.13*head.w*sign(.5-local.x)*endLoss);
    // The splintered inner faces cant open toward the viewer.
    float lever = sat(1. - abs(local.x-wood.x)/mix(wood.x,1.-wood.x,step(0.,side)));
    world += head.w * broken * lever * axis * side * .14*pos.z;
    vec3 normal = normalize(radial);
    occlusion = contact(world,normal,id,broken);
    fireSide.xy = detail > 0 ? nearby(world,normal,axis) : vec2(radiated(world + .044*normal));
  }
  // Interpolate the coal light over the metal and wood. Higher
  // faces receive light from a much larger area of the bed.
  if (cutProfile.w < 3.5) {
    float weight = 1.-smoothstep(.18,.51,world.y);
    fireSide.z = mix(coals,fromBed(world.xz*vec2(.96,.82)),weight);
  }
  float w = 1. - world.z / 3.1;
  vec2 p = (world.xy - vec2(0.,.5)) + vec2(0.,.5) * w;
  nearest = mix(firelight(1),firelight(p.x < 0. ? 0 : 2),sat(abs(p.x/w)*3.33));
  vec2 clip = 2. * (p - lens.zw * w) / lens.xy - w;
  // Include the near end of a log tossed from in front of the hearth.
  gl_Position = vec4(clip, -.18*world.z, w);
}`

export const solid = `
in vec3 world;
in vec2 local;
in float thermalX;
in vec3 st;
uniform sampler2D thermal;
uniform sampler2D emberBed;
uniform int piece;
in vec3 radial;
in float occlusion;
in vec3 fireSide;
in vec4 nearest;
out vec4 result;
uniform vec4 cutProfile; // check angles and lengths for wood, w = 3 for iron, 4 for the bed
uniform vec4 wood; // fracture coordinate, temperature, settling, seed
uniform sampler2D charcoal;
uniform sampler2D timber;
uniform sampler2D clinker;
uniform sampler2D mineral;

${ashMargin}
${woodSurface}
void main() {
  vec3 n = normalize(cross(dFdx(world), dFdy(world)));
  vec2 p = (world.xy - vec2(0.,.5)) / (1. - world.z / 3.1) + vec2(0.,.5);
  vec3 plume = textureLod(field, toUV(p), 4.).rgb;
  float lit = dot(plume, vec3(.92,.82,.66));
  // Interpolate the local lobe of the flame along the pile. Its changing
  // position casts a moving highlight across the metal and bark.
  vec3 toGas = nearest.xyz - world;
  vec3 direction = toGas * inversesqrt(max(.0001,dot(toGas,toGas)));
  float lamp = .22 * power + .103 * coals + .55 * nearest.w;
  vec3 fireColor = vec3(1.,.49,.19);
  if (cutProfile.w > 3.5) {
    // Anchor the changing light to the topography of the bed.
    vec2 bed = vec2(world.x/1.29+.5,.55-world.z);
    vec4 ash = noise4(world.xz * vec2(5.,6.));
    float grain = noise4(world.xz * 15.).b;
    vec4 deposit = textureLod(emberBed,bed,0.);
    // The thin crust follows passing flames. The core stays hot
    // longer and only the hottest parts shine through ash.
    float pulse = smoothstep(.081,.59,deposit.a);
    float embers = coals*(.502 + .76*deposit.r + .25*(pulse-.51) + .68*deposit.b);
    float residue = .49*(deposit.g-.45)+.12*(.5-pulse);
    float direct = (1.-.47*deposit.r)*nearest.w / (.61 + 2.7*dot(toGas,toGas));
    if (st.x < -.5) {
      vec3 c = texture(clinker,bed).rgb;
      float front = smoothstep(.68,1.,st.z);
      float crust = smoothstep(.42,.84,.47*st.y+.53*grain+.19*front-.27*c.g+residue);
      float glow = embers*(1.04 + .65*(pulse-.48) + .42*(ash.g-.5)) * (1.-.77*front);
      vec3 color = c * vec3(1.22,.91,.68)*glow;
      color += vec3(.36,.13,.021)*glow*glow*(.65+c.r);
      float diffuse = direct*sat(dot(n,direction));
      color *= .76 + .29*diffuse + .16*st.y;
      vec3 gray = vec3(.27,.23,.215)*(.09+.52*lamp+.23*lit+vec3(1.,.78,.59)*diffuse);
      color = mix(color,gray,.84*crust);
      color += .084*c*(.43+lamp);
      color *= 1.+.39*(st.x+1.);
      vec3 lip = vec3(.10,.055,.032)*lamp;
      if (st.z > .82 && detail > 0) {
        float ash;
        vec4 dust = noise4(world.xz*vec2(5.,2.5));
        lip = ashTone(world.xz,dust,ash)*(.84+.14*(st.x+1.));
      }
      color = mix(color,lip,smoothstep(detail > 0 ? .825 : .90,1.,st.z));
      result = vec4(color,(world.z+.65)/1.4);
      return;
    }
    vec3 flake = normalize(mix(n,radial,.33));
    float top = max(0.,flake.y);
    float dust = smoothstep(.29,.82,.53*ash.x+.47*grain+.19*top-.16*st.x+residue);
    float heat = sat(st.x + .49*pulse + .23*ash.y - .39*top - .32*grain) * embers;
    float diffuse = direct*sat(dot(flake,direction));
    vec3 color = vec3(.047,.035,.032) + vec3(.61,.54,.47) * top * dust * .44;
    color *= (.15 + .42*lamp + .41*lit + vec3(1.33,.87,.56)*diffuse) * (.48 + .81*ash.w);
    // These chips have the same cracked skin as the parent wood.
    // Tilt the grain to leave a continuous pattern over the crown.
    float bias = (fract(st.x*47.1)-.5)*2.1;
    vec2 face = mat2(1.,bias,-bias,1.)*(world.xz*vec2(.97,1.72) + st.z*vec2(.67,-1.77));
    vec2 crustUV = face + st.x*vec2(.87,.19) + .012*ash.zw + .004*grain;
    vec4 plate = textureGrad(charcoal,fract(crustUV),dFdx(face),dFdy(face));
    float recess = 1.-.86*dust*top;
    float rim = smoothstep(.76,1.,length((world.xz-vec2(0.,.028))/vec2(.609,.405)));
    float rear = 1.-smoothstep(-.21,.08,world.z);
    heat *= 1.-(.58-.39*rear)*rim;
    float crack = sat(.96*plate.r+.26*(1.-plate.a))*smoothstep(.13,.75,ash.b);
    color *= .27 + 1.51*plate.g + .89*plate.b;
    float scar = (.61+.45*plate.g+.37*plate.b+.64*crack)*heat;
    scar += (.235+.53*crack)*embers*(1.-.73*rim);
    vec3 glow = vec3(1.28,.37,.064)*vec3(1.,scar,scar*scar);
    color += glow*scar*scar*recess;
    color *= (.46 + .54*smoothstep(.0,.62,st.y)) * mix(1.,.74,rim) + rear*.26;
    // A residue of powder covers the lower edges of loose fragments.
    float buried = (1.-smoothstep(.081,.086,world.y))*rim;
    color = mix(color,vec3(.095,.056,.035)*lamp*(.54+.75*grain),.75*buried);
    result = vec4(color,(world.z+.65)/1.4);
    return;
  }
  if (cutProfile.w > 2.5) {
    // Keep pitting attached to the forged surface as the view moves.
    // Turn the hammer marks off the axes and break up their edges.
    vec2 metal = mat2(.8,-.6,.6,.8)*(world.xy+world.z*vec2(.57,.79));
    vec4 marks = noise4(metal*2.71);
    vec2 grainUV = metal*vec2(1.57,1.28)+.008*(marks.xy-.5);
    float pits = texture(mineral,grainUV).r;
    float pores = texture(mineral,grainUV*2.83).r;
    float scale = .57*marks.z+.43*marks.x;
    float grit = noise4(metal*14.7+.042*marks.xy).b;
    vec3 face = n;
    if (detail > 0) {
      float height = .00048*pits+.000142*pores;
      vec3 along = dFdx(world), across = dFdy(world);
      vec3 a = cross(across,n), b = cross(n,along);
      vec3 slope = (dFdx(height)*a+dFdy(height)*b)/max(1e-9,dot(along,a));
      face = normalize(n-slope*inversesqrt(1.+28.*dot(slope,slope)));
    }
    vec3 dir = normalize(vec3(-world.x, .42 - world.y, -.29) + 1.7 * toGas);
    float edge = 1. - abs(n.z);
    float reflectance = .03 + .022 * scale + .33 * max(0.,dot(face,dir)) + .42 * edge;
    float bounce = .17 * max(0.,-n.y) + .24 * max(0.,n.y);
    float dapple = .55 + .32 * scale + .16 * grit;
    float forge = (reflectance + bounce) * (lit * .61 + lamp * .69);
    vec3 eye = normalize(vec3(0.,.5,3.1) - world);
    // Patches of iron oxide soften the glancing highlight.
    float oxide = sat(.66*scale+.83*pits-.175);
    float gloss = pow(sat(dot(reflect(-dir,face),eye)),21.) * nearest.w;
    float fleck = sat(.02+.45*pits+.57*pores+.13*grit);
    vec3 finish = mix(vec3(.034,.033,.036),vec3(.074,.04,.028),oxide);
    vec3 iron = dapple * (finish + forge * fireColor) * (.21+1.09*fleck);
    iron += vec3(.68,.44,.23) * gloss * (1.23-.77*oxide);
    iron += vec3(.068,.044,.028)*fleck*lamp*edge;
    float rim = sat(dot(n,vec3(0.,-.73,.68)));
    float bedLight = fireSide.z*(.043+.455*sq(sq(rim)))*sat(.61-n.y);
    float worn = .24+.23*grit+.49*pits+.61*pores;
    iron += vec3(1.,.36,.095)*bedLight*worn;
    iron += vec3(.17,.071,.029)*fireSide.z*(1.-st.x)*(worn-.08);
    iron *= .42 + .58 * smoothstep(.12,.37,world.z);
    iron *= .26+.74*smoothstep(.081,.088,world.y);
    result = vec4(iron,(world.z+.65)/1.4);
    return;
  }
  vec3 color = billetColor(n,direction,lamp,lit);
  result = vec4(color,(world.z+.65)/1.4);
}`
