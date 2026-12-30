import { woodSurface } from './wood.js'

// Two screen-spanning strips meet along the lintel. Below it the room
// sits behind the wood. Above it the arch covers even a falling log.
// Both draws can reject hidden fragments before shading the wood or wall.
export const roomVertex = `
out vec2 uv;
uniform vec4 plate;
uniform float opening;
uniform float arch;
void main() {
  bool above = gl_InstanceID == 1;
  float x = float(gl_VertexID/2)/64.;
  float p = x*lens.x + lens.z;
  float top = sat((opening - arch*sq(p/plate.w) - lens.w)/lens.y);
  float y = gl_VertexID%2 == 0 ? (above ? top : 0.) : (above ? 1. : top);
  uv = vec2(x,y);
  gl_Position = vec4(2.*uv-1.,above ? -.999 : .999,1.);
}`

// The opaque pass writes lit surface color and the actual surface depth.
// Sampling the live temperature map lights the walls and billet edges without
// baking the brightness of any scene into the fire itself.
export const room = `
in vec2 uv;
out vec4 result;
uniform sampler2D surround;
uniform sampler2D clinker;
uniform sampler2D irradianceMap;
uniform sampler2D exterior;
uniform sampler2D roomLight;
uniform vec4 plate;
uniform float opening;
uniform float lining;
uniform float arch;

vec3 roomColor(vec2 p) {
  vec2 st = plate.xy + p * vec2(.5625,1.) * plate.z;
  vec3 diffuse = texture(exterior,st).rgb;
  vec4 lighting = textureLod(roomLight,st,0.);
  vec3 soft = textureLod(roomLight,st,3.1).rgb;
  lighting.rgb = mix(lighting.rgb,soft,vec3(.79,.34,.52));
  // Microrelief on mortar joints, stone and polished iron. Keep the bevels
  // sharp even though the room's indirect light is solved on a coarser grid.
  vec2 texel = vec2(1./1672.,1./941.);
  vec2 slope = vec2(texture(exterior,st + texel * vec2(1.,0.)).g,
                    texture(exterior,st + texel * vec2(0.,1.)).g) - diffuse.g;
  float relief = dot(slope,normalize(vec2(-p.x+.1,.14-p.y))) * 1.5;
  float key = smoothstep(.06,.34,diffuse.r);
  float side = .5 + .5 * clamp(p.x,-1.,1.);
  float ambient = mix(light.x,light.z,side) * .215;
  float shade = clamp(1.+relief,.65,1.32);
  vec3 indirect = vec3(.142,.147,.186) + ambient * vec3(1.,.78,.66)
    + lighting.b * vec3(1.52,1.09,.83);
  vec3 lit = diffuse * (indirect + shade * vec3(1.45,.94,.54) * lighting.r);
  lit += vec3(.93,.57,.26) * lighting.g * (.25 + .75 * key);
  float spec = smoothstep(.45,.93,diffuse.g) * light.y;
  lit += vec3(.46,.29,.14) * spec * (.65 + 1.2 * lighting.b);
  // A blurred, inverted reflection over the projecting hearthstone.
  if (lighting.a > .01 && abs(p.x) < .94) {
    vec2 reflected = vec2(p.x*(1.14 + .45*p.y),.23 - 3.55*p.y);
    reflected += slope*.17;
    vec3 flame = textureLod(field,toUV(reflected),detail == 0 ? 4. : 5.).rgb;
    float glass = dot(flame,vec3(.54,.41,.46)) + coals * .13;
    float edge = 1. - smoothstep(.28,.88,abs(p.x));
    lit += lighting.a * edge * glass * vec3(1.,.42,.13) * (.57 + diffuse.r);
  }
  return lit * (1. - .34 * smoothstep(.28,.73,length(st - .5)));
}
void main() {
  vec2 p = view(uv);
  float lintel = opening - arch * sq(p.x / plate.w);
  float edgeDist = min(min(p.y,lintel - p.y),plate.w - abs(p.x));
  float interior = smoothstep(.0,.052,edgeDist);
  vec3 room = interior < 1. ? roomColor(p) : vec3(0.);
  if (interior <= 0.) {
    result = vec4(room,0.);
    return;
  }
  vec2 st = vec2(p.x * .482 / plate.w + .5, p.y * lining / opening);
  vec3 base = texture(surround, st).rgb;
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
  if (p.y > .274 || abs(p.x) > .782) {
    result = vec4(mix(room,color,interior),0.);
    return;
  }
  // A pile of hot fragments, with a varying silhouette and independent
  // variations in heat. The silver ash stays neutral as the bed cools.
  vec2 bed = vec2(p.x / 1.38 + .5, (p.y - .004) * 3.74);
  vec3 coal = texture(clinker, bed).rgb;
  vec4 rough = noise4(p * 1.7);
  float edge = length((bed - vec2(.5,.45)) * vec2(2.05,1.95));
  edge += .135 * (rough.z - .5) + .14 * (rough.x - .5) - coal.r * .095;
  float mask = 1. - smoothstep(.8,1.03,edge);
  float pulse = noise4(1.23 * p + vec2(.032, -.041) * t).y - .5;
  float heat = coals * (.68 + .42 * pulse + .62 * nearFire + .31 * (rough.y - .5));
  float carbon = dot(coal, vec3(.18,.48,.34));
  vec3 cold = vec3(.42,.38,.37) * carbon * (.18 + lamp);
  vec3 ember = coal * vec3(1.26,1.04,.79) * heat;
  ember += vec3(.28,.11,.016) * smoothstep(.52, 1.03, coal.r) * heat * heat;
  float mound = smoothstep(.6,1.,edge);
  float shade = smoothstep(.0,.145,p.y) * .35 + .72 - .64 * mound;
  float scatter = smoothstep(.3,.86,coal.r) * heat * heat;
  ember += vec3(.24,.174,.043) * scatter + vec3(.24,.063,.009) * heat;
  color = mix(color * (1. - .43 * mask), max(cold, ember) * shade, mask);
  float foot = length((vec2(abs(p.x),p.y) - vec2(.57,.026)) * vec2(11.,43.));
  color *= 1. - .79 * (1. - smoothstep(0.,1.,foot));
  result = vec4(mix(room,color,interior),0.);
}`

export const solidVertex = `
layout(location=0) in vec3 pos;
layout(location=1) in vec3 tex;
uniform vec4 cutProfile; // check angles and lengths for wood, w = 3 for iron, 4 for the bed
uniform vec4 wood;
uniform sampler2D charcoal;
uniform sampler2D clinker;
uniform vec4 logs[28];
uniform float cuts[7];
uniform int piece;
out vec3 world;
out vec2 local;
out vec3 st;
uniform sampler2D thermal;
out vec3 radial;
out float occlusion;
out vec2 fireSide;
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
float contact(vec3 p,vec3 normal) {
  float cover = 0.;
  for (int i = 0; i < 14; i++) {
    if (i%7 == piece || logs[i*2].w == 0.) continue;
    vec3 toA = logs[i*2].xyz - p;
    vec3 axis = logs[i*2+1].xyz - logs[i*2].xyz;
    float r = logs[i*2].w;
    vec3 d = toA + axis * sat(-dot(toA,axis) / dot(axis,axis));
    float attenuation = r / max(.0001, length(d));
    float cosine = sat(dot(d,normal) / max(.0001,length(d)));
    cover += min(1.,attenuation * attenuation) * (.25 + .75 * cosine);
  }
  return 1. / (1. + cover * 1.83);
}

void main() {
  fireSide = vec2(0.);
  if (cutProfile.w > 2.5) {
    world = pos;
    local = vec2(0.);
    st = tex;
    radial = vec3(0.);
    occlusion = 1.;
    if (tex.x < -.5) {
      float shade = textureLod(clinker,vec2(pos.x/1.29+.5,.55-pos.z),3.).g;
      world.y += .016*(.42-shade)*(1.-smoothstep(.8,1.,tex.z));
    } else if (cutProfile.w > 3.5) {
      radial = vec3(tex.y,sqrt(max(0.,1.-dot(tex.yz,tex.yz))),tex.z);
      st.y = radial.y;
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
    st.xy = local * vec2(.58 + wood.w * .22,.64) + vec2(wood.w * .17, .03 + .32 * fract(wood.w * 4.7));
    if (wood.w > .54) st.y = 1. - st.y;
    if (fract(wood.w * 6.) > .5) st.x = 1. - st.x;
    vec2 sampleAt = vec2((.5+47.*sat(local.x))/48., (float(piece)*16.+.5+15.*local.y)/112.);
    vec4 carbon = textureLod(thermal,sampleAt,0.);
    // Sample the same warped plate field as the surface shader.
    // Apply this before changing to end grain coordinates so the two
    // copies of each rim vertex always recede by the same distance.
    vec2 reliefUV = st.xy;
    if (detail > 0) {
      reliefUV += vec2(.049,.029)*(noise4(st.xy*vec2(.82,.66)+wood.w).xy-.5);
      reliefUV += vec2(.006,.004)*(noise4(st.xy*vec2(2.13,2.7)).zw-.5);
    }
    vec4 plate = textureLod(charcoal,reliefUV,2.);
    float edge = smoothstep(0.,.035,min(local.y,1.-local.y));
    float relief = (plate.g - .39)*edge;
    if (abs(tex.z) > .5) st.xy = .5 + .45 * pos.yz;
    // Lost bark follows irreversible char depth, never instantaneous heat.
    float broken = smoothstep(.245,.57,wood.z);
    float joint = 1. - smoothstep(.0,.114,abs(local.x-wood.x));
    float spall = edge*sat(1.12*plate.r+.69*plate.b-.32*plate.a);
    float shrink = (.078 + .075*spall + joint*.129*broken) * carbon.g * carbon.g;
    float radius = 1.024 + (.168+.17*broken)*relief*carbon.g - shrink;
    float axial = second ? (pos.x-cut)/(1.-cut) : pos.x/cut;
    world = mix(head.xyz, end.xyz, axial) + delta * head.w * radius;
    // The splintered inner faces cant open toward the viewer.
    float lever = sat(1. - abs(local.x-wood.x)/mix(wood.x,1.-wood.x,step(0.,side)));
    world += head.w * broken * lever * axis * side * .14*pos.z;
    vec3 normal = normalize(radial);
    occlusion = contact(world,normal);
    fireSide = detail > 0 ? nearby(world,normal,axis) : vec2(radiated(world + .044*normal));
  }
  float w = 1. - world.z / 3.1;
  vec2 p = (world.xy - vec2(0.,.5)) + vec2(0.,.5) * w;
  nearest = mix(firelight(1),firelight(p.x < 0. ? 0 : 2),sat(abs(p.x/w)*3.33));
  vec2 clip = 2. * (p - lens.zw * w) / lens.xy - w;
  gl_Position = vec4(clip, -world.z, w);
}`

export const solid = `
in vec3 world;
in vec2 local;
in vec3 st;
uniform sampler2D thermal;
uniform int piece;
in vec3 radial;
in float occlusion;
in vec2 fireSide;
in vec4 nearest;
out vec4 result;
uniform vec4 cutProfile; // check angles and lengths for wood, w = 3 for iron, 4 for the bed
uniform vec4 wood; // fracture coordinate, temperature, settling, seed
uniform sampler2D charcoal;
uniform sampler2D timber;
uniform sampler2D clinker;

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
  float lamp = .65 * mix(light.x,light.z,p.x + .5) + .36 * nearest.w;
  vec3 fireColor = vec3(1.,.49,.19);
  if (cutProfile.w > 3.5) {
    vec4 ash = noise4(p * vec2(6.,13.));
    float grain = noise4(p * 23.).b;
    float pulse = noise4(p * 1.84 + vec2(.031,-.019)*t).r;
    if (st.x < -.5) {
      vec2 bed = vec2(world.x/1.29+.5,.55-world.z);
      vec3 c = texture(clinker,bed).rgb;
      float front = smoothstep(.68,1.,st.z);
      float crust = smoothstep(.42,.84,.47*st.y+.53*grain+.19*front-.27*c.g);
      float glow = coals*(1.04 + .61*(pulse-.5) + .42*(ash.g-.5)) * (1.-.77*front);
      vec3 color = c * vec3(1.22,.91,.68)*glow;
      color += vec3(.36,.13,.021)*glow*glow*(.65+c.r);
      color *= .73 + .4*abs(n.z) + .16*st.y;
      color = mix(color,vec3(.31,.27,.25)*(.09+lamp+.42*lit),.72*crust);
      color += .084*c*(.43+lamp);
      color = mix(color,vec3(.17,.077,.038)*lamp,smoothstep(.94,1.,st.z));
      result = vec4(color,(world.z+.65)/1.4);
      return;
    }
    vec3 flake = normalize(mix(n,radial,.72));
    float top = max(0.,flake.y);
    float dust = smoothstep(.29,.82,.53*ash.x+.47*grain+.19*top-.16*st.x);
    float heat = sat(st.x + .35*pulse + .16*ash.y - .23*top - .26*grain) * coals;
    vec3 color = vec3(.047,.035,.032) + vec3(.76,.64,.56) * top * dust * .44;
    color *= (.18 + .67*lamp + .63*lit) * (.62 + .54*ash.w);
    vec2 bed = vec2(p.x / 1.38 + .5,(p.y - .004) * 3.98);
    vec3 shard = texture(clinker,bed + vec2(.07 * st.x, .28 + .046 * st.y)).rgb;
    float recess = 1.-.74*dust*top;
    color += shard * vec3(1.05,.79,.59) * (.17 * coals + heat) * recess;
    color += vec3(.75,.33,.1) * heat * heat * vec3(1., heat, heat * heat) * recess;
    color += vec3(.38,.161,.033) * heat * smoothstep(.38,.95,ash.g + .42 * heat);
    color *= .67 + .33 * smoothstep(0.,.44,st.y);
    result = vec4(color,(world.z+.65)/1.4);
    return;
  }
  if (cutProfile.w > 2.5) {
    vec3 grit = noise4(p * 13.).xyz;
    float scale = noise4(p * 3.7).z;
    vec3 dir = normalize(vec3(-world.x, .42 - world.y, -.29) + 1.7 * toGas);
    float edge = 1. - abs(n.z);
    float reflectance = .036 + .012 * scale + .38 * max(0.,dot(n,dir)) + .49 * edge;
    float bounce = .17 * max(0.,-n.y) + .24 * max(0.,n.y);
    float dapple = .44 + .38 * scale + .59 * grit.z;
    float forge = (reflectance + bounce) * (lit * .61 + lamp * .69);
    vec3 eye = normalize(vec3(0.,.5,3.1) - world);
    float gloss = pow(sat(dot(reflect(-dir,n),eye)),17.) * nearest.w;
    float oxide = texture(charcoal,fract(world.xy*vec2(.76,1.44)+world.z+.5)).g;
    vec3 iron = dapple * (vec3(.025,.021,.025) + forge * fireColor) * (.58+.91*oxide);
    iron += vec3(.63,.39,.21) * gloss * (.51 + .76 * grit.x);
    iron += vec3(.17,.071,.029)*coals*(1.-st.x)*(.33+grit.b);
    iron *= .42 + .58 * smoothstep(.12,.37,world.z);
    result = vec4(iron,(world.z+.65)/1.4);
    return;
  }
  vec3 color = billetColor(n,direction,lamp,lit);
  result = vec4(color,(world.z+.65)/1.4);
}`
