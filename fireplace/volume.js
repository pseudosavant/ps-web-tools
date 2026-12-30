import { windGrid } from './flow.js'

const wake = .116

// Test the wake of each section against the four slice centers. Pack
// the surviving section numbers + 1 into two words, seven per word.
// A zero nibble ends the list. Traverse backwards to preserve the
// original summation order. Leave a little margin for GLSL rounding.
export function sliceBatch(logs,first,depth,boxes,lists) {
  let left = 1, bottom = 1, right = -1, top = -1
  const low = (first+.5)/depth-.5, high = (first+3.5)/depth-.5
  let head = 0, tail = 0
  for (let k=logs.length-8; k>=0; k-=8) {
    const radius = logs[k+3]
    if (radius < Math.fround(.006)) continue
    const z0 = logs[k+2], z1 = logs[k+6]
    const reach = radius + wake + 1e-6
    if (Math.min(z0,z1)-reach > high || Math.max(z0,z1)+reach < low) continue
    tail = (tail << 4) | (head >>> 24)
    head = ((head & 0xffffff) << 4) | (k/8+1)
    left = Math.min(left,Math.min(logs[k],logs[k+4])-reach)
    right = Math.max(right,Math.max(logs[k],logs[k+4])+reach)
    bottom = Math.min(bottom,Math.min(logs[k+1],logs[k+5])-reach)
    top = Math.max(top,Math.max(logs[k+1],logs[k+5])+reach)
  }
  lists[first/2] = head
  lists[first/2+1] = tail
  boxes[first] = Math.max(-.69,left)
  boxes[first+1] = bottom
  boxes[first+2] = Math.min(.69,right)
  boxes[first+3] = Math.min(.81,top)
}

// Transport and the fine tracers share the same large eddies.
export const carrier = windGrid + `
const float wakeReach = ${wake};
uniform sampler2D vortices;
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
  return velocity;
}

vec3 bendAround(vec3 velocity,vec3 axis,float axis2,vec3 radial,float dist,float radius,out vec3 normal) {
  // Potential flow around the cross section. Split the updraft on
  // the underside and bring it back together in the wake. Keep the
  // component parallel to the grain, including on a sloping log.
  normal = radial / max(.0001,dist+radius);
  vec3 crossflow = velocity - axis * (dot(axis,velocity)/axis2);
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
uniform vec4 logs[28];
uniform vec4 planes[7];
uniform float cuts[7];
uniform vec4 source[7];
uniform float dt;
uniform bool blocks;
uniform ivec3 batch; // first slice and two packed lists of active sections
uniform float dz;
uniform float phase;
uniform vec4 bounds;

vec3 grid(vec3 p) {
  return vec3(toUV((p.xy-vec2(0.,.5))/(1.-p.z/3.1)+vec2(0.,.5)),p.z+.5);
}
vec4 sampleGas(vec3 back) {
  vec4 gas = textureLod(gases,back,0.);
  // Estimate the mixing introduced by linear interpolation. Limit the
  // curvature correction near steep fronts and the fuel bed.
  if (gas.r > .055 && detail > 0) {
    vec3 f = fract(back*vec3(textureSize(gases,0))-.5);
    vec3 weight = f*(1.-f);
    vec3 sx = textureLodOffset(gases,back,0.,ivec3(-1,0,0)).rgb +
              textureLodOffset(gases,back,0.,ivec3( 1,0,0)).rgb;
    vec3 sy = textureLodOffset(gases,back,0.,ivec3(0,-1,0)).rgb +
              textureLodOffset(gases,back,0.,ivec3(0, 1,0)).rgb;
    vec3 sz = textureLodOffset(gases,back,0.,ivec3(0,0,-1)).rgb +
              textureLodOffset(gases,back,0.,ivec3(0,0, 1)).rgb;
    vec3 correction = .5*(gas.rgb*(2.*dot(weight,vec3(1.)))-mat3(sx,sy,sz)*weight);
    vec3 limit = min(.21*gas.rgb,vec3(.038,.018,.035));
    // Short steps resample the volume more often per second.
    gas.rgb += clamp(correction,-limit,limit)*(.35+.14*sat(2.-120.*dt));
  }
  return gas;
}
vec4 evolve(float plane) {
  vec3 q = vec3(uv,(plane+.5)*dz);
  vec3 p = ray(vec2((uv.x-.5)*1.6,uv.y),q.z-.5);
  vec4 g;
  vec3 velocity = velocityAt(p,windAt(q),g);
  vec3 diversion = vec3(0.);
  float fuel = 0.;
  float solid = 0.;
  if (all(greaterThan(p.xy,bounds.xy)) && all(lessThan(p.xy,bounds.zw))) {
    int list = batch.y;
    for (int j=0;j<14;j++) {
      if (j == 7) list = batch.z;
      if (list == 0) break;
      int part = (list & 15)-1;
      list >>= 4;
      vec4 head = logs[part*2];
      int i = part%7;
      vec3 axis = logs[part*2+1].xyz - head.xyz;
      vec3 r = p - head.xyz;
      float axis2 = dot(axis,axis);
      float axial = dot(r,axis)/axis2;
      float u = sat(axial);
      vec3 radial = r - u*axis;
      float dist = length(radial) - head.w;
      if (dist > wakeReach) continue;
      vec3 normal;
      diversion += bendAround(velocity,axis,axis2,radial,dist,head.w,normal);
      // Reverse the slope and roll into the same section as the mesh.
      // A capsule keeps the wake smooth. Each cut clips the fuel.
      float span = sqrt(axis2);
      float cutPlane = (abs(axial-.5)-.5)*span;
      if (dist > .052+.19*head.w || cutPlane > .103) continue;
      vec3 toward = normalize(cross(axis,vec3(0.,1.,0.)));
      vec3 up = cross(toward,axis/span);
      vec2 yz = vec2(dot(radial,up),dot(radial,toward));
      float roll = logs[part*2+1].w;
      float theta = fract((atan(yz.x,-yz.y+.0001)-roll)*.15915494);
      float begin = part < 7 ? 0. : cuts[i];
      float end = part < 7 ? cuts[i] : 1.;
      u = mix(begin,end,u);
      if (!blocks) {
        // The saw faces are tilted in wood coordinates. Bound the
        // radial distance so the tilt stops growing outside the bark.
        float s = sin(roll), c = cos(roll);
        float rho = length(yz);
        vec2 local = mat2(c,-s,s,c)*yz/max(.87*head.w,rho);
        vec4 saw = planes[i];
        float left = dot(local,saw.xy);
        float right = dot(local,saw.zw);
        float along = mix(begin,end,axial);
        if (cuts[i]<1.) {
          // As the core breaks, its two exposed faces tilt apart and
          // are slightly hollow. This mirrors the joint in solidVertex.
          float opening = smoothstep(.245,.57,source[i].z);
          float taper = .14*head.w/span*local.y*opening + .011*(1.-min(1.,rho/head.w));
          if (part<7) right -= taper;
          else left += taper;
        }
        // Invert along = u + mix(left,right,u) before sampling the grain.
        float skew = 1.+right-left;
        float cut = max(begin*skew+left-along,along-end*skew-left);
        cutPlane = cut*span/(end-begin);
        u = clamp((along-left)/skew,begin,end);
        dist = rho - head.w;
      }
      if (cutPlane > .052) continue;
      vec4 outlet = textureLod(outlets,vec2((.5+47.*u)/48.,(16.*float(i)+.5+15.*theta)/112.),0.);
      if (!blocks) dist += head.w*(1.-1.25*outlet.g);
      dist = max(dist,cutPlane);
      if (dist > .052) continue;
      solid = max(solid,1. - smoothstep(-.042,-.004,dist));
      if (source[i].w <= .01) continue;
      float shape = 1.-smoothstep(.0,.041,abs(dist-.008));
      vec4 pores = noise4(vec2(u*.83+float(i)*.137+theta*.18,theta*.61+t*.17));
      float jet = smoothstep(.51,.8,.52*pores.x+.29*pores.z+.19*g.y);
      float hot = outlet.r;
      float side = smoothstep(-.45,.30,radial.y/max(.01,head.w));
      float sheltered = 1. + (blocks ? .37 : .42)*smoothstep(.12,.38,p.z);
      float outflow = source[i].w*hot*shape*(.62+.545*side)*sheltered;
      float streak = noise4(vec2(p.x*1.03+float(i)*.21,t*.15+p.z*.48)).x;
      // Even between bursts, a hot face keeps releasing volatiles.
      float seam = (.12+.88*smoothstep(.23,.675,streak)) * (.29+.76*jet);
      float facing = smoothstep(.21,.91,radial.z / head.w);
      seam += .63 * facing * smoothstep(.36,.65,pores.y) * smoothstep(.28,.83,streak);
      if (blocks) seam += .24 * (1.-smoothstep(-.19,.06,p.z));
      else {
        // Pyrolysis gas vents through the same heated fissures as the
        // luminous bark. Let bursts vary without sliding the cracks.
        float pulse = smoothstep(.21,.69,.63*streak+.37*pores.y);
        float vent = outlet.b*pulse;
        // Sustain the sheet between pulses, then let the strongest
        // jets come from cracks as the surface carbonizes.
        float sheet = (.36+.22*facing)*(.58+.42*hot);
        sheet *= (1.-.51*smoothstep(.96,1.47,power))*(1.-.38*smoothstep(.38,1.22,seam));
        seam = mix(seam+sheet,.61*seam,outlet.a)+.89*vent*(.27+1.66*facing);
        diversion += normal*(.3*outflow*vent);
      }
      fuel = max(fuel, outflow * seam);
    }
  }
  velocity += limitBend(diversion);
  vec3 back = grid(p - dt * velocity);
  vec4 gas = sampleGas(back);
  // R is hot gas concentration, G unburned vapour, B luminous soot and
  // A the dim smoke trail. Burning and dilution continue between logs.
  // Limit reaction in rich pockets until dilution brings in fresh air.
  // Integrate a first-order rate for any substep, including warm-up.
  float rich = smoothstep(.105,.42,gas.g);
  float rate = (8.4+3.3*air+2.2*g.y)*(1.-.61*rich);
  // Gas near the open face of the hearth mixes more quickly with
  // air than a pocket confined between logs near the back wall.
  rate *= 1. + 1.28*smoothstep(.53,.92,q.z);
  float capacity = rate*dt;
  float burn = gas.g*capacity/(1.+.5*capacity);
  float cooling = (.776 + .54 * g.x) / (.48 + .65*power);
  float heat = gas.r + burn * 1.03 - dt * (cooling + .51*(1.-smoothstep(.0,.2,gas.r)));
  // Broader cells flatten narrow fuel jets. Compensate at the outlet
  // before the gas mixes, keeping the same optical model at each size.
  float sampling = detail == 0 ? 1.08 : detail == 1 ? 1. : 0.95;
  fuel = min(1.12,sampling*fuel*(.57 + .56*power));
  float vapour = max(gas.g-burn,.42*fuel);
  heat = max(heat,.71*fuel);

  // Soot builds slowly on the fuel side of the reaction zone. Stop
  // replenishing it in spent gas and let it oxidize in the rising flow.
  // Evaluate soot formation halfway through the reaction. The
  // freshly released gas sets a lower bound throughout the step.
  float midFuel = max(.42*fuel,gas.g-.5*burn);
  float midHeat = max(.71*fuel,.5*(heat+gas.r));
  float activeGas = smoothstep(.002,.052,midFuel);
  float target = midHeat*(1.14-.88*smoothstep(.088,.38,midFuel));
  float grow = dt*21.*activeGas;
  float fade = dt*(1.4+air)*(1.-activeGas);
  float soot = max(0.,gas.b+(grow*(target-gas.b)-fade*(gas.b+.22))/(1.+.5*(grow+fade)));
  float smoke = max(gas.a-dt*.42,soot*(.39+.42*g.z));
  float border = smoothstep(.0,.075,q.y)*smoothstep(.0,.07,min(q.z,1.-q.z));
  vec4 result = vec4(heat,vapour,soot,smoke) * (1.-solid) * border;
  // Round fractional changes across cells and steps. Otherwise a
  // trace of vapour can survive indefinitely in an 8-bit texture.
  float offset = fract(dot(gl_FragCoord.xy,vec2(.75487767,.5698403)) + plane*.37 + phase);
  return floor(result*255. + offset)/255.;
}
void main() {
  float slice = float(batch.x);
  a = evolve(slice);
  b = evolve(slice+1.);
  c = evolve(slice+2.);
  d = evolve(slice+3.);
}`

export function gasVolume(gl,detail) {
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
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      throw Error('Unable to allocate the gas volume')
    }
    gl.clear(gl.COLOR_BUFFER_BIT)
    targets.push(fb)
  }
  return {width,height,depth,tex,targets,release(){
    for (const fb of targets) gl.deleteFramebuffer(fb)
    gl.deleteTexture(tex)
  }}
}
