// Generate the charcoal plates once. Use spare channels in the bark map
// so a hot crack costs no extra texture lookup in the 4K wood pass.
// G keeps the original relief. R marks open seams, B the more friable
// ridges and A the height of the lifted charcoal above a seam.
export const coating = `
in vec2 uv;
out vec4 result;
uniform sampler2D charcoal;

vec3 plates(vec2 p,float width) {
  // Each band follows the fibres. Transverse cracks end at a long split
  // and pick up in different places on the other side of the split.
  vec4 band = noise4(vec2(.357,floor(p.y)*.106));
  p.x = p.x*(.64+.77*band.g) + band.x*13.;
  float row = floor(p.y);
  float v = fract(p.y)-.5;
  vec4 pieceNoise = noise4(vec2(p.x*.091,row*.173));
  p.x += (.61*pieceNoise.r-.30)*v + .44*(pieceNoise.g-.5);
  vec4 id = noise4(floor(p)*vec2(.103,.131));
  vec2 edge = .5 - abs(fract(p)-.5);
  float corner = .061+.114*id.a;
  vec2 lip = max(vec2(0.),corner-edge);
  float dist = min(min(edge.x,edge.y),corner-length(lip));
  vec2 cut = 1.-smoothstep(vec2(.002),width*(vec2(.5,.63)+id.zy),edge);
  float open = max(cut.x*smoothstep(.115,.50,id.g),cut.y*(.47+.53*band.a));
  open = max(open,(1.-smoothstep(.0,.55*width,dist))*(.41+.39*id.g));
  float crown = smoothstep(-.02,.30,dist);
  return vec3(open,id.x,crown);
}

void main() {
  float relief = textureLod(charcoal,uv,0.).g;
  vec4 longGrain = noise4(uv*vec2(.53,.83));
  vec4 knots = noise4(uv*vec2(1.3,1.68));
  vec2 warp = 1.48*(longGrain.xy-.5) + .405*(knots.xy-.5)
    + .182*(knots.zw-.5) + .117*(relief-.34)
    + .051*(noise4(uv*vec2(3.81,4.45)).zw-.5);
  vec2 p = uv*vec2(21.,27.) + warp;
  p += vec2(.83,.58)*(noise4(p*vec2(.079,.055)).xy-.5);
  vec3 large = plates(p,.107);
  vec3 fine = plates(p*vec2(2.47,2.1)+.42*(longGrain.zw-.5),.096);
  float broken = smoothstep(.2,.88,.47*longGrain.z+.36*knots.x+.29*large.y);
  float seams = max(large.x,.75*fine.x*broken) * (.61+.39*knots.w);
  float bleached = .56*large.y+.29*fine.y+.15*knots.a;
  float height = mix(.17+.81*large.z,.48*large.z+.52*fine.z,broken);
  result = vec4(seams,relief,bleached,height);
}`

// The palest scale is the first to loosen. Its threshold is attached
// to the wood so only accumulated char can trigger a loss of material.
const flaking = `
float flakeLoss(float weak,float carbon) {
  return smoothstep(.805,.977,carbon + .54*(weak-.56));
}
`

// Both the vertex displacement and the gas outlets sample the same bark.
export const barkCoordinates = flaking + `
vec2 timberUV(vec2 local,float seed) {
  vec2 p = local * vec2(.58 + seed*.22,.64) + vec2(seed*.17,.03+.32*fract(seed*4.7));
  if (seed > .54) p.y = 1.-p.y;
  if (fract(seed*6.) > .5) p.x = 1.-p.x;
  return p;
}

vec2 barkUV(vec2 p,float seed) {
  if (detail == 0) return p;
  return p + vec2(.049,.029)*(noise4(p*vec2(.82,.66)+seed).xy-.5)
    + vec2(.006,.004)*(noise4(p*vec2(2.13,2.7)).zw-.5);
}

// Shrinkage follows the permanent depth of char. Ash and firelight
// can flicker and fade without swelling or shrinking the geometry.
float barkRadius(vec4 plate,float edge,float carbon,float broken,float joint) {
  float relief = (plate.g - .39)*edge;
  float spall = edge*sat(1.12*plate.r+.69*plate.b-.32*plate.a);
  float shrink = (.078+.075*spall+joint*.129*broken)*carbon*carbon;
  shrink += .095*edge*flakeLoss(plate.b,carbon);
  return 1.024 + (.168+.17*broken)*relief*carbon - shrink;
}
`

// Dimensions are in hearth heights. Keep the material anchored to the log
// as it rolls, so the same split can heat up, open and cool again.
export const woodSurface = flaking + `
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
  vec2 sampleAt = vec2(thermalX, (float(piece)*16.+.5+15.*bark.y)/112.);
  vec4 skin = textureLod(thermal,sampleAt,0.);
  if (cap > .5 && detail > 0 && radius < .8) {
    // Heat at the rim varies around the bark. Toward the center of
    // the cut it diffuses across the grain instead of making wedges.
    vec3 rows = (16.*float(piece)+vec3(3.,8.,13.))/112.;
    vec4 center = textureLod(thermal,vec2(thermalX,rows.x),0.)
      + textureLod(thermal,vec2(thermalX,rows.y),0.)
      + textureLod(thermal,vec2(thermalX,rows.z),0.);
    vec4 mean = center*(1./3.)*vec4(.89,.89,.33,.72);
    skin = mix(mean,skin,smoothstep(.04,.80,radius));
  }
  // Rounded outer faces keep bark. The two flatter faces expose the
  // lighter fibres even before the log has been heated.
  float rind = smoothstep(.82,.99,dot(radial,radial)) * (1.-cap);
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
  // At a distance an open seam can be narrower than a pixel. Measure
  // the smaller footprint to avoid overcorrecting on grazing surfaces.
  vec3 dx = dFdx(world), dy = dFdy(world);
  float footprint = min(dot(dx,dx),dot(dy,dy));
  float minified = smoothstep(3.1e-7,1.17e-6,footprint);
  vec4 plate = texture(charcoal,cut,-.25*minified);
  float scale = plate.g;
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
  float age = skin.g + .35 * (grain.r-.5) + .17 * (fleck.g-.5) + .065 * lower;
  float saw = cap-endGrain;
  float edgeHeat = 0.;
  float endChecks = 0.;
  if (saw > .5) {
    // Char advances from the lip toward the cooler heart.
    float eaten = radius + .91*smoothstep(.28,.96,skin.g)
      + .13*(grain.z-.5)+.12*(fleck.x-.5);
    float ringChar = smoothstep(.79,1.01,eaten);
    age += .465*ringChar-.255;
    shell = max(shell,ringChar);
    edgeHeat = ringChar*(.23+.73*grain.y+.51*lower);
    // Short drying checks reach inward from the exposed end grain.
    float angle = bark.y*(4.+floor(wood.w*3.)) + 7.*wood.w + .43*bark.x
      + .28*grain.y+.091*fleck.b+.032*plate.r;
    float distanceToCheck = abs(fract(angle)-.5)*radius;
    float spread = smoothstep(.16,.8,skin.g+.17*grain.z);
    float width = (.007+.025*spread)*(.48+.92*grain.x);
    float aa = min(.092,.52*fwidth(distanceToCheck))+.0015;
    float reach = .99-.37*spread-.31*grain.w+.09*fleck.z;
    float crack = (1.-smoothstep(width-aa,width+aa,distanceToCheck))*sat(width/aa);
    endChecks = crack*smoothstep(reach-.16,reach+.11,radius);
  }
  rind = smoothstep(.08,.94,rind+.31*(grain.w-.5)+.25*(fleck.x-.5));
  float charred = smoothstep(.26,.62,age-.021*rind);
  float husk = sat(.56*scale+.57*chips-.43*plate.r+.43*(grain.z-.5));
  float fracture = broken * (1. - smoothstep(.004,.052,abs(bark.x-wood.x)));
  float weathering = smoothstep(.35,.82,age) * shell * (1.-.81*cap);
  float seam = sat(plate.r*(.47+.88*weathering));
  float groove = max(1. - smoothstep(.044,.215,plateHeight),.84*seam);
  float check = 1. - smoothstep(.045-.024*minified,.32+.039*minified,
    (scale+.014) / (.117+bank));
  check *= smoothstep(.053,.21,bank) * shell * charred;

  // Continue each drying check through the actual notch in the rim.
  // Shrinkage advances the two tips from opposite ends of the log.
  float split = 0.;
  if (detail > 0) {
    float fromEnd = min(bark.x,1.-bark.x);
    vec2 notch = bark.x < .5 ? cutProfile.xz : cutProfile.yw;
    vec4 fibre = noise4(vec2(.9*bark.x,wood.w));
    float path = notch.x + smoothstep(0.,.18,fromEnd) *
      (.016*(fibre.g-.5) + .005*(fibre.b-.5) + .003*(fleck.z-.5));
    float distanceToSplit = abs(bark.y-path) * mix(1.,radius,cap);
    float reach = notch.y + .149*skin.g + .036*(fibre.x-.5);
    float width = (.0043 + .0032*fibre.a + .0038*skin.g) * splitWidth;
    width *= smoothstep(0.,.136,reach-fromEnd);
    float aa = min(.009,.52*fwidth(distanceToSplit)) + .00036;
    split = (1.-smoothstep(width-aa,width+aa,distanceToSplit))*sat(width/aa);
    split *= mix(1.,smoothstep(.16,.44,radius),cap);
  }
  if (cap > .5) {
    // Eccentric growth, wide earlywood and a narrow darker stripe
    // at the close of each year. Follow the offset heart of the log.
    vec2 knot = (st.xy-.5)*vec2(1.,1.13)+vec2(.18,-.23)*(wood.w-.5);
    knot += (grain.xy-.5)*.032+(fleck.zw-.5)*.007;
    float ringRadius = length(knot);
    float phase = 181.*ringRadius+2.41*sin(ringRadius*33.+7.8*wood.w)+2.13*grain.z;
    float width = fwidth(phase);
    float late = smoothstep(-.24,.97,sin(phase));
    float band = (late-.34)*(1.-smoothstep(1.1,3.75,width));
    float heart = 1.-smoothstep(.064,.25,ringRadius);
    float pore = grain.z*fleck.w;
    vec3 tint = mix(vec3(.642,.449,.262),vec3(.45,.248,.104),heart);
    raw = mix(raw,tint,.66) * (.87-.355*band+.136*(pore-.2));
    split = max(split,endChecks);
    seam *= 1.-.58*saw;
  }
  // The lower side opens first. Keep this check on the ring where
  // the core will part, with a ragged edge following the surface grain.
  float stress = 0.;
  if (wood.z > .104 && wood.z < .57) {
    float strain = smoothstep(.104,.18,wood.z)*smoothstep(.47,.85,skin.g);
    float growth = strain + .21*(grain.x-.5) + .32*(plate.b-.5) + .45*(lower-.5);
    float width = .0064*strain*smoothstep(.24,.91,growth)*(.76+.56*fleck.z);
    float fault = abs(bark.x-wood.x+.021*(grain.z-.5)+.006*(fleck.y-.5));
    float aa = clamp(.52*fwidth(fault),.0004,.009);
    stress = (1.-smoothstep(width-aa,width+aa,fault))*sat(width/aa);
    stress *= (1.-cap)*(1.-broken);
  }
  float crack = max(stress,max(check,split));
  float gap = max(crack,seam*charred);
  float lifted = smoothstep(.23,.62,scale + .37 * (scale-plateHeight) + .28*(chips-.33));
  float edge = smoothstep(.06,.29,abs(scale-bank)) + .66*groove;
  float frost = smoothstep(.115,.41,.61*chips+.39*scale) * (1.-pits);
  float lip = (edge + .53*lower) * smoothstep(.35,.74,grain.a + .32*(fleck.y-.5));
  float ash = smoothstep(.095,.57,skin.b + .22 * (fleck.b-.5) + .32 * (grain.z-.5));
  ash = sat(ashGain * charred * (ash * (.09 + .81 * frost) + .65*lip*frost));
  ash = mix(ash, .83, broken*frost*smoothstep(.06,.65,base.y)*(.41+.46*grain.b));
  ash += (1.-ash)*weathering * smoothstep(.29,.66,plate.b+.24*(grain.a-.5))
    * (.46+.54*plate.a)*(.64+.36*fleck.y);
  float loss = flakeLoss(plate.b,skin.g)*shell*(1.-cap);
  float torn = 4.*loss*(1.-loss);
  ash *= 1.-.76*torn;
  ash += (1.-ash)*loss*loss*.28*frost;
  ash *= 1.-.86*seam;
  ash *= 1.-.92*fracture;

  // Use the broad shape of the carbon scales for raking light. Clamp the
  // gradient on the very steep walls so a seam cannot flip the normal.
  vec3 normal = base;
  if (detail > 0) {
    vec3 rx = cross(dy,base), ry = cross(base,dx);
    float relief = .006 * bank + .004 * plateHeight + .0012 * scale - .002 * groove
      + .00145 * chips - .00081 * pits + .0027*weathering*(plate.a - seam);
    relief += .0025*torn - .0045*loss - .0041*stress;
    float fibre = .0034*raw.g + rind*(.0024*husk-.0013*plate.r);
    float height = mix(fibre,relief*shellRelief,charred) - .003 * split;
    float det = dot(dx,rx);
    vec3 slope = (dFdx(height)*rx + dFdy(height)*ry) * sign(det) / max(.00000001,abs(det));
    normal = normalize(base - slope * inversesqrt(1. + .95 * dot(slope,slope)));
  }
  float incidence = sat(dot(normal,direction));
  float bed = sat(dot(normal,vec3(-.19,-.94,.29)));
  float rake = sat(.23 + dot(normal,vec3(.31,.85,.37)));
  float uplight = fireSide.z * (.39 * lower + .81 * bed * lower);
  float soot = (.023 + .12 * plateHeight + .107 * scale + .12 * lifted + .14 * chips)
    * (1.-.58*weathering*(1.-plate.a));
  vec3 timberColor = raw * vec3(.87,.81,.73);
  vec3 barkColor = (.174+.325*husk)*vec3(.91,.78,.68)*(.42+1.41*raw.g);
  timberColor = mix(timberColor,barkColor,rind)*(1.-.56*smoothstep(.06,.46,age));
  vec3 albedo = mix(timberColor,vec3(soot),charred);
  albedo = mix(albedo,vec3(.81,.77,.73) * (.65 + .5 * chips),ash);
  float lux = lamp * (.13 + .84 * incidence + .28 * rake + .66 * rim)
    + .17 * lit + 1.23 * fireSide.x + .21 * skin.a;
  vec3 color = albedo * (vec3(.11,.106,.118) + lux * vec3(1.,.62,.39)
    + uplight * vec3(1.,.39,.132));
  color += vec3(.35,.18,.08) * (lamp + fireSide.x) * rim * rim * (.32 + lifted);
  color *= (1. - .87 * gap) * (1. - .46 * groove * charred) * (1. - .64 * pits * charred);
  color *= (.14 + .86 * occlusion) * (1. - (.22+.32*charred) * cap);

  // The outer side of the billet faces away from the hottest gas.
  // Keep the char opaque here, apart from the glowing cracks.
  float wash = sat(.63*incidence+.83*fireSide.x+.45*uplight+.08*lit);
  float cover = charred*sat(.37+1.13*base.z)*(1.-.71*wash);
  color *= 1.-(.83-.4*ash)*cover;

  // A narrow hot core, redder exposed edges and a low diffuse glow just
  // inside the split. Ash insulates the remaining plate from the embers.
  float oxygen = .48 * grain.y + .32 * fleck.x + .36 * lower + .21 * skin.a
    + .1 * lit + .13 * rim + .31 * fireSide.y;
  float temp = smoothstep(.31,.91,skin.r) * smoothstep(.12,.52,age);
  float heat = temp * (.19 + .93 * smoothstep(.23,.94,oxygen)) * (1. - .45 * ash);
  // Retain some light from partially covered fissures without
  // turning every bright fleck into a hot spot.
  float deep = crack * (crack + .15*minified*(.62-crack)) * (1. - .77*smoothstep(.1,.56,chips));
  deep *= .32 + 1.06 * smoothstep(.24,.63,.54*grain.z + .54*fleck.y);
  // Where the flaked coating and deep checks intersect, a few pinholes
  // expose the incandescent core.
  deep += 1.29 * crack * pits * smoothstep(.49,.76,.58*grain.z + .42*fleck.a);
  float core = deep * heat * (.46 + .54 * shell) * (1.29 + .49*fireSide.y);
  float exposed = smoothstep(.32,.79,.39*skin.a+.42*grain.b+.29*fleck.a+.32*fireSide.y);
  // The seam stays dark behind a cold scale. Exposed carbon gradually
  // glows through the rim where the edge has receded into the log.
  float opening = smoothstep(.27,.81,skin.g+.34*plate.b-.19*ash);
  core += heat*weathering*seam*exposed*(.22+.87*seam)*opening;
  // Crumbling coal exposes an incandescent center at the fresh break.
  // The colder outer flakes stay opaque, with red light between them.
  float heart = wood.y * (.19+.81*skin.r) * (.51+.49*grain.r);
  core += .82*heart*stress*(.19+.64*groove+.42*exposed+.39*lower);
  core += heart * fracture * (.17 + .63*groove + .31*pits + endGrain*(1.14-.69*radius));
  core += heart * broken * (1.-ash) * (.53*groove + .43*pits + .64*crack) * (.26+lower);
  // Keep the deepest slits dark until heat reaches the exposed grain.
  core *= 1.-.62*saw;
  core += split*edgeHeat*temp*(.14+.46*heat);
  // Exposed charcoal can glow across the raised scales. Ash dulls
  // the surface while an open seam still reveals the hot interior.
  float scaleHeat = weathering*plate.a*(1.-seam)*(1.-.72*ash);
  core += .49*heat*scaleHeat*smoothstep(.39,.795,.41*plate.b+.48*lower+.29*skin.a);
  core *= 1.-cover*(.13+.36*split);
  // The exposed carbon lights briefly as the edge lifts, then
  // darkens in the hollow left under the flake.
  core += .82*heat*(1.-ash)*(.56+.44*exposed)
    * (.67*torn+.47*loss*groove)*(.35+.65*skin.a);
  float amber = smoothstep(.13,.91,core);
  heat *= 1.-.79*cover;
  vec3 ember = core * vec3(1.18,.16 + .38 * amber,.023 + .091 * amber);
  ember += vec3(.53,.113,.023) * heat * heat * (.16 * groove + .44 * lifted + .63 * rim);
  ember += vec3(.33,.12,.036) * heat * frost * (.21 + .81 * edge);
  ember += vec3(.31,.093,.019) * lower * lower * (rim + .24) * fireSide.z * (.49 + .7 * fleck.y) * temp;
  ember += vec3(.83,.095,.007)*seam*opening*heat*heat*(.06+.51*exposed);
  return color + ember * emberGain;
}`
