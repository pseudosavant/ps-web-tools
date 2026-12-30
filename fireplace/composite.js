// Mark gas that could contribute light or smoke to each third of a ray.
// A sample midway between four cells gives their mean. Scale the test
// for a single hot corner and include an extra slice on either side.
export const occupied = `
in vec2 uv;
out vec4 result;
uniform highp sampler3D gases;
void main() {
  int layers = textureSize(gases,0).z;
  vec3 found = vec3(0.);
  for (int i=0;i<layers;i++) {
    float z = (float(i)+.5)/float(layers);
    vec4 v = textureLod(gases,vec3(uv,z),0.);
    float lit = max(dot(v.rb,vec2(.68,.32)),.24*v.a);
    vec3 distanceToBand = abs(vec3(1.,3.,5.)/6.-z);
    found = max(found,step(.005,lit)*step(distanceToBand,vec3(1./6.+1./float(layers))));
  }
  result = vec4(found,1.);
}`

// Accumulate the volume into three depth ranges. Store their individual
// centers of light for the full resolution visibility test against wood.
export const radiance = `
in vec2 uv;
layout(location=0) out vec4 rear;
layout(location=1) out vec4 middle;
layout(location=2) out vec4 front;
layout(location=3) out vec4 optics;
uniform highp sampler3D gases;
uniform sampler2D solids;
uniform sampler2D activity;
uniform int look;
uniform float opening;
uniform float arch;
uniform vec4 plate;

vec3 emission(float heat, float base, float root, float depth, float temperature) {
  // Translucent amber soot at the outer boundary, then a luminous mantle
  // and a much cooler blue root where the volatiles first meet oxygen.
  float shell = smoothstep(.051,.247,heat);
  float incandescence = .43*heat + .26*temperature + .187*depth;
  float bright = smoothstep(.13,.70,incandescence);
  float yellow = smoothstep(.04,.46,incandescence);
  vec3 color = vec3(1.26,.187 + .64*yellow,.046 + .439*bright);
  color += vec3(.16,.24,.32)*bright;
  float core = smoothstep(.379,.912,heat);
  color *= (1. - .55*core) * (.71 + .41*smoothstep(.04,.60,depth));
  float blue = smoothstep(.095,.48,heat) * base * (.17 + 1.10 * root);
  if (look == 2) {
    float jet = smoothstep(.12,.5,heat) * smoothstep(.18,.82,base + .62 * root);
    color = mix(color,vec3(.019,.396,1.14),jet);
  }
  return mix(color, vec3(.057,.306,.76), sat(blue))
    * shell * (.65 + .64 * bright) * (1. - (look == 2 ? .48 : .63) * root);
}

void main() {
  vec2 q = uv;
  vec2 p = vec2((q.x - .5) * 1.6,q.y);
  // Scale the reconstructed glow with the simulation grid. Broad amber
  // scatter wraps around a billet even when the flame is behind it.
  float lod = detail == 0 ? 3. : detail == 1 ? 3.65 : 4.15;
  vec4 spill = textureLod(field,q,lod);
  vec3 broad = textureLod(field,q,lod+2.).rgb;
  vec4 plume;
  vec2 shimmer = vec2(0.);
  vec2 ripple = vec2(0.);
  vec4 turbulenceMap = vec4(.5);
  if (detail > 0) {
    turbulenceMap = noise4(p * vec2(3.45,2.2) - vec2(0.,t*1.56));
    float haze = sat(spill.a * 1.5 + dot(spill.rgb,vec3(.62))) * smoothstep(.22,.6,p.y);
    shimmer = (turbulenceMap.zw - .5) * haze;
    ripple = (turbulenceMap.xy - .5) * .017;
    ripple += (turbulenceMap.zw - .5) * .003;
    if (detail > 1) ripple += (noise4(p*8. - vec2(-.14,t*4.)).xy - .5) * .003;
    // Approximate a short camera exposure along the rising column. Limit
    // blur to the flame field so the outline of the charcoal stays crisp.
    vec2 path = vec2(.004 * (turbulenceMap.y-.5),.0035 + .003 * air);
    float focus = detail > 1 ? .91 : .44;
    plume = textureLod(field,q + ripple,focus) * .50;
    plume += textureLod(field,q + ripple + path,focus) * .25;
    plume += textureLod(field,q + ripple - path,focus) * .25;
  } else plume = textureLod(field,q,0.);
  vec3 energy = max(vec3(0.),plume.rgb - .027);
  if (detail > 0) {
    vec3 fold = textureLod(field,q + ripple,2.35).rgb;
    vec3 sheet = smoothstep(vec3(.012),vec3(.115),abs(plume.rgb - fold));
    energy *= (.84 + .32 * turbulenceMap.x) * (.9 + .27 * sheet);
  }
  vec3 bloom = max(vec3(0.),mix(spill.rgb, broad, .55) - .018);
  float halo = dot(bloom,vec3(.71,.64,.59));
  halo += dot(max(vec3(0.),textureLod(field,q,lod-1.8).rgb - .17),vec3(.18));
  float base = (1. - smoothstep(.15,.37,p.y)) * (.85 + .24 * air);
  // Recently released gas is translucent. Delay incandescence until it
  // has had a little time to heat up and mix with the air above the wood.
  vec3 young = vec3(0.);
  float soot = smoothstep(.065,.47,plume.a) * smoothstep(.24,.82,p.y);
  float lintel = opening - arch * sq(p.x / plate.w);
  // The convection column disappears up the flue behind the lintel.
  float clearance = 1. - smoothstep(lintel - .096,lintel,p.y);
  energy *= clearance;
  soot *= clearance;
  halo *= clearance * smoothstep(.0,.1,p.y);
  shimmer *= clearance;
  float lower = look == 2 ? .45 : .26;
  vec3 center = vec3(.27,.58,.842);
  vec3 peak = vec3(0.);
  vec3 concentration = vec3(0.);
  vec3 attenuation = vec3(1.);
  float transmission = 1.;
  if (clearance > 0. && abs(p.x) < .742 && p.y > .05) {
    int n = 4 + 2*detail;
    float stride = 1. / (3.*float(n));
    vec3 total = vec3(0.);
    vec3 moment = vec3(0.);
    vec3 gas = vec3(0.);
    vec3 veil = vec3(0.);
    vec3 mantle = vec3(0.);
    vec2 billow = noise4(vec2(1.2*p.x,.75*p.y-.56*t) + .04*(turbulenceMap.xy-.5)).xy-.5;
    vec2 bend = (billow * .041 + ripple) * smoothstep(.18,.58,p.y);
    vec2 scene = (p - lens.zw) / lens.xy;
    // End each ray at the first piece of wood or iron. The depth test
    // at output resolution still protects the silhouette on enlargement.
    float stopAt = textureLod(solids,scene,0.).a * 1.4 - .15;
    float sn = sin(16.*stride), cs = cos(16.*stride);
    mat2 turn = mat2(cs,sn,-sn,cs);
    vec2 origin = q + ripple*.38 + bend*1.25;
    vec2 drift = ripple*.54 - bend*1.2;
    // The footprint covers the full deflection in either direction.
    vec3 live = vec3(textureLod(activity,origin+drift/6.,2.).r,
                     textureLod(activity,origin+.5*drift,2.).g,
                     textureLod(activity,origin+drift*(5./6.),2.).b);
    if (!any(greaterThan(live,vec3(0.)))) {
      // The finer smoke tracer can outlive the luminous part of a plume.
      rear = vec4(vec3(.15,.109,.081)*(.35*.6*soot),center.r);
      middle = vec4(0.,0.,0.,center.g);
      front = vec4(0.,0.,0.,center.b);
      optics = vec4(shimmer+.502,halo,1.);
      return;
    }
    for(int band = 0; band<3; band++) {
      if (live[band] == 0. || stopAt > float(band+1)/3.) continue;
      float phase = 5.*p.y+8.*stride+float(band)*(16./3.);
      vec2 twist = vec2(cos(phase),sin(phase));
      float sum = 0., path = 0., fuel = 0., smoke = 0., reaction = 0., hottest = 0.;
      for(int i=0; i<8; i++) {
        if (i>=n) break;
        float z = (float(band*n+i)+.5)*stride;
        vec2 address = origin + drift*z
          + .009*(turbulenceMap.xy-.5)*twist.y;
        twist = turn*twist;
        vec4 cell = textureLod(gases,vec3(address,z),0.);
        float visible = sat((z-stopAt)/stride+.5);
        float heat = max(0.,.68*cell.r+.32*cell.b-.035) * visible;
        // The brightest reaction occurs on the mixing boundary. A deep
        // path through hot, fuel-rich gas can have a translucent center.
        float skin = smoothstep(.09,.38,heat) * (1. - smoothstep(.39,.77,heat));
        reaction += skin * (.26 + .74*cell.b);
        smoke += max(0.,cell.a-.15) * (1.-smoothstep(.07,.26,heat)) * visible;
        float amount = heat * heat;
        sum += amount;
        path += z * amount;
        fuel += cell.g*amount;
        hottest = max(hottest,heat);
      }
      total[band] = sum;
      moment[band] = path;
      gas[band] = fuel;
      peak[band] = hottest;
      veil[band] = smoke;
      mantle[band] = reaction;
    }
    center = (moment + center*.002) / (total + .002);
    concentration = sqrt(total * (2.6 / float(n)));
    vec3 fresh = gas / (total+.002);
    vec3 optical = mix(concentration,peak,.45);
    vec3 boundary = mantle * (3.8/float(n));
    vec3 thin = smoothstep(vec3(.042),vec3(.183),optical);
    // The finer advected field stretches the reaction sheet into folds.
    // Let a flame window show the wood through the orange mantle.
    vec3 local = textureLod(field,q+ripple,3.3).rgb;
    vec3 folds = energy - local;
    vec3 tongues = max(vec3(0.),energy*.67 + folds*.92);
    // Hot, diluted gas outside the reaction zone contributes soft light
    // rather than a solid orange cloud. Keep the thin folds incandescent.
    vec3 burning = smoothstep(vec3(.048),vec3(.233),local+.59*energy);
    // Thin, hot fronts can be luminous even where the finer tracer
    // passes behind a log. Suppress this term in dense, fuel-rich gas.
    vec3 hotSheet = smoothstep(vec3(.17),vec3(.52),peak) * (1.-smoothstep(vec3(.29),vec3(.74),concentration));
    burning = max(burning,.37*hotSheet);
    vec3 reaction = optical*.228 + .165*boundary + (.017+.049*clamp(1.45*boundary,0.,1.))*hotSheet;
    energy = (reaction*(.29+.71*burning) + tongues*thin) * clearance;
    energy *= vec3(.94,1.,1.17);
    peak *= 1. - .34*smoothstep(.45,.95,p.y);
    young = smoothstep(vec3(.017),vec3(.257),fresh);
    soot = .35*soot + .34*clearance*dot(veil,vec3(1./float(n)));
    // Extinction along the line of sight. Luminous soot and the cooling
    // smoke in a near fold veil the wood and the flames behind it.
    vec3 thickness = (.78*concentration*(1.-.82*young) + .87*veil/float(n)) * clearance;
    vec3 through = exp(-thickness);
    attenuation = vec3(through.g * through.b,through.b,1.);
    transmission = through.r * attenuation.r;
  } else energy = vec3(0.);
  rear = vec4((emission(energy.r,base,.5*young.r,concentration.r,peak.r) + vec3(.15,.109,.081)*soot) * (.6*sqrt(attenuation.r)), center.r);
  middle = vec4(emission(energy.g,base,young.g,concentration.g,peak.g) * (.6*sqrt(attenuation.g)), center.g);
  front = vec4(emission(energy.b,max(base,lower),young.b,concentration.b,peak.b) * .6, center.b);
  optics = vec4(shimmer+.502,halo,transmission);
}`

const optics = `
in vec2 uv;
out vec4 result;
uniform sampler2D solids;
uniform sampler2D farLight;
uniform sampler2D midLight;
uniform sampler2D nearLight;
uniform float coverage;
vec2 layer(vec2 q) {
  // The shaded layers occupy a subrectangle in wide views. Never filter
  // across its edge into pixels left by a previous camera position.
  vec2 d = .5 / vec2(textureSize(farLight,0));
  return clamp(q*coverage,d,coverage-d);
}
vec3 energyAt(vec4 a,vec4 b,vec4 c,float depth) {
  float z = depth * 1.4 - .15;
  vec3 weight = smoothstep(vec3(z-.028),vec3(z+.065),vec3(a.w,b.w,c.w));
  return mat3(a.rgb*a.rgb,b.rgb*b.rgb,c.rgb*c.rgb) * weight;
}
`

// Estimate lens scatter from visible light, including incandescent splits
// and the coal bed. Black iron and solid wood must eclipse a rear flame
// before its light can contribute to the camera's point spread.
export const highlights = optics + `
void main() {
  vec2 p = vec2((uv.x-.5)*1.6,uv.y);
  vec2 st = (p - lens.zw) / lens.xy;
  vec4 surface = textureLod(solids,st,0.);
  vec2 q = layer(uv);
  vec4 a = textureLod(farLight,q,0.);
  vec4 b = textureLod(midLight,q,0.);
  vec4 c = textureLod(nearLight,q,0.);
  vec3 flux = energyAt(a,b,c,surface.a) / .36 + surface.rgb*surface.rgb;
  float hot = dot(flux,vec3(.36,.55,.09));
  result = vec4(min(flux,vec3(2.)) * (.5*smoothstep(.21,.84,hot)),1.);
}`

export const composite = optics + `
uniform sampler2D scatter;
uniform sampler2D opticsMap;
uniform float exposure;
uniform int look;

void main() {
  vec2 q = toUV(view(uv));
  if (look == 0 && (q.x < 0. || q.y < 0. || q.x > 1. || q.y > 1.)) {
    vec3 wall = texture(solids,uv).rgb;
    vec3 over = max(vec3(0.),wall - .73);
    wall = min(wall,vec3(.73)) + over / (1. + over * 3.12);
    result = vec4(wall * exposure,1.);
    return;
  }
  vec2 coords = layer(q);
  vec4 rear = texture(farLight,coords);
  vec4 middle = texture(midLight,coords);
  vec4 front = texture(nearLight,coords);
  vec4 haze = texture(opticsMap,coords);
  vec2 shimmer = (haze.xy - 128./255.) * .0036 / lens.xy;
  vec2 st = uv + shimmer;
  vec4 surface;
  if (detail > 0) {
    // Two opposing bilinear taps cover seven subpixel neighbours.
    vec2 d = vec2(.31,.31) / vec2(textureSize(solids,0));
    surface = .5 * (texture(solids,st+d) + texture(solids,st-d));
  } else {
    surface = texture(solids,st);
  }
  // Sum overlapping radiance in approximate linear light. Preserve thin
  // golden layers over charred wood instead of clipping every intersection.
  vec3 flux = energyAt(rear,middle,front,surface.a);
  vec3 fire = sqrt(flux);
  float halo = haze.z * (1. - .65 * surface.a);
  vec3 color = sqrt(haze.w * surface.rgb * surface.rgb + flux / .36);
  if (detail > 0) {
    vec3 soft = textureLod(scatter,q,2.).rgb;
    vec3 wide = textureLod(scatter,q,4.).rgb;
    color += (.19 * soft + .27 * wide) * vec3(1.,.77,.55);
    halo *= .63;
  }
  color += vec3(.71,.255,.072) * halo;
  if (look == 1) {
    color = pow(max(color, vec3(0.)), vec3(1.08)) * vec3(1.07,.92,.8);
    color += vec3(.013,.022,.031) * (1. - smoothstep(.04,.47,color.r));
  } else if (look == 2) {
    // Preserve the cool roots even over incandescent charcoal.
    float cobalt = smoothstep(-.03,.475,fire.b - fire.r);
    color *= mix(vec3(1.03,1.,1.16),vec3(.27,.95,1.26),cobalt);
  } else if (look == 3) {
    float key = floor(sat(dot(color, vec3(.32,.54,.14))) * 8.) * .125;
    color = mix(vec3(.062,.024,.056), vec3(.87,.18,.062), smoothstep(.0,.5,key));
    color = mix(color,vec3(1.,.87,.58), smoothstep(.47,.97,key));
  }
  // A soft shoulder keeps the core of a bright flame from clipping hard.
  vec3 over = max(vec3(0.),color - .73);
  color = min(color,vec3(.73)) + over / (1. + over * 3.12);
  result = vec4(color * exposure, 1.);
}`
