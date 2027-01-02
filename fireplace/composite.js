import { carrier } from './volume.js'

// Mark gas that could contribute light or smoke to each third of a ray.
// A sample midway between four cells gives their mean. Scale the test
// for a single hot corner and include an extra slice on either side.
export const occupied = carrier + `
in vec2 uv;
layout(location=0) out vec4 result;
layout(location=1) out vec4 fuel;
layout(location=2) out vec4 drift;
layout(location=3) out vec4 travelMap;
uniform highp sampler3D gases;
uniform vec4 logs[28];

// The fine tracer sees the same wake as the corresponding hot gas.
// Evaluate here at the projected heat centroids, once per 2 by 2
// group of gas cells instead of once for every tracer texel.
vec3 wakeAt(vec3 p,vec3 velocity) {
  if (p.y>.81 || abs(p.x)>.69) return vec3(0.);
  vec3 delta = vec3(0.);
  for (int i=0; i<14; i++) {
    vec4 head = logs[i*2];
    if (head.w==0.) break;
    if (head.w<.006) continue;
    vec3 axis = logs[i*2+1].xyz;
    vec3 r = p-head.xyz;
    float axis2 = logs[i*2+1].w;
    vec3 radial = r-axis*sat(dot(r,axis)/axis2);
    float dist = length(radial)-head.w;
    if (dist > wakeReach) continue;
    vec3 normal;
    delta += bendAround(velocity,axis,axis2,radial,dist,head.w,normal);
  }
  return limitBend(delta);
}

vec4 layerVelocity(float z,float activeBand) {
  vec2 screen = vec2((uv.x-.5)*1.6,gasHeight(uv.y));
  vec3 p = ray(screen,z-.5);
  vec4 flow = windAt(vec3(uv,z));
  vec4 noise;
  vec3 velocity = velocityAt(p,flow,noise);
  if (activeBand>0.) velocity += wakeAt(p,velocity);
  // Motion along the viewing ray expands the projection. Store the
  // departure from the chimney draft to leave headroom in the atlas.
  vec2 projected = (velocity.xy + (screen-vec2(0.,.5))*(velocity.z/3.1))/(1.-p.z/3.1);
  projected.y -= draftSpeed();
  return vec4(projected,flow.w,velocity.z);
}

void main() {
  int layers = textureSize(gases,0).z;
  vec3 found = vec3(0.);
  vec3 peak = vec3(0.);
  vec3 depth = vec3(.27,.52,.78)*.033;
  vec3 mass = vec3(.033);
  // Smoke can linger at a different depth after the flame has cooled.
  // Give an empty ray a weak bias to the middle of the firebox.
  vec2 smoke = vec2(.015,.03);
  for (int i=0;i<layers;i++) {
    float z = (float(i)+.5)/float(layers);
    vec4 v = textureLod(gases,vec3(uv,z),0.);
    // A single smoke voxel at the .14 cutoff still clears .003
    // after averaging a 2 by 2 block and scaling by a tenth.
    float lit = max(v.b,.10*v.a);
    smoke += vec2(z,1.) * max(0.,v.a-.069);
    vec3 distanceToBand = abs(vec3(1.,3.,5.)/6.-z);
    // Sample freshly released wood gas while these cells are in hand.
    // Overlap the three layers by a narrow margin across each boundary.
    float vapour = 2.38*v.g;
    float fresh = min(1.4*v.r,vapour);
    // A hot fold can run out of vapour while it still carries
    // incandescent soot. Let that soot sustain the fine tracer.
    fresh = max(fresh,min(.47*v.r+.18*v.b,vapour+.48*v.b));
    vec3 weight = 1.-smoothstep(vec3(1./6.),vec3(1./6.+.05),distanceToBand);
    peak = max(peak,fresh*weight);
    vec3 heat = weight*(v.r+.24*v.b);
    depth += z*heat;
    mass += heat;
    found = max(found,step(.003,lit)*step(distanceToBand,vec3(1./6.+1./float(layers))));
  }
  // Sample the 3D current at each plume's thermal centroid. Store
  // the near velocity in the two remaining alpha channels.
  depth /= mass;
  vec4 rear = layerVelocity(depth.r,found.r);
  vec4 middle = layerVelocity(depth.g,found.g);
  vec4 front = layerVelocity(depth.b,found.b);
  // Spare range in each occupied channel carries the strength of
  // the local curl. Even a still cell survives the mip filter.
  vec3 curl = vec3(rear.z,middle.z,front.z);
  result = vec4(found*(.25+.75*curl),neutral+.5*front.x);
  fuel = vec4(peak,neutral+.5*front.y);
  drift = neutral+.5*vec4(rear.xy,middle.xy);
  // Axial velocities for the three fine tracers and mean smoke depth.
  travelMap = vec4(neutral+.5*vec3(rear.w,middle.w,front.w),smoke.x/smoke.y);
}`

// Accumulate the volume into three depth ranges. Store their individual
// centers of light for the full resolution visibility test against wood.
const encoding = .46
export const radiance = `
in vec2 uv;
layout(location=0) out vec4 rear;
layout(location=1) out vec4 middle;
layout(location=2) out vec4 front;
layout(location=3) out vec4 optics;
uniform highp sampler3D gases;
uniform sampler2D solids;
uniform sampler2D activity;
uniform sampler2D irradianceMap;
uniform float smokeAmount;
uniform int look;
uniform float opening;
uniform float arch;
uniform vec4 plate;

// Fine folds can face the camera or turn away over the thickness of one
// band. Derive both extremes from the two ends of the exposure path.
vec3 folds(float tracer, float smoothTracer, float base, float variation) {
  float energy = max(0.,tracer - .027);
  if (detail > 0) {
    float edge = smoothstep(.012,.115,abs(tracer - smoothTracer));
    energy *= variation * (.9 + .27 * edge);
  }
  float wrinkle = energy - base;
  // Keep weak, diffuse tracer wisps translucent. Recover the bright
  // sheet when enough fuel collects in one fold of the plume.
  float sheet = smoothstep(.204,.373,energy + .40*wrinkle);
  float shell = sheet*(1.-smoothstep(.23,.66,energy));
  // Give a folded edge a narrow incandescent rim. Keep its peak
  // separate from the broad, hot center so they can overlap.
  float rim = 4.*sheet*(1.-sheet);
  float veil = .765*shell+.282*rim;
  return vec3(1.01*wrinkle+.229*sheet+.566*veil,sheet,veil);
}

void main() {
  vec2 q = uv;
  vec2 p = vec2((q.x - .5) * 1.6,gasHeight(q.y));
  // Scale the reconstructed glow with the simulation grid. Broad amber
  // scatter wraps around a billet even when the flame is behind it.
  float lod = detail == 0 ? 3. : detail == 1 ? 3.65 : 4.15;
  vec4 spill = textureLod(field,q,lod);
  vec3 broad = textureLod(field,q,lod+2.).rgb;
  // Preserve the heat at two scales for the later refraction pass.
  vec2 thermal = vec2(dot(spill.rgb,vec3(.61,.79,.92)),dot(broad,vec3(.61,.79,.92)));
  vec2 ripple = vec2(0.);
  vec4 turbulenceMap = vec4(.5);
  if (detail > 0) {
    turbulenceMap = noise4(p * vec2(3.45,2.2) - vec2(0.,t*1.56));
    ripple = (turbulenceMap.xy - .5) * .017;
    ripple += (turbulenceMap.zw - .5) * .003;
    if (detail > 1) ripple += (noise4(p*8. - vec2(-.14,t*4.)).xy - .5) * .003;
  }
  vec3 bloom = max(vec3(0.),mix(spill.rgb, broad, .55) - .018);
  vec3 spillLight = bloom*vec3(.71,.64,.59);
  spillLight += max(vec3(0.),textureLod(field,q,lod-1.8).rgb - .17)*.18;
  float halo = 0.;
  float lintel = min(1.,opening - arch * sq(p.x / plate.w));
  float clearance = openSky ? 1.-smoothstep(1.22,1.63,p.y)
    : 1.-smoothstep(lintel - .096,lintel,p.y);
  thermal *= clearance;
  vec3 center = vec3(.27,.58,.842);
  mat3 radiance = mat3(0.);
  float transmission = 1.;
  if (clearance > 0. && abs(p.x) < .742 && p.y > .05) {
    // Nine ray samples per eight volume slices. Avoid matching the
    // texture frequency, which biases the bright cores of narrow jets.
    int n = 6 + 3*detail;
    float stride = 1. / (3.*float(n));
    vec2 billow = noise4(vec2(1.2*p.x,.75*p.y-.56*t) + .04*(turbulenceMap.xy-.5)).xy-.5;
    vec2 bend = (billow * (.041-.0205*smoothstep(.48,.77,p.y)) + ripple) * smoothstep(.18,.58,p.y);
    vec2 scene = (p - lens.zw) / lens.xy;
    // End each ray at the first piece of wood or iron. The depth test
    // at output resolution still protects the silhouette on enlargement.
    float stopAt = textureLod(solids,scene,0.).a * 1.4 - .15;
    // One cell may straddle the wood. Skip only whole cells behind
    // it and keep the fractional visibility for that last sample.
    float boundary = stopAt * (3.*float(n));
    int covered = int(floor(boundary));
    float stepSize = stride * clearance;
    float lastFraction = 1.-fract(boundary);
    vec3 exposed = smoothstep(vec3(stopAt-.1),vec3(stopAt+.08),vec3(.24,.52,.78));
    halo = dot(spillLight,.16+.84*exposed)*clearance*smoothstep(.0,.1,p.y);
    float sn = sin(16.*stride), cs = cos(16.*stride);
    float turn = 2.*cs;
    vec2 origin = q + ripple*.38 + bend*1.25;
    vec2 drift = ripple*.54 - bend*1.2;
    // Test the center of each bent segment against a filtered mask.
    vec3 live = vec3(textureLod(activity,origin+drift/6.,1.).r,
                     textureLod(activity,origin+.5*drift,1.).g,
                     textureLod(activity,origin+drift*(5./6.),1.).b);
    // Reject covered bands before evaluating the finer tracer.
    live *= step(vec3(stopAt),vec3(1./3.,2./3.,1.));
    if (any(greaterThan(live,vec3(0.)))) {
      vec2 core = detail > 0 ? origin+.5*drift : q;
      vec3 body = textureLod(field,core,3.3).rgb;
      vec3 edgeA,edgeB,foldTracer;
      float variation = 1.;
      float wisp;
      vec2 ends;
      if (detail > 0) {
        vec2 path = .7*vec2(.004*(turbulenceMap.y-.5) + bend.x*.5 + .0024,.0035 + .003*air);
        float focus = detail > 1 ? .91 : .44;
        vec4 mid = textureLod(field,core,focus);
        // A fold spans only its own third of the bent ray. Reuse the
        // three tracer samples to locate both endpoints in every band.
        vec4 farEnd = textureLod(field,origin+path,focus);
        vec4 nearEnd = textureLod(field,origin+drift-path,focus);
        wisp = mid.a;
        ends = mix(vec2(mid.a),vec2(farEnd.a,nearEnd.a),.73);
        vec3 lo = mix(mid.rgb,farEnd.rgb,1./3.);
        vec3 hi = mix(mid.rgb,nearEnd.rgb,1./3.);
        edgeA = vec3(farEnd.r,lo.g,hi.b);
        edgeB = vec3(lo.r,hi.g,nearEnd.b);
        foldTracer = textureLod(field,core,2.35).rgb;
        variation = .84 + .32*turbulenceMap.x;
      } else {
        vec4 mid = textureLod(field,q,0.);
        wisp = mix(spill.a,mid.a,.67);
        ends = vec2(wisp);
        edgeA = mid.rgb;
        edgeB = edgeA;
        foldTracer = body;
      }
      // Light reaching the smoke comes from the nearby sheet and
      // a wider area just below it. Keep the three depths separate.
      vec3 below = textureLod(field,vec2(q.x,gasRow(p.y-.107)),lod+.72).rgb;
      vec3 scatterLight = .29*spill.rgb+.57*below;
      vec3 incoming = smoothstep(vec3(.028),vec3(.29),scatterLight+.23*dot(scatterLight,vec3(1.)));
      // Fine strands of cooling soot catch the light as they rise.
      // Let the fine smoke vary along the ray just as the hot folds do.
      vec2 strands = .19+.47*smoothstep(.025,.26,wisp)
        + 1.48*smoothstep(vec2(.007),vec2(.11),ends-spill.a);
      strands *= smokeAmount;
      // Keep zero for an empty layer. Fold the incident light into the
      // occupied channels before marching, once per ray.
      vec3 incident = textureLod(irradianceMap,vec2(.5+.5625*p.x,p.y),0.).gba;
      vec3 smokeLight = sign(live)*(.003+.077*incident+.61*incoming*(.56+1.03*incident));
      // Carry each channel's near and far profile through the layer.
      float lookBlue = look == 2 ? 2.45 : .61;
      // Balance cooler amber folds and nearly white hot soot separately.
      vec4 balance = look == 0 || look == 4 || look == 6 ? vec4(.293,.092,.205,.33)
        : look == 1 ? vec4(.298,.09,.18,.254) : vec4(.302,.076,.117,.091);
      // In Flame Noir only emitted light retains color. Smoke can be
      // bright in front of a dark wall without becoming another flame.
      // Regular Noir reserves green for direct flame emission. Distribute
      // smoke over red and blue with the same .6/.3/.1 depth weight.
      vec3 smokeTint = look == 6 ? vec3(.73) : look == 5 ? vec3(1.2,0.,.96) : vec3(1.,.601,.357);
      // Expand just the three depth bands. Constant channel and matrix
      // indices keep the GPU from selecting among all three at each
      // step. Preserve front-to-back transmission and per-ray lengths.
${[2,1,0].map(band => `      if (smokeLight[${band}]>0.) {
        const int band = ${band};
        float phase = 5.*p.y-8.*stride+float(band+1)*(16./3.);
        // The ray only needs the sine as its path turns. Advance it
        // from the previous two angles with the sine addition identity.
        float twist = sin(phase);
        float last = cs*twist+sn*cos(phase);
        vec3 start = folds(edgeA[band],foldTracer[band],body[band],variation);
        vec3 end = detail > 0 ? folds(edgeB[band],foldTracer[band],body[band],variation) : start;
        vec3 color = vec3(0.);
        float moment = 0.;
        int count = (band+1)*n-covered;
        int steps = min(n,count);
        // Issue two independent gas reads before integrating the nearer
        // cell. The second sample is ignored if the wood cuts a pair short.
        vec2 swing = .009*(turbulenceMap.xy-.5);
        for (int pair=0; pair<steps; pair+=2) {
          float index = float((band+1)*n-pair);
          float nearZ = (index-.5)*stride, farZ = (index-1.5)*stride;
          float next = turn*twist-last;
          vec4 a = textureLod(gases,vec3(origin+drift*nearZ+swing*twist,nearZ),0.);
          vec4 b = textureLod(gases,vec3(origin+drift*farZ+swing*next,farZ),0.);
          last = next;
          twist = turn*next-twist;
          for (int j=0; j<2; j++) {
            int i = pair+j;
            if (i>=steps) break;
            vec4 cell = j==0 ? a : b;
            float z = j==0 ? nearZ : farZ;
            if (cell.b <= .021 && cell.a <= .14) continue;
            vec3 fold = mix(start,end,3.*z-float(band));
            float span = i+1 == count ? stepSize*lastFraction : stepSize;
            // Fresh vapour carries little hot soot. The brighter sheets
            // form as air mixes into the gas and the carbon incandesces.
            float haze = max(0.,cell.a-.14)*(1.-smoothstep(.165,.48,cell.r))*mix(strands.x,strands.y,z);
            // Bound the optical depth even at the smokiest setting.
            haze = min(haze,2.16);
            // A fold can screen a hotter sheet behind it even before
            // all of its soot is bright enough to emit visible light.
            float sootMass = max(0.,cell.b-.021)*(.64+.12*fold.y+.93*fold.z);
            float carbon = sootMass*(1.-smoothstep(.105,.41,cell.g));
            float hot = .8*cell.r+.255*cell.b-.5*cell.g-.05+fold.x*smoothstep(.026,.35,cell.b);
            // Compress the hottest folds before converting to color so
            // that neighboring sheets keep structure during a flare.
            hot = max(0.,hot-.68*max(0.,hot-.91));
            // Approximate hot soot with Wien's law at 620, 550 and 460 nm.
            // Temperature is a visual proxy. Normalize each channel at
            // 1920 K before applying exposure and white balance below.
            float temperature = 1085.+683.*hot+165.*cell.r;
            vec3 spectrum = exp2(vec3(33480.,37740.,45125.)*(1./1920.-1./temperature));
            // A faint blue reaction zone sits at the edge of a fresh
            // fold. Let luminous soot overwhelm it as the fuel burns.
            float fringe = sat(1. - abs(12.*cell.g-1.17));
            float fresh = sat(min(20.*(cell.b-.021),1.-2.88*cell.b));
            float skin = fold.y*(1.-fold.y);
            float root = sq(fringe)*fresh*sat(4.8*cell.r-.58)*(.056*fold.y+11.*sq(skin));
            // Integrate from the viewer into the hearth. The midpoint
            // approximation to Beer extinction is (1 - tau/2)/(1 + tau/2).
            // Even a full cell at maximum density has tau below 1.
            float tau = span*(6.12*sootMass+3.8*haze);
            float stepVisibility = transmission/(1.+.5*tau);
            float glow = 35.*carbon*(.021+.305*fold.y+1.49*fold.z);
            // Retain amber in translucent folds without tinting the
            // near-white highlights at the hottest part of a sheet.
            float white = sat((temperature-1850.)*.0028);
            vec3 luminous = glow*spectrum*vec3(1.,balance.xy+white*balance.zw);
            luminous += vec3(.26,4.27,9.24)*root*lookBlue;
            luminous += smokeTint*(smokeLight[band]*haze);
            luminous *= span*stepVisibility;
            float mass = dot(luminous,vec3(.6,.3,.1));
            moment += z*mass;
            color += luminous;
            transmission -= tau*stepVisibility;
          }
        }
        float weight = dot(color,vec3(.6,.3,.1));
        center[band] = (moment + .0001*center[band]) / (weight+.0001);
        radiance[band] = color;
      }`).join('\n')}
    }
  }
  rear = vec4(${encoding}*sqrt(radiance[0]),center.r);
  middle = vec4(${encoding}*sqrt(radiance[1]),center.g);
  front = vec4(${encoding}*sqrt(radiance[2]),center.b);
  optics = vec4(thermal,halo,transmission);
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
  // The march has already clipped each cell against its solid.
  // Reject light crossing a silhouette during upsampling, but let a
  // thin sheet that grazes the wood retain its measured brightness.
  vec3 weight = smoothstep(vec3(z-.032),vec3(z+.006),vec3(a.w,b.w,c.w));
  return mat3(a.rgb*a.rgb,b.rgb*b.rgb,c.rgb*c.rgb) * weight / ${encoding * encoding};
}
`

// Estimate lens scatter from visible light, including incandescent splits
// and the coal bed. Black iron and solid wood must eclipse a rear flame
// before its light can contribute to the camera's point spread.
export const highlights = optics + `
void main() {
  vec2 p = vec2((uv.x-.5)*1.6,gasHeight(uv.y));
  vec2 st = (p - lens.zw) / lens.xy;
  vec4 surface = textureLod(solids,st,0.);
  vec2 q = layer(uv);
  vec4 a = textureLod(farLight,q,0.);
  vec4 b = textureLod(midLight,q,0.);
  vec4 c = textureLod(nearLight,q,0.);
  vec3 flux = energyAt(a,b,c,surface.a) + surface.rgb*surface.rgb;
  float hot = dot(flux,vec3(.36,.55,.09));
  result = vec4(min(flux,vec3(2.)) * (.5*smoothstep(.21,.84,hot)),sqrt(hot));
}`

export const composite = optics + `
uniform sampler2D scatter;
uniform sampler2D opticsMap;
uniform float exposure;
uniform vec2 slab;
uniform sampler2D emberBed;
uniform float distortion;
uniform float opening;
uniform float arch;
uniform vec4 plate;

// Trace the exposed top of the slab back into the light already visible
// above it. The glare map includes silhouettes from logs and grate bars.
vec3 hearth(vec2 p,vec3 surface) {
  float y = -p.y;
  float sheen = slab.y;
  float portion = y/slab.x;
  vec2 opposite = vec2(p.x*(1.01+.11*y),.106+y*(2.1-.57*sheen));
  vec2 grain = noise4(p*vec2(1.3,4.5)).zw-.5;
  opposite += grain*vec2(.011,.051)*(1.17-sheen);
  vec2 screen = (opposite - lens.zw)/lens.xy;
  vec2 margin = min(screen,1.-screen);
  float visible = smoothstep(0.,.05,min(margin.x,margin.y));
  vec4 blurred = textureLod(scatter,toUV(opposite),2.74-2.12*sheen+.67*portion);
  vec3 reflected = sqrt(blurred.rgb)*vec3(.92,.61,.38)+blurred.a*vec3(.51,.23,.066);
  float ends = smoothstep(.0,.018,y)*(1.-smoothstep(.93,1.,portion));
  float edge = 1.-smoothstep(.46,.75,abs(p.x));
  float weight = visible*edge*ends*(.19+.35*sheen);
  return surface*(1.-weight*.395)+reflected*weight*(.67+.48*surface.r);
}
uniform int look;

// A little tooth in the paper and silver grain in the film. Keep it
// stationary on the display as the light changes behind it.
float grain() {
  vec3 v = fract(gl_FragCoord.xyx*vec3(.1031,.103,.0973));
  v += dot(v,v.yzx+33.33);
  return fract((v.x+v.y)*v.z)-.5;
}

vec3 ink(float key,vec3 flux) {
  // An engraved print. Two sets of tapered strokes cross in shadow.
  // Irregular spacing comes from fibers in the paper, fixed in place.
  vec2 pos = gl_FragCoord.xy*min(1.,1080./float(textureSize(solids,0).y));
  vec4 fiber = noise4(pos*.0091)-.5;
  float tooth = .085*grain()+.076*fiber.z;
  float wash = key/(.287+key)+.058*fiber.w+.35*tooth;
  vec2 pitch = mat2(.125,.107,-.087,.161)*pos+.27*fiber.xy;
  vec2 stroke = abs(fract(pitch)-.5);
  vec2 width = .325*(1.-smoothstep(vec2(.09,.015),vec2(.64,.38),vec2(wash)));
  vec2 hatch = smoothstep(stroke-.09,stroke+.09,width+tooth)*min(11.*width,1.);
  float edge = smoothstep(.098,.28,fwidth(key/(.287+key)));
  float paper = smoothstep(.012,.792,wash)*(1.-.57*hatch.x)*(1.-.49*hatch.y);
  // A second, translucent vermilion plate follows only the living flame.
  float pigment = smoothstep(.015,.17,flux.r)*(1.-smoothstep(.62,.84,wash));
  vec3 stock = vec3(.997,.915,.763)-vec3(.017,.53,.60)*pigment;
  vec3 black = vec3(.048,.054,.062);
  return mix(black,stock,paper*(1.-.6*edge))+tooth*(.24+.46*paper);
}

// A soft shoulder keeps the core of a bright flame from clipping hard.
vec3 shoulder(vec3 color) {
  vec3 over = max(vec3(0.),color - .73);
  return min(color,vec3(.73)) + over / (1. + over * 3.12);
}

vec3 cel(vec3 color,float key,vec3 flux) {
  // Quantize brightness after the same highlight rolloff as Natural.
  // Scale all three channels together, including along the outlines.
  vec3 base = min(shoulder(color),vec3(1.));
  float value = max(base.r,max(base.g,base.b));
  float y = key/(.32+key);
  float slope = fwidth(y);
  float feather = clamp(.48*fwidth(value),.009,.064);
  vec3 stops = vec3(.151,.383,.711);
  vec3 fill = smoothstep(stops-feather,stops+feather,vec3(value));
  float paint = .057+dot(fill,vec3(.189,.263,.466));
  float lit = max(smoothstep(.016,.071,flux.r),smoothstep(.56,.71,y));
  float edge = smoothstep(.068,.208,slope)*(.946-.57*lit);
  return base*(paint*(1.-edge)/max(.057,value));
}

vec3 noir(float key) {
  // A deep toe, bright silver midtones and a long highlight rolloff.
  vec2 d = uv-.5;
  float x = max(0.,key-.013)*(1.18-.49*dot(d,d));
  float silver = x*(1.91*x+.048)/(x*(1.91*x+.39)+.127);
  return vec3(silver+.147*silver*(1.-silver)*grain());
}

vec3 tone(vec3 color,vec3 flux) {
  if (look == 1) {
    color = pow(max(color, vec3(0.)), vec3(1.08)) * vec3(1.015,.981,.992);
    color += vec3(.012,.024,.039) * (1. - smoothstep(.04,.47,color.r));
  } else if (look == 2) {
    // Keep the color accent local to the blue reaction zone.
    float cobalt = smoothstep(.0,.35,${encoding}*(sqrt(flux.b)-sqrt(flux.r)));
    color *= mix(vec3(1.042,1.015,1.),vec3(.83,1.,1.065),cobalt);
  } else if (look >= 3) {
    float key = dot(color,vec3(.39,.49,.12));
    if (look == 3) return ink(key,flux);
    if (look == 4) return cel(color,key,flux);
    vec3 silver = noir(key);
    if (look == 5) {
      // Only visible fire gets the top of the silver range. Ease into
      // that curve through translucent edges, even over bright coals.
      float fire = flux.g / (flux.g + .009);
      float value = silver.r;
      float level = value * max(1.,exposure);
      float hearth = .84*value / (1.+.34*level*level);
      float flame = value + .72*value*(1.-value);
      // Leave room for the brightness slider without clipping the folds.
      flame /= 1. + max(0.,exposure-1.)*flame;
      return vec3(mix(hearth,flame,fire));
    }
    // The film curve already includes the light of the flame. Add only
    // its chroma to keep the brightness continuous at translucent edges.
    // Neutral smoke and anything hidden by a log contribute no tint.
    vec3 flame = shoulder(sqrt(flux));
    vec3 tint = flame-dot(flame,vec3(.39,.49,.12));
    return silver+1.12*tint;
  }
  return shoulder(color);
}

vec3 sceneColor(vec4 surface,out vec3 flux) {
  vec2 q = toUV(view(uv));
  // The room has its own dynamic light. Outside the fire volume
  // clamping a ray to the nearest texel would repeat it up the wall.
  if (q.x < 0. || q.y < 0. || q.x > 1. || q.y > 1.) {
    vec3 color = surface.rgb;
    if (detail > 0 && q.y < 0. && q.y > -slab.x && abs(q.x-.5) < .47) {
      color = hearth(view(uv),color);
    }
    flux = vec3(0.);
    return color;
  }
  vec2 coords = layer(q);
  vec4 haze = textureLod(opticsMap,coords,0.);
  vec2 p = view(uv);
  float clearance = openSky ? 1.-smoothstep(1.22,1.63,p.y)
    : smoothstep(0.,.096,min(1.,opening-arch*sq(p.x/plate.w))-p.y);
  float thermal = haze.r+.38*haze.g;
  vec2 gradient = vec2(dFdx(thermal),dFdy(thermal))*(.019/max(.0001,dFdy(p.y)));
  float obstruction = surface.a*1.4-.15;
  // Hot gas refracts the view even where it is too clean to glow.
  // Visibility ends at the first solid. Above the bed an extra
  // layer of rising air persists after the last flames have died.
  vec2 shimmer = vec2(0.);
  float emberAir = 0.;
  if (distortion > 0. && p.y > .0 && clearance > 0. && abs(p.x)<.724) {
    float bed = 0.;
    if (p.y < .42) {
      // Reconstruct the bed below the front rail. The usual depth
      // cutoff protects the grate but also hides the closest coals.
      float z = obstruction-.5;
      float w = 1.-z/3.1;
      float height = .5+(p.y-.5)*w;
      float embers = smoothstep(.048,.083,height)*(1.-smoothstep(.136,.16,height));
      embers *= smoothstep(.05,.22,surface.r-.43*surface.g)*smoothstep(.42,.58,surface.a);
      vec2 bedUV = mix(vec2(.5+p.x/1.29,.91-1.77*p.y),vec2(.5+p.x*w/1.29,.55-z),embers);
      vec4 crust = textureLod(emberBed,bedUV,0.);
      bed = coals*sat(.14+1.08*crust.r+.26*crust.b-.31*crust.g);
      bed *= 1.-smoothstep(.092,.42,p.y);
      emberAir = embers*(.39*coals+.31*bed);
    }
    float roomAir = 1.-smoothstep(.67,.916,obstruction);
    float airHeat = smoothstep(.012,.232,.14*(1.-haze.a)+.46*thermal*roomAir);
    float heat = sat(airHeat+.90*bed*roomAir);
    heat *= clearance*smoothstep(0.,.058,p.y)*(1.-smoothstep(.51,.72,abs(p.x)));
    float path = max(emberAir,heat*(1.-smoothstep(.56,.76,surface.a)));
    // Skip both noise samples when even the largest eddy falls below
    // the displacement cutoff. Cool air and iron need no refraction.
    if (path*distortion > .0012) {
      vec4 drift = noise4(p*vec2(.93,1.2)-vec2(.019,.29)*t);
      vec4 wave = noise4(p*vec2(1.98,2.7)+.085*(drift.xy-.5)-vec2(-.037,.74)*t);
      vec2 eddy = .52*(drift.xy-.5)+.69*(wave.xy-.5)+.31*(drift.zw-.5);
      shimmer = (.92*eddy-.42*clamp(gradient,vec2(-.5),vec2(.5)))*vec2(1.,.74)*path*distortion*.021;
    }
  }
  // Preserve the near ironwork and any wood crossing in front. Do not
  // pull a silhouette into the hot air behind it.
  if (dot(shimmer,shimmer) > 1e-9) {
    vec4 bent = textureLod(solids,uv+shimmer/lens.xy,0.);
    float visible = max(1.-smoothstep(.615,.764,bent.a),smoothstep(0.,.09,emberAir));
    visible *= 1.-smoothstep(.047,.14,abs(bent.a-surface.a));
    surface = mix(surface,bent,visible);
    coords = layer(q+vec2(.34,.54)*shimmer*visible);
  }
  vec4 rear = textureLod(farLight,coords,0.);
  vec4 middle = textureLod(midLight,coords,0.);
  vec4 front = textureLod(nearLight,coords,0.);
  // Sum overlapping radiance in approximate linear light. Preserve thin
  // golden layers over charred wood instead of clipping every intersection.
  flux = energyAt(rear,middle,front,surface.a);
  // A resolved solid hides most of the diffuse glow behind it.
  // Fade with coverage so thin iron bars keep antialiased edges.
  float halo = haze.z * (1. - .65 * surface.a) * (1.-.66*smoothstep(.01,.29,surface.a));
  vec3 color = sqrt(haze.w * surface.rgb * surface.rgb + flux);
  if (detail > 0) {
    vec3 soft = textureLod(scatter,q,2.).rgb;
    vec3 wide = textureLod(scatter,q,4.).rgb;
    // Taper the blur at the edge of the scatter map.
    vec2 rim = abs(q-.5);
    float fade = smoothstep(0.,.045,.5-max(rim.x,rim.y));
    color += (.142 * soft + .182 * wide) * vec3(1.,.765,.6)*fade;
    halo *= .48;
  }
  color += vec3(.71,.255,.072) * halo;
  return color;
}

void main() {
  // Take contour derivatives after the room and flame paths rejoin.
  vec3 flux;
  vec4 surface = textureLod(solids,uv,0.);
  vec3 color = sceneColor(surface,flux);
  // Carry the original silhouette through the display pass. FXAA can
  // read depth and color together, even where hot air bends the view.
  result = vec4(clamp(tone(color,flux)*exposure,0.,1.),surface.a);
}`

// An FXAA-style search on the final image, before the spark trails.
// Narrow plumes change too quickly to reuse pixels from earlier frames.
export const antialias = `
in vec2 uv;
out vec4 result;
uniform sampler2D displayColor;
uniform bool blocks;

float luma(vec4 c) {
  return dot(c.rgb,vec3(.30,.59,.11));
}

// Follow the half-pixel line between two rows or columns. Stop where
// the edge turns, leaving the distance and the side it turns towards.
vec2 follow(vec2 edge, vec2 stepAlong, float middle, float threshold) {
  float distance = 1.;
  float delta = 0.;
  for (int i=0; i<5; i++) {
    delta = luma(textureLod(displayColor,edge+stepAlong*distance,0.))-middle;
    if (abs(delta) >= threshold) return vec2(distance,delta);
    distance += i < 2 ? 1. : 2.;
  }
  return vec2(11.,0.);
}

void main() {
  vec2 pixel = 1./vec2(textureSize(displayColor,0));
  vec2 x = vec2(pixel.x,0.), y = vec2(0.,pixel.y);
  vec4 here = textureLod(displayColor,uv,0.);
  vec4 west = textureLodOffset(displayColor,uv,0.,ivec2(-1,0));
  vec4 east = textureLodOffset(displayColor,uv,0.,ivec2(1,0));
  vec4 north = textureLodOffset(displayColor,uv,0.,ivec2(0,1));
  vec4 south = textureLodOffset(displayColor,uv,0.,ivec2(0,-1));
  float mid = luma(here);
  float left = luma(west), right = luma(east);
  float up = luma(north), down = luma(south);
  float lightest = max(mid,max(max(left,right),max(up,down)));
  float darkest = min(mid,min(min(left,right),min(up,down)));
  float contrast = lightest-darkest;
  float limit = blocks ? max(.067,.2*lightest) : max(.042,.12*lightest);
  if (contrast < limit) {
    result = vec4(here.rgb,1.);
    return;
  }
  if (!blocks) {
    vec4 dz = abs(vec4(west.a,east.a,north.a,south.a)-here.a);
    if (max(max(dz.x,dz.y),max(dz.z,dz.w)) < .012 && contrast < .61) {
      result = vec4(here.rgb,1.);
      return;
    }
  }
  float nw = luma(textureLodOffset(displayColor,uv,0.,ivec2(-1,1)));
  float ne = luma(textureLodOffset(displayColor,uv,0.,ivec2(1,1)));
  float sw = luma(textureLodOffset(displayColor,uv,0.,ivec2(-1,-1)));
  float se = luma(textureLodOffset(displayColor,uv,0.,ivec2(1,-1)));
  float h = abs(nw+sw-2.*left)+2.*abs(up+down-2.*mid)+abs(ne+se-2.*right);
  float v = abs(nw+ne-2.*up)+2.*abs(left+right-2.*mid)+abs(sw+se-2.*down);
  vec2 normal = h>v ? y : x;
  vec2 along = h>v ? x : y;
  vec2 sides = (h>v ? vec2(down,up) : vec2(left,right)) - mid;
  bool negative = abs(sides.x)>abs(sides.y);
  if (negative) normal = -normal;
  float slope = negative ? sides.x : sides.y;
  float level = mid+.5*slope;
  vec2 edge = uv+.5*normal;
  vec2 a = follow(edge,along,level,.25*abs(slope));
  vec2 b = follow(edge,-along,level,.25*abs(slope));
  vec2 nearest = a.x<b.x ? a : b;
  float shift = nearest.y*slope > 0. ? .5-nearest.x/(a.x+b.x) : 0.;
  // Thin highlights can have the same luma on both sides. Give them a
  // small coverage correction without softening the entire texture.
  float mean = (2.*(left+right+up+down)+nw+ne+sw+se)/12.;
  float subpixel = (blocks ? .31 : .38)*sq(smoothstep(.0,1.,abs(mean-mid)/contrast));
  vec2 pos = uv+normal*max(shift,subpixel);
  result = vec4(textureLod(displayColor,pos,0.).rgb,1.);
}`
