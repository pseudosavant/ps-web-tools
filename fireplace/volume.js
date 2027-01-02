import { windGrid } from './flow.js'

const wake = .116

// Cache the frame of each log section once per display frame. Both halves
// have their own axis, roll and cut length after a log breaks.
export function sectionFrames(out,logs) {
  for (let i=0;i<logs.length;i+=8) {
    const j = i*2
    if (!logs[i+3]) {
      out[j+15] = 0
      continue
    }
    const x = logs[i+4]-logs[i], y = logs[i+5]-logs[i+1], z = logs[i+6]-logs[i+2]
    const span = Math.sqrt(x*x+y*y+z*z)
    const inv = 1/Math.sqrt(x*x+z*z)
    out[j] = x
    out[j+1] = y
    out[j+2] = z
    out[j+3] = 1/(span*span)
    const s = Math.sin(logs[i+7]), c = Math.cos(logs[i+7])
    // Rotate the two transverse basis vectors by the same roll that
    // maps the cross section into the scene. Gas takes the transpose.
    const ux = -x*inv*y/span, uy = 1/(inv*span), uz = -z*inv*y/span
    out[j+4] = c*ux-s*z*inv
    out[j+5] = c*uy
    out[j+6] = c*uz+s*x*inv
    out[j+7] = span
    out[j+8] = -s*ux-c*z*inv
    out[j+9] = -s*uy
    out[j+10] = -s*uz+c*x*inv
    out[j+11] = 1/logs[i+3]
    out[j+12] = logs[i]
    out[j+13] = logs[i+1]
    out[j+14] = logs[i+2]
    out[j+15] = logs[i+3]
  }
}

// Test each section against the slice centers within reach of its wake.
// Split each slice into four columns and four rows. A short piece on
// one side of a broken log cannot deflect gas across the entire fire.
// Pack indices + 1 into two words per tile, seven per word. A zero
// nibble ends a list. Traverse backwards to keep the summation order.
export const sliceWords = 4*4*2
export function sliceBatches(logs,depth,boxes,lists) {
  lists.fill(0,0,depth*sliceWords)
  for (let i = 0; i < depth*4; i += 4) {
    boxes[i] = boxes[i+1] = 1
    boxes[i+2] = boxes[i+3] = -1
  }
  for (let k = logs.length-8; k >= 0; k -= 8) {
    const radius = logs[k+3]
    if (radius < Math.fround(.006)) continue
    // Leave a little margin for rounding in the fragment shader.
    const reach = radius + wake + 1e-6
    const z0 = logs[k+2], z1 = logs[k+6]
    const start = Math.max(0,Math.ceil((Math.min(z0,z1)-reach+.5)*depth-.5))
    const end = Math.min(depth-1,Math.floor((Math.max(z0,z1)+reach+.5)*depth-.5))
    const x = logs[k], y = logs[k+1]
    const dx = logs[k+4]-x, dy = logs[k+5]-y, dz = z1-z0
    const low = Math.min(z0,z1), high = Math.max(z0,z1)
    const invZ = Math.abs(dz) < 1e-6 ? 0 : 1/dz
    const half = Math.abs(reach*invZ)
    for (let i = start; i <= end; i++) {
      // Bound just the portion of the axis reaching this slice. A plane
      // beyond an end cuts a smaller disk from its spherical wake.
      const z = (i+.5)/depth-.5
      const offset = Math.max(0,low-z,z-high)
      const pad = Math.sqrt(Math.max(0,reach*reach-offset*offset))
      const mid = (z-z0)*invZ
      const from = invZ ? Math.max(0,mid-half) : 0
      const to = invZ ? Math.min(1,mid+half) : 1
      const left = Math.max(-.69,x+dx*(dx<0 ? to : from)-pad)
      const right = Math.min(.69,x+dx*(dx<0 ? from : to)+pad)
      const bottom = y+dy*(dy<0 ? to : from)-pad
      const top = Math.min(.81,y+dy*(dy<0 ? from : to)+pad)
      const b = i*4
      // Same world-space boundaries as evolve. Extend the outer rows
      // through the floor and the top of the wake.
      const first = Math.max(0,Math.floor(2.8*left+2))
      const last = Math.min(3,Math.floor(2.8*right+2))
      const lower = Math.min(3,Math.max(0,Math.floor(bottom*5)))
      const upper = Math.min(3,Math.max(0,Math.floor(top*5)))
      for (let row=lower;row<=upper;row++) {
        for (let col=first;col<=last;col++) {
          const j = i*sliceWords+row*8+col*2
          const head = lists[j]
          lists[j+1] = (lists[j+1] << 4) | (head >>> 24)
          lists[j] = ((head & 0xffffff) << 4) | (k/8+1)
        }
      }
      boxes[b] = Math.min(boxes[b],left)
      boxes[b+1] = Math.min(boxes[b+1],bottom)
      boxes[b+2] = Math.max(boxes[b+2],right)
      boxes[b+3] = Math.max(boxes[b+3],top)
    }
  }
}

// Transport and the fine tracers share the same large eddies.
export const carrier = windGrid + `
const float wakeReach = ${wake};
uniform sampler2D vortices;
uniform float crosswind;
vec3 ray(vec2 p,float z) {
  return vec3((p - vec2(0.,.5)) * (1. - z / 3.1) + vec2(0.,.5),z);
}

vec3 velocityAt(vec3 p,vec4 flow,out vec4 g) {
  // Vortices perpendicular to the grate as well as along it. Advect
  // eddies with the hot gas to hold a coherent curl over several frames.
  vec2 s = vec2(p.x,p.y - t*.64);
  vec2 v = textureLod(vortices,s * vec2(.74,.47) + p.z*vec2(.28,-.21) + vec2(t*.04,.2),0.).rg-.5;
  vec2 w = textureLod(vortices,vec2(p.z,s.y) * vec2(.91,.67) + p.x * vec2(.56,.14) - vec2(.23,.04*t),0.).rg-.5;
  g = noise4(s * vec2(1.9,.98) + p.z * vec2(-1.3,.66) + v*.032);
  vec2 curl = textureLod(vortices,s*vec2(1.47,1.1)+v*.073-p.z*.38+vec2(.054*t,.08*t),0.).rg-.5;
  vec3 velocity = vec3(v.x*1.08+.15*(g.x-.5),draftSpeed()+.57*v.y+.27*w.y,w.x*.47+.15*(g.z-.5));
  float spin = smoothstep(.035,.33,flow.w);
  velocity.xy += curl*vec2(.82,.54)*(.67+.91*spin);
  velocity += flow.xyz * vec3(.84,.46,.69);
  velocity.xz -= p.xz * (.13 + p.y*.48);
  velocity.x += crosswind*smoothstep(.21,.78,p.y);
  return velocity;
}

vec3 bendAround(vec3 velocity,vec3 axis,float invAxis2,vec3 radial,float dist,float radius,out vec3 normal) {
  // Potential flow around the cross section. Split the updraft on
  // the underside and bring it back together in the wake. Keep the
  // component parallel to the grain, including on a sloping log.
  normal = radial / max(.0001,dist+radius);
  vec3 crossflow = velocity - axis * (dot(axis,velocity)*invAxis2);
  float influence = sq(radius / max(radius,radius+dist))
    * (1. - smoothstep(.041,wakeReach,dist));
  return influence * (crossflow - 2. * normal * dot(normal,crossflow));
}

vec3 limitBend(vec3 delta) {
  return .83 * delta * inversesqrt(1. + .86*dot(delta,delta));
}`

// A camera-aligned volume stores the fire in a frustum extending from
// behind the fuel to the front of the grate. Four slices share each draw.
export const volume = carrier + `
in vec2 uv;
layout(location=0) out vec4 a;
layout(location=1) out vec4 b;
layout(location=2) out vec4 c;
layout(location=3) out vec4 d;
uniform highp sampler3D gases;
uniform sampler2D outlets;
uniform vec4 frames[56];
uniform vec4 planes[7];
uniform float cuts[7];
uniform vec4 source[7];
uniform float dt;
uniform int batch; // first slice of the current draw
uniform int lanes;
uniform ivec2 listAt[${2*sliceWords}];
uniform float dz;
uniform float phase;
uniform float smokeAmount;
uniform vec4 region[4];

vec3 grid(vec3 p) {
  return vec3(toUV((p.xy-vec2(0.,.5))/(1.-p.z/3.1)+vec2(0.,.5)),p.z+.5);
}
vec4 sampleGas(vec3 back, out float mixing) {
  mixing = 0.;
  vec4 gas = textureLod(gases,back,0.);
  // Estimate the mixing introduced by linear interpolation. Limit the
  // curvature correction near steep fronts and the fuel bed.
  if (gas.r > .055 && detail > 0) {
    vec3 f = fract(back*vec3(textureSize(gases,0))-.5);
    vec3 weight = f*(1.-f);
    vec4 xm = textureLodOffset(gases,back,0.,ivec3(-1,0,0));
    vec4 xp = textureLodOffset(gases,back,0.,ivec3( 1,0,0));
    vec4 sx = xm + xp;
    vec4 ym = textureLodOffset(gases,back,0.,ivec3(0,-1,0));
    vec4 yp = textureLodOffset(gases,back,0.,ivec3(0, 1,0));
    vec4 sy = ym + yp;
    vec4 zm = textureLodOffset(gases,back,0.,ivec3(0,0,-1));
    vec4 zp = textureLodOffset(gases,back,0.,ivec3(0,0, 1));
    vec4 sz = zm + zp;
    // The fuel changes fastest along the sides of a rising jet.
    // Reuse the six curvature taps. Account for the wider spacing
    // between depth slices when estimating the gradient.
    vec3 gradient = vec3(xp.g-xm.g,yp.g-ym.g,zp.g-zm.g);
    gradient *= .5*vec3(textureSize(gases,0))*vec3(.625,1.,1.);
    // Convert the gradient in the projected grid to world space.
    gradient.xy /= 1.-(back.z-.5)/3.1;
    gradient.z += dot(gradient.xy,(back.xy-.5)*vec2(1.6,1.))/3.1;
    mixing = smoothstep(.36,9.,dot(gradient,gradient));
    vec3 correction = .5*(gas.rgb*(2.*dot(weight,vec3(1.)))-mat3(sx.rgb,sy.rgb,sz.rgb)*weight);
    vec3 limit = min(.21*gas.rgb,vec3(.038,.018,.035));
    // Short steps resample the volume more often per second.
    gas.rgb += clamp(correction,-limit,limit)*(.35+.14*sat(2.-120.*dt));
    // Preserve small folds in the cooling plume with the same taps.
    // Limit changes at the edge so an isolated wisp can still dissipate.
    float ds = .5*dot(2.*gas.aaa-vec3(sx.a,sy.a,sz.a),weight);
    float cap = min(.025,.18*min(gas.a,1.-gas.a));
    gas.a += .32*clamp(ds,-cap,cap);
  }
  return gas;
}
vec4 evolve(float plane,int row,vec4 wind) {
  vec4 bounds = region[row];
  vec3 q = vec3(uv,(plane+.5)*dz);
  vec3 p = ray(vec2((uv.x-.5)*1.6,gasHeight(uv.y)),q.z-.5);
  vec4 g;
  vec3 velocity = velocityAt(p,wind,g);
  vec3 diversion = vec3(0.);
  float fuel = 0., mist = 0.;
  float solid = 0.;
  if (all(greaterThan(p.xy,bounds.xy)) && all(lessThan(p.xy,bounds.zw))) {
    // Near the back, much of the flame is screened by the pile.
    // Balance the three depths here so partially hidden tongues
    // can still light the brickwork. Each slice shares one weight.
    float mouth = smoothstep(.12,.38,p.z);
    float sheltered = 1. + .275*mouth;
    sheltered += .48*(1.-smoothstep(-.26,-.02,p.z))
      + .048*(1.-smoothstep(.03,.22,abs(p.z)));
    // Pull one four-bit index at a time, including the second word
    // when more than seven fragments reach the same depth.
    int tile = row*16 + int(2.8*p.x+2.) + 4*clamp(int(p.y*5.),0,3);
    int list = listAt[tile].x, tail = listAt[tile].y;
    while (list != 0) {
      int part = (list & 15)-1;
      list = (list >> 4) | ((tail & 15) << 24);
      tail >>= 4;
      int k = part*4;
      vec4 head = frames[k+3];
      int i = part%7;
      vec3 axis = frames[k].xyz;
      vec3 r = p - head.xyz;
      float invAxis2 = frames[k].w;
      float axial = dot(r,axis)*invAxis2;
      float u = sat(axial);
      vec3 radial = r - u*axis;
      float dist = length(radial) - head.w;
      if (dist > wakeReach) continue;
      vec3 normal;
      diversion += bendAround(velocity,axis,invAxis2,radial,dist,head.w,normal);
      // Reverse the slope and roll into the same section as the mesh.
      // A capsule keeps the wake smooth. Each cut clips the fuel.
      float span = frames[k+1].w;
      float cutPlane = (abs(axial-.5)-.5)*span;
      if (dist > .052+.19*head.w || cutPlane > .103) continue;
      vec2 yz = vec2(dot(radial,frames[k+1].xyz),dot(radial,frames[k+2].xyz));
      float invRadius = frames[k+2].w;
      float begin = part < 7 ? 0. : cuts[i];
      float end = part < 7 ? cuts[i] : 1.;
      // The saw faces are tilted in wood coordinates. Bound the
      // radial distance so the tilt stops growing outside the bark.
      float rho = length(yz);
      vec2 local = yz/max(.87*head.w,rho);
      vec4 saw = planes[i];
      float left = dot(local,saw.xy);
      float right = dot(local,saw.zw);
      float along = mix(begin,end,axial);
      if (cuts[i]<1.) {
        // As the core breaks, its two exposed faces tilt apart and
        // are slightly hollow. This mirrors the joint in solidVertex.
        float opening = smoothstep(.245,.57,source[i].z);
        float taper = .14*head.w/span*local.y*opening + .011*(1.-min(1.,rho*invRadius));
        if (part<7) right -= taper;
        else left += taper;
      }
      // Invert along = u + mix(left,right,u) before sampling the grain.
      float skew = 1.+right-left;
      float cut = max(begin*skew+left-along,along-end*skew-left);
      cutPlane = cut*span/(end-begin);
      u = clamp((along-left)/skew,begin,end);
      dist = rho - head.w;
      if (cutPlane > .052) continue;
      float theta = fract(atan(yz.x,-yz.y+.0001)*.15915494);
      float column = timberColumn(u,cuts[i],part>=7);
      vec4 outlet = textureLod(outlets,vec2((.5+column)/48.,(16.*float(i)+.5+15.*theta)/112.),0.);
      dist += head.w*(1.-1.25*outlet.g);
      dist = max(dist,cutPlane);
      if (dist > .052) continue;
      solid = max(solid,1. - smoothstep(-.042,-.004,dist));
      if (source[i].w <= .01) continue;
      float shape = 1.-smoothstep(.0,.041,abs(dist-.008));
      vec4 pores = noise4(vec2(u*.83+float(i)*.137+theta*.18,theta*.61+t*.17));
      float jet = smoothstep(.51,.8,.52*pores.x+.29*pores.z+.19*g.y);
      float hot = outlet.r;
      float side = smoothstep(-.45,.30,radial.y/max(.01,head.w));
      float outflow = source[i].w*hot*shape*(.62+.545*side)*sheltered;
      float streak = noise4(vec2(p.x*1.03+float(i)*.21,t*.15+p.z*.48)).x;
      // Even between bursts, a hot face keeps releasing volatiles.
      float seam = (.12+.88*smoothstep(.23,.675,streak)) * (.29+.76*jet);
      float facing = smoothstep(.21,.91,radial.z*invRadius);
      seam += .63 * facing * smoothstep(.36,.65,pores.y) * smoothstep(.28,.83,streak);
      // Pyrolysis gas vents through the same heated fissures as the
      // luminous bark. Let bursts vary without sliding the cracks.
      float pulse = smoothstep(.21,.69,.63*streak+.37*pores.y);
      // Uncharred wood can smoke on the cooler side of the
      // ignition front. Carry that trail separately from heat.
      float drying = (1.-outlet.a)*hot*(1.-hot)*shape;
      mist = max(mist,drying*min(1.,5.*source[i].w)*(1.48+2.14*pulse));
      float vent = outlet.b*pulse;
      // Sustain the sheet between pulses, then let the strongest
      // jets come from cracks as the surface carbonizes.
      float sheet = (.36+.22*facing)*(.58+.42*hot);
      sheet *= (1.-.51*smoothstep(.96,1.47,power))*(1.-.38*smoothstep(.38,1.22,seam));
      seam = mix(seam+sheet,.61*seam,outlet.a)+.89*vent*(.27+1.66*facing);
      diversion += normal*(.3*outflow*vent);
      fuel = max(fuel, outflow * seam);
    }
  }
  velocity += limitBend(diversion);
  vec3 back = grid(p - dt * velocity);
  float mixing;
  vec4 gas = sampleGas(back,mixing);
  // Empty air cannot react, glow or leave smoke on this step.
  if (fuel == 0. && all(equal(gas,vec4(0.)))) return vec4(0.);
  // R is hot gas concentration, G unburned vapour, B luminous soot and
  // A the dim smoke trail. Burning and dilution continue between logs.
  // Limit reaction in rich pockets until dilution brings in fresh air.
  // Integrate a first-order rate for any substep, including warm-up.
  float rich = smoothstep(.105,.42,gas.g);
  float rate = (8.4+3.3*air+2.2*g.y)*(1.-.61*rich);
  // Gas near the open face of the hearth mixes more quickly with
  // air than a pocket confined between logs near the back wall.
  rate *= 1. + 1.28*smoothstep(.53,.92,q.z) + .22*(1.-smoothstep(.18,.44,q.z));
  float capacity = rate*dt;
  float burn = gas.g*capacity/(1.+.5*capacity);
  float cooling = (.776 + .54 * g.x) / (.48 + .65*power);
  float heat = gas.r + burn * 1.03 - dt * (cooling + .51*(1.-smoothstep(.0,.2,gas.r)));
  // Broader cells flatten narrow fuel jets. Compensate at the outlet
  // before the gas mixes, keeping the same optical model at each size.
  float sampling = detail == 0 ? 1.08 : detail == 1 ? 1. : 0.95;
  fuel = min(1.12,sampling*fuel*(.57 + .56*power));
  // At the exposed face, mix part of the emitted vapour with
  // incoming air before it rises. Use the same heat yield as above.
  float early = .156*fuel*smoothstep(.676,.86,q.z);
  float seedGas = .42*fuel-early;
  float seedHeat = .71*fuel+1.03*early;
  float vapour = max(gas.g-burn,seedGas);
  heat = max(heat,seedHeat);

  // Soot builds slowly on the fuel side of the reaction zone. Stop
  // replenishing it in spent gas and let it oxidize in the rising flow.
  // Evaluate soot formation halfway through the reaction. The
  // freshly released gas sets a lower bound throughout the step.
  float midFuel = max(seedGas,gas.g-.5*burn);
  float midHeat = max(seedHeat,.5*(heat+gas.r));
  float activeGas = smoothstep(.002,.052,midFuel);
  float target = midHeat*(1.14-.88*smoothstep(.088,.38,midFuel));
  if (detail > 0) {
    // Shift soot production from a rich pocket toward its edges.
    // Once the fuel is gone, let the remaining soot fade normally.
    float richSide = smoothstep(.015,.11,midFuel);
    target *= 1.+(.62*mixing-.27)*richSide;
  }
  float grow = dt*21.*activeGas;
  float fade = dt*(1.4+air)*(1.-activeGas);
  float soot = max(0.,gas.b+(grow*(target-gas.b)-fade*(gas.b+.22))/(1.+.5*(grow+fade)));
  // Fine soot lingers and travels with the gas beyond the luminous
  // tip. The ray pass lets this smoke appear as the gas cools.
  // A smoky burn leaves a longer, denser trail beyond the hot tip.
  // Keep heat release and the incandescent soot independent of this control.
  float lingering = max(0.,smokeAmount-1.)*(35./65.);
  float smoke = max(mist,max(gas.a-dt*(.28-.132*lingering),soot*(.53+.42*g.z+.166*lingering)));
  float border = smoothstep(.0,.075,q.y)*smoothstep(.0,.07,min(q.z,1.-q.z));
  vec4 result = vec4(heat,vapour,soot,smoke) * (1.-solid) * border;
  // Round fractional changes across cells and steps. Otherwise a
  // trace of vapour can survive indefinitely in an 8-bit texture.
  float offset = fract(dot(gl_FragCoord.xy,vec2(.75487767,.5698403)) + plane*.37 + phase);
  return floor(result*255. + offset)/255.;
}
// Neighboring planes sample the same XY position in the wind atlas.
// Keep the fractional layer coordinate so edge slices interpolate
// between copies of the same clamped wind row.
vec4 windRow(vec2 xy,float row) {
  vec2 coord = vec2(xy.x,(xy.y+clamp(row,0.,cells.z-1.))/cells.z);
  return textureLod(flowField,coord,0.);
}
void main() {
  float slice = float(batch);
  vec2 edge = .5/cells.xy;
  vec2 xy = clamp(uv,edge,1.-edge);
  vec4 z = cells.z*(slice+vec4(.5,1.5,2.5,3.5))*dz-.5;
  float base = floor(z.x);
  z -= base;
  vec4 l = windRow(xy,base);
  vec4 m = windRow(xy,base+1.);
  vec4 n = windRow(xy,base+2.);
  vec4 o = windRow(xy,base+3.);
  // Wind / gas depth is 8/16, 12/24 or 20/32. The outer samples
  // always use the first and last pairs. Only the middle two vary.
  vec4 x = mix(l,m,z.x);
  vec4 y = mix(z.y<1. ? l : m,z.y<1. ? m : n,fract(z.y));
  vec4 u = mix(z.z<2. ? m : n,z.z<2. ? n : o,fract(z.z));
  vec4 v = mix(n,o,z.w-2.);
  // Share one copy of the transport shader across the four targets.
  mat4 winds = mat4(x,y,u,v);
  for (int lane=0;lane<lanes;lane++) {
    vec4 result = evolve(slice+float(lane),lane,2.*(winds[lane]-neutral));
    if (lane==0) a = result;
    else if (lane==1) b = result;
    else if (lane==2) c = result;
    else d = result;
  }
}`

// A quality switch changes the grid spacing, not the physical dimensions
// of the fire. Sample the old volume at the new cell centers in one sweep.
export const resample = `
in vec2 uv;
uniform highp sampler3D gases;
uniform vec4 centers;
layout(location=0) out vec4 a;
layout(location=1) out vec4 b;
layout(location=2) out vec4 c;
layout(location=3) out vec4 d;
void main() {
  a = textureLod(gases,vec3(uv,centers.x),0.);
  b = textureLod(gases,vec3(uv,centers.y),0.);
  c = textureLod(gases,vec3(uv,centers.z),0.);
  d = textureLod(gases,vec3(uv,centers.w),0.);
}`

export function gasVolume(gl,detail,clear = true) {
  const [width,height,depth] = [[96,64,16],[160,112,24],[208,144,32]][detail]
  const tex = gl.createTexture()
  gl.bindTexture(gl.TEXTURE_3D,tex)
  gl.texStorage3D(gl.TEXTURE_3D,1,gl.RGBA8,width,height,depth)
  gl.texParameteri(gl.TEXTURE_3D,gl.TEXTURE_MIN_FILTER,gl.LINEAR)
  gl.texParameteri(gl.TEXTURE_3D,gl.TEXTURE_MAG_FILTER,gl.LINEAR)
  for (const axis of [gl.TEXTURE_WRAP_S,gl.TEXTURE_WRAP_T,gl.TEXTURE_WRAP_R]) {
    gl.texParameteri(gl.TEXTURE_3D,axis,gl.CLAMP_TO_EDGE)
  }
  const attachments = [gl.COLOR_ATTACHMENT0,gl.COLOR_ATTACHMENT1,gl.COLOR_ATTACHMENT2,gl.COLOR_ATTACHMENT3]
  const targets = []
  for (let z=0; z<depth; z+=4) {
    const fb = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER,fb)
    for (let i=0;i<4;i++) gl.framebufferTextureLayer(gl.FRAMEBUFFER,attachments[i],tex,0,z+i)
    gl.drawBuffers(attachments)
    targets.push(fb)
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      for (const face of targets) gl.deleteFramebuffer(face)
      gl.deleteTexture(tex)
      throw Error('Unable to allocate the gas volume')
    }
    if (clear) gl.clear(gl.COLOR_BUFFER_BIT)
  }
  return {width,height,depth,tex,targets,release(){
    for (const fb of targets) gl.deleteFramebuffer(fb)
    gl.deleteTexture(tex)
  }}
}
