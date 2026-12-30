// Dimensions are in hearth heights. Keep the material anchored to the log
// as it rolls, so the same split can heat up, open and cool again.
export const woodSurface = `
const float shellRelief = 1.;
const float splitWidth = .67;
const float emberGain = .82;
const float ashGain = 1.;

vec3 billetColor(vec3 geometric, vec3 direction, float lamp, float lit) {
  vec2 bark = local;
  float cap = min(1.,abs(st.z));
  float broken = smoothstep(.245,.57,wood.z);
  float endGrain = step(1.5,abs(st.z));
  float radius = length(st.xy - .5) / .45;
  if (cap > .5) bark.y = fract(atan(st.x - .5,.5 - st.y + .00001) * .15915494);
  vec2 sampleAt = vec2((.5+47.*sat(bark.x))/48., (float(piece)*16.+.5+15.*bark.y)/112.);
  vec4 skin = textureLod(thermal,sampleAt,0.);
  vec3 base = normalize(mix(normalize(radial), geometric, .29));
  float lower = sat(.51 - .62 * base.y);
  float rim = sq(1. - abs(base.z));
  float shell = 1. - (cap-endGrain) * (1. - smoothstep(.46,.96,radius));

  // Warp the charcoal along the grain. Differentiate the black troughs
  // between plates from soot on an otherwise continuous, dark surface.
  vec4 grain = noise4(st.xy * vec2(.82,.66) + wood.w);
  vec4 fleck = noise4(st.xy * vec2(2.13,2.7));
  vec2 cut = st.xy + vec2(.049,.029) * (grain.xy - .5)
    + vec2(.006,.004) * (fleck.zw - .5);
  vec3 raw = texture(timber,cut).rgb;
  float scale = texture(charcoal,cut).g;
  float plateHeight = textureLod(charcoal,cut,2.45).g;
  float bank = textureLod(charcoal,cut,4.6).g;
  // The outer layer breaks into smaller, thinner scales. Offset and bend
  // their seams relative to the deep checks to leave islands of overhang.
  float chips = scale;
  if (detail > 0) {
    vec2 fine = vec2(2.64,1.97)*cut + vec2(.24,.82) * wood.w + .064*(grain.zw-.5);
    chips = texture(charcoal,abs(fract(.5*fine)*2.-1.),-.56).g;
  }
  float pits = 1. - smoothstep(.035,.17,chips);
  float age = skin.g + .32 * (grain.r-.5) + .17 * (fleck.g-.5) + .065 * lower;
  age -= .36 * (1. - shell);
  float charred = smoothstep(.26,.62,age);
  float fracture = broken * (1. - smoothstep(.004,.052,abs(bark.x-wood.x)));
  float groove = 1. - smoothstep(.044,.215,plateHeight);
  float check = 1. - smoothstep(.045,.32,(scale+.014) / (.117+bank));
  check *= smoothstep(.053,.21,bank) * shell * charred;

  // A drying split follows one fibre bundle into the end grain. Heat
  // advances its tip. Local chips interrupt the lip at much finer scales.
  float split = 0.;
  if (detail > 0) {
    vec4 fibre = noise4(vec2(.9 * bark.x,wood.w));
    float fromEnd = wood.w > .5 ? bark.x : 1. - bark.x;
    float path = .27 + .46 * fract(wood.w * 5.37) + .029 * (fibre.g-.5)
      + .006 * (fibre.b-.5) + .004 * (fleck.z-.5);
    float distanceToSplit = abs(bark.y-path) * mix(1.,radius,cap);
    float width = (.0065 + .0032 * fibre.a - .004 * raw.g) * splitWidth;
    width *= smoothstep(-.15,.37,.17 + .85 * skin.g - fromEnd + .12 * (fibre.x-.5));
    float aa = min(.005,.52*fwidth(distanceToSplit)) + .00036;
    split = (1. - smoothstep(width-aa,width+aa,distanceToSplit)) * sat(width/aa);
    split *= 1. - cap * (1. - smoothstep(.11,.51,radius));
  }
  if (cap > .5) {
    vec2 knot = (st.xy-.5) * vec2(1.,1.13) + .11 * (wood.w-.5);
    float rings = sin(208. * (length(knot) + .019 * grain.x + .006 * fleck.z));
    raw = mix(raw,vec3(.58,.37,.19),.64) * (.9 + .14 * rings);
  }
  float gap = max(check,split);
  float lifted = smoothstep(.23,.62,scale + .37 * (scale-plateHeight) + .28*(chips-.33));
  float edge = smoothstep(.06,.29,abs(scale-bank)) + .66*groove;
  float frost = smoothstep(.16,.47,.61*chips+.39*scale) * (1.-pits);
  float lip = (edge + .53*lower) * smoothstep(.35,.74,grain.a + .32*(fleck.y-.5));
  float ash = smoothstep(.095,.57,skin.b + .22 * (fleck.b-.5) + .32 * (grain.z-.5));
  ash = sat(ashGain * charred * (ash * (.09 + .81 * frost) + .65*lip*frost));
  ash = mix(ash, .83, broken*frost*smoothstep(.06,.65,base.y)*(.41+.46*grain.b));
  ash *= 1.-.92*fracture;

  // Use the broad shape of the carbon scales for raking light. Clamp the
  // gradient on the very steep walls so a seam cannot flip the normal.
  vec3 normal = base;
  if (detail > 0) {
    vec3 dx = dFdx(world), dy = dFdy(world);
    vec3 rx = cross(dy,base), ry = cross(base,dx);
    float relief = .006 * bank + .004 * plateHeight + .0012 * scale - .002 * groove
      + .00145 * chips - .00081 * pits;
    float height = mix(.0012 * raw.g,relief * shellRelief,charred) - .003 * split;
    float det = dot(dx,rx);
    vec3 slope = (dFdx(height)*rx + dFdy(height)*ry) * sign(det) / max(.00000001,abs(det));
    normal = normalize(base - slope * inversesqrt(1. + .54 * dot(slope,slope)));
  }
  float incidence = sat(dot(normal,direction));
  float bed = sat(dot(normal,vec3(-.19,-.94,.29)));
  float rake = sat(.23 + dot(normal,vec3(.31,.85,.37)));
  float uplight = coals * (.39 * lower + .81 * bed * lower);
  float soot = .023 + .12 * plateHeight + .107 * scale + .12 * lifted + .14 * chips;
  vec3 timberColor = raw * vec3(.63,.55,.47) * (1. - .54 * smoothstep(.06,.44,age));
  vec3 albedo = mix(timberColor,vec3(soot),charred);
  albedo = mix(albedo,vec3(.78,.74,.72) * (.61 + .47 * chips),ash);
  float lux = lamp * (.13 + .84 * incidence + .28 * rake + .66 * rim)
    + .17 * lit + 1.23 * fireSide.x + .21 * skin.a;
  vec3 color = albedo * (vec3(.11,.106,.118) + lux * vec3(1.,.62,.39)
    + uplight * vec3(1.,.39,.132));
  color += vec3(.35,.18,.08) * (lamp + fireSide.x) * rim * rim * (.32 + lifted);
  color *= (1. - .87 * gap) * (1. - .46 * groove * charred) * (1. - .64 * pits * charred);
  color *= (.14 + .86 * occlusion) * (1. - .54 * cap);

  // A narrow hot core, redder exposed edges and a low diffuse glow just
  // inside the split. Ash insulates the remaining plate from the embers.
  float oxygen = .48 * grain.y + .32 * fleck.x + .36 * lower + .21 * skin.a
    + .1 * lit + .13 * rim + .31 * fireSide.y;
  float temp = smoothstep(.31,.91,skin.r) * smoothstep(.12,.52,age);
  float heat = temp * (.19 + .93 * smoothstep(.23,.94,oxygen)) * (1. - .45 * ash);
  float deep = gap * gap * (1. - .77*smoothstep(.1,.56,chips));
  deep *= .32 + 1.06 * smoothstep(.24,.63,.54*grain.z + .54*fleck.y);
  // Where the flaked coating and deep checks intersect, a few pinholes
  // expose the incandescent core.
  deep += 1.29 * gap * pits * smoothstep(.49,.76,.58*grain.z + .42*fleck.a);
  float core = deep * heat * (.46 + .54 * shell) * (1.29 + .49*fireSide.y);
  // Crumbling coal exposes an incandescent center at the fresh break.
  // The colder outer flakes stay opaque, with red light between them.
  float heart = wood.y * (.19+.81*skin.r) * (.51+.49*grain.r);
  core += heart * fracture * (.17 + .63*groove + .31*pits + endGrain*(1.14-.69*radius));
  core += heart * broken * (1.-ash) * (.81*groove + .43*pits + .64*gap) * (.26+lower);
  float amber = smoothstep(.12,.87,core);
  vec3 ember = core * vec3(1.18,.16 + .38 * amber,.023 + .091 * amber);
  ember += vec3(.53,.113,.023) * heat * heat * (.16 * groove + .44 * lifted + .63 * rim);
  ember += vec3(.33,.12,.036) * heat * frost * (.21 + .81 * edge);
  ember += vec3(.31,.093,.019) * lower * lower * (rim + .24) * coals * (.49 + .7 * fleck.y) * temp;
  return color + ember * emberGain;
}`
