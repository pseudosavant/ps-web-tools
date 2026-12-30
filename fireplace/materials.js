// The opaque pass writes lit surface color plus a flame occlusion index.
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
uniform vec4 head;
uniform vec4 tail;
uniform vec4 wood;
uniform sampler2D charcoal;
uniform vec4 logs[14];
uniform int piece;
out vec3 world;
out vec2 local;
out vec3 st;
uniform sampler2D thermal;
out vec3 radial;
out float occlusion;

// Estimate the projected solid angle of the other logs at each vertex.
// Keeps the underside of a new billet and its contacts in shadow as it falls.
float contact(vec3 p,vec3 normal) {
  float cover = 0.;
  for (int i = 0; i < 7; i++) {
    if (i == piece) continue;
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
  if (tail.w > 2.5) {
    world = pos;
    local = vec2(0.);
    st = tex;
    radial = vec3(0.);
    occlusion = 1.;
  } else {
    vec3 axis = normalize(tail.xyz - head.xyz);
    vec3 toward = normalize(cross(axis, vec3(0.,1.,0.)));
    vec3 up = cross(toward, axis);
    float roll = (wood.w - .5) * .82 + .23 * wood.z;
    vec2 v = mat2(cos(roll),sin(roll),-sin(roll),cos(roll)) * pos.yz;
    vec3 delta = v.x * up + v.y * toward;
    radial = abs(tex.z) > .5 ? axis * tex.z : delta;
    st = tex;
    st.xy = tex.xy * vec2(.58 + wood.w * .22,.64) + vec2(wood.w * .17, .03 + .32 * fract(wood.w * 4.7));
    if (wood.w > .54) st.y = 1. - st.y;
    if (fract(wood.w * 6.) > .5) st.x = 1. - st.x;
    local = tex.xy;
    vec2 sampleAt = vec2((.5+47.*sat(local.x))/48., (float(piece)*16.+.5+15.*local.y)/112.);
    vec4 carbon = textureLod(thermal,sampleAt,0.);
    float relief = textureLod(charcoal, st.xy, 2.).g - .39;
    relief *= smoothstep(0.,.035,min(local.y,1.-local.y));
    if (abs(tex.z) > .5) st.xy = .5 + .45 * pos.yz;
    // Recede into hot patches at the surface as the earlywood burns away.
    float shrink = .10 * carbon.g * carbon.r;
    world = mix(head.xyz, tail.xyz, pos.x) + delta * head.w * (1.024 + .16 * relief * carbon.g - shrink);
    occlusion = contact(world,normalize(radial));
  }
  float w = 1. - world.z / 3.1;
  vec2 p = (world.xy - vec2(0.,.5)) + vec2(0.,.5) * w;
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
out vec4 result;
uniform vec4 head;
uniform vec4 tail;
uniform vec4 wood; // char, temperature, settling, seed
uniform float opening;
uniform float arch;
uniform vec4 plate;
uniform sampler2D charcoal;
uniform sampler2D timber;
uniform sampler2D clinker;

void main() {
  vec3 n = normalize(cross(dFdx(world), dFdy(world)));
  vec2 p = (world.xy - vec2(0.,.5)) / (1. - world.z / 3.1) + vec2(0.,.5);
  if (p.y > opening - arch * sq(p.x / plate.w)) discard;
  vec3 plume = textureLod(field, toUV(p), 4.).rgb;
  float lit = dot(plume, vec3(.92,.82,.66));
  // Interpolate the local lobe of the flame along the pile. Its changing
  // position casts a moving highlight across the metal and bark.
  vec4 nearest = mix(firelight(1),firelight(p.x < 0. ? 0 : 2),sat(abs(p.x)*3.33));
  vec3 toGas = nearest.xyz - world;
  vec3 direction = toGas * inversesqrt(max(.0001,dot(toGas,toGas)));
  float lamp = .65 * mix(light.x,light.z,p.x + .5) + .36 * nearest.w;
  vec3 fireColor = vec3(1.,.49,.19);
  if (tail.w > 3.5) {
    vec4 ash = noise4(p * vec2(6.,13.));
    float grain = noise4(p * 23.).b;
    float pulse = noise4(p * 1.84 + vec2(.031,-.019)*t).r;
    float heat = sat(st.x + .34 * pulse + .16 * ash.y - .18 * st.y - .21 * grain) * coals;
    float dust = smoothstep(.31,.83,st.z + .13 * ash.x) * (.26 + .74 * grain);
    float top = max(0.,n.y);
    vec3 color = vec3(.039,.032,.027) + vec3(.82,.61,.51) * top * dust * .59;
    color *= (.13 + lamp + lit) * (.64 + .45 * ash.w);
    vec2 bed = vec2(p.x / 1.38 + .5,(p.y - .004) * 3.98);
    vec3 shard = texture(clinker,bed + vec2(.07 * st.x, .28 + .046 * st.y)).rgb;
    color += shard * vec3(1.05,.89,.75) * (.23 * coals + heat);
    color += vec3(.75,.33,.1) * heat * heat * vec3(1., heat, heat * heat);
    color += vec3(.33,.161,.033) * heat * smoothstep(.38,.95,ash.g + .42 * heat);
    color *= .6 + .4 * smoothstep(0.,.28,st.y);
    result = vec4(color,.3333);
    return;
  }
  if (tail.w > 2.5) {
    vec3 grit = noise4(p * 13.).xyz;
    float scale = noise4(p * 3.7).z;
    vec3 dir = normalize(vec3(-world.x, .42 - world.y, -.29) + 1.7 * toGas);
    float edge = 1. - abs(n.z);
    float reflectance = .036 + .012 * scale + .38 * max(0.,dot(n,dir)) + .49 * edge;
    float bounce = .17 * max(0.,-n.y) + .24 * max(0.,n.y);
    float dapple = .44 + .38 * scale + .59 * grit.z;
    float forge = (reflectance + bounce) * (lit * .72 + lamp * .77);
    vec3 eye = normalize(vec3(0.,.5,3.1) - world);
    float gloss = pow(sat(dot(reflect(-dir,n),eye)),19.) * nearest.w;
    vec3 iron = dapple * (vec3(.023,.021,.025) + forge * fireColor);
    iron += vec3(.55,.37,.21) * gloss * (.6 + .81 * grit.x);
    iron *= .42 + .58 * smoothstep(.12,.37,world.z);
    result = vec4(iron,world.z > .27 ? 1. : .3333);
    return;
  }
  // Each point keeps its history as the log rolls. On the end grain,
  // continue the hot shell around the edge and keep the heartwood cooler.
  vec2 bark = local;
  float cutEnd = abs(st.z);
  if (cutEnd > .5) bark.y = fract(atan(st.x - .5,.5 - st.y + .00001) * .15915494);
  vec2 sampleAt = vec2((.5+47.*sat(bark.x))/48., (float(piece)*16.+.5+15.*bark.y)/112.);
  vec4 skin = textureLod(thermal,sampleAt,0.);
  vec4 fleck = noise4(st.xy * vec2(2.1,1.32));
  vec4 grain = noise4(st.xy * vec2(.61,.43) + wood.w);
  vec2 cut = st.xy + .009 * (fleck.xy - .5) + .035 * (grain.xy - .5);
  vec3 rough = texture(charcoal, cut).rgb;
  vec3 raw = texture(timber, cut).rgb;
  float ridges = rough.g;
  if (abs(st.z) > .5) {
    vec2 local = st.xy - vec2(.5,.5);
    float rings = sin((length(local) + .025 * fleck.x + .008 * fleck.z) * 234.);
    raw = mix(raw, vec3(.58,.39,.22), .54) * (.93 + .14 * rings);
    ridges *= .75 + .19 * rings;
  }
  vec3 normal = normalize(mix(normalize(radial), n, .27));
  if (detail > 0) {
    // Perturb the cylinder normal with the measured surface gradient.
    // Tangent lengths come from the projected geometry, including end caps.
    vec3 dx = dFdx(world), dy = dFdy(world);
    vec3 rx = cross(dy,normal), ry = cross(normal,dx);
    float height = mix(raw.g,ridges,skin.g) * .00175;
    float det = dot(dx,rx);
    vec3 slope = (dFdx(height)*rx + dFdy(height)*ry) * sign(det);
    normal = normalize(normal - slope / max(.0000001,abs(det)));
  }
  float lower = sat(.5 - .59 * normal.y);
  float rim = pow(1. - abs(normal.z), 2.);
  float end = smoothstep(.78,1.1,length(st.xy - .5) * 2.) * abs(st.z);
  float checking = 1. - smoothstep(.023, .19, ridges + .118 * (fleck.z - .46));
  float channel = textureLod(charcoal,cut,4.5).g;
  checking *= .2 + .8 * smoothstep(.08,.32,channel);
  float age = skin.g * 1.06 + .31 * (grain.x-.5) + .17 * (fleck.g-.5) + .06 * lower;
  float charred = smoothstep(.38,.74,age);
  float flake = smoothstep(.46, .82, ridges) * (.35 + .65 * grain.b);
  float incidence = max(0., dot(normal, direction));
  float uplight = lower * lower * coals * 1.2;
  vec3 albedo = mix(raw * .49, vec3(.026 + .54 * ridges * ridges + .28 * flake), charred);
  float ash = smoothstep(.04,.47, skin.b * (.74 + .56 * fleck.b));
  vec3 chalk = vec3(.64,.59,.56) * (.27 + .69 * ridges + .16 * fleck.w);
  albedo = mix(albedo,chalk,ash * (.86 - .76 * checking));
  float irradiance = lamp * (.31 + incidence * .87) + uplight + .64 * lit + rim * .94 * lamp + .45 * skin.a;
  vec3 color = albedo * (vec3(.09,.085,.09) + irradiance * vec3(1.,.59,.34));
  color += rim * rim * fireColor * (lit * .38 + lamp * .11) * (.5 + fleck.z);
  color *= .13 + .87 * occlusion;
  color *= 1. - .54 * abs(st.z);
  // Fissures are hottest at the edges and underside of a log. The charcoal
  // covering it remains opaque except where the shell has actually split.
  float hot = .25 * grain.y + .33 * fleck.y + .62 * lower + .18 * rim + .29 * lit + .26 * end;
  hot += .12 * (noise4(st.xy * .8 + vec2(t*.035, wood.w)).z - .5);
  float temp = smoothstep(.36,.99,skin.r) * charred;
  float glow = smoothstep(.25, 1.04, hot + .25 * skin.a) * temp * (1. - .38 * ash);
  float cracks = checking * glow * (.28 + .88 * grain.z + .44 * fleck.x);
  cracks *= 1. - .69 * abs(st.z);
  color += vec3(1.72,.74,.118) * cracks * vec3(1.,cracks,cracks*cracks);
  color += vec3(.51,.092,.012) * glow * (1. - smoothstep(.08,.39,channel)) * grain.x;
  color += vec3(1.,.22,.036) * glow * glow * (.075 + .83 * flake + .55 * rim);
  color += vec3(.42,.14,.021) * lower * lower * (rim + .26) * coals * (.6 + .5 * fleck.y);
  result = vec4(color, tail.w / 3.);
}`
