import { ToyFlames } from './toy-flames.js'
import { clockHands } from './architecture.js'

// Dimensions are in studs. One full-height brick is three plates high.
// Each shape shares one mesh across the entire room, including the wood.
export function shape(round) {
  const vertices = [], indices = []
  function vertex(x,y,z,nx,ny,nz) {
    vertices.push(x,y,z,nx,ny,nz)
    return vertices.length / 6 - 1
  }
  if (round) {
    const sides = 20
    const center = vertex(0,1,0,0,1,0)
    for (let i = 0; i < sides; i++) {
      const angle = -2 * Math.PI * i / sides
      const x = Math.cos(angle), z = Math.sin(angle)
      const a = vertex(x,-1,z,x,0,z)
      vertex(x,1,z,x,0,z)
      vertex(x,1,z,0,1,0)
      const b = 1 + (i+1) % sides * 3
      indices.push(a,b,b+1, a,b+1,a+1, a+1,b+1,b+2, a+1,b+2,a+2, a+2,b+2,center)
    }
  } else {
    // Three vertices per corner give each flat face its own normal.
    // Interpolate across the twelve bevels and eight corner triangles.
    for (let i = 0; i < 8; i++) {
      const x = i & 1 ? 1 : -1, y = i & 2 ? 1 : -1, z = i & 4 ? 1 : -1
      const a = vertex(x,y,z,x,0,0)
      vertex(x,y,z,0,y,0)
      vertex(x,y,z,0,0,z)
      if (x*y*z > 0) indices.push(a,a+1,a+2)
      else indices.push(a,a+2,a+1)
    }
    for (let j = 0; j < 3; j++) {
      const u = (j+1)%3, v = (j+2)%3
      const d = 3 << j, e = 3 << u, f = 3 << v
      indices.push(j,j+f,j+e+f, j,j+e+f,j+e)
      const a = j+d
      indices.push(a,a+e,a+e+f, a,a+e+f,a+f)
      for (const i of [0,e,f,e+f]) {
        const b = i + (i === e || i === f ? v : u)
        const c = i + (i === e || i === f ? u : v)
        indices.push(b,c,c+d, b,c+d,b+d)
      }
    }
  }
  return {vertices,indices}
}

export function model() {
  const blocks = [], pins = []
  let seed = 61, log = 0
  const random = n => {
    seed = (Math.imul(seed,1664525) + 1013904223) >>> 0
    return Math.floor(n * seed / 4294967296)
  }
  const pick = colors => colors[random(colors.length)]
  const reds = [0xba3425,0xc83921,0xaa271e,0xa82521,0xbc3525,0xd4542d,0x95231f]
  const wall = [0x21505c,0x1e4855,0x234d5e,0x264b55]
  const firebox = [0x692c21,0x682b22,0x532923,0x3e2325,0x823527]
  const wood = [0x833a1e,0xa44c22,0x622b21,0x77301a,0x73351d]
  const iron = 0x222639, ink = 0x102f43, gold = 0xf3a028, cream = 0xffe1a8
  const mocha = 0x54231b, coal = 0x25161c, brick = 0x94211d
  function add(list,x,y,z,w,h,d,r,color,axis,heat,ao,turn) {
    list.push(x,y,z,log, w,h,d,r,
      (color >> 16)/255, (color >> 8 & 255)/255, (color & 255)/255, heat,
      axis,ao,turn,list === pins ? 1 : 0)
  }
  // Axes 1 and 2 point up and toward the camera. The two end faces use ±3.
  function pin(x,y,z,color,axis=2,r=.299,h=.192,heat=0,ao=1) {
    const a = h*.5-.012
    add(pins,x + (Math.abs(axis)===3 ? Math.sign(axis)*a : 0),
      y+(axis===1 ? a : 0),z+(axis===2 ? a : 0),r,h*.5,r,Math.min(.033,.28*h,.2*r),color,axis,heat,ao,0)
  }
  // Boxes use a centered X, bottom Y and front Z.
  function box(x,y,z,w,h,d,color,axis=0,heat=0,ao=1,turn=0) {
    const bevel = Math.min(.056,.18*h,.19*w,.17*d)
    add(blocks,x,y+h*.5,z-d*.5,w*.5-.009,h*.5-.009,d*.5-.009,bevel,color,axis,heat,ao,turn)
    if (!axis || axis >= 4) return
    const rows = axis === 1 ? Math.floor(d) : Math.floor(h)
    for (let j = 0; j < rows; j++) {
      for (let i = .5-w*.5; i < w*.5; i++) {
        if (axis === 1) pin(x+i,y+h,z-j-.5,color,axis,.299,.2,heat,ao)
        else pin(x+i,y+h*.5+j-(rows-1)*.5,z,color,axis,.299,.2,heat,ao)
      }
    }
  }
  function row(x,end,y,z,h,d,colors,axis=0,ao=1) {
    while (x < end) {
      const w = Math.min(end-x,pick([2,3,4,4,6]))
      box(x+w*.5,y,z,w,h,d,pick(colors),axis,0,ao)
      x += w
    }
  }

  // Clock, flowers and books on the shelf. Each detail is a separate
  // molded piece, down to the small hour markers around the dial.
  box(0,16.8,8,5,.4,3,mocha)
  box(0,17.2,7.9,4,.4,2.8,gold)
  box(0,17.6,7.8,3,.8,2.6,mocha)
  const cy = 18.95
  pin(0,cy,5.8,ink,2,1.82,2.2)
  pin(0,cy,7.99,gold,2,1.59,.17)
  pin(0,cy,8.14,cream,2,1.37,.12)
  for (let i = 0; i < 12; i++) {
    const a = i * Math.PI / 6
    pin(1.1*Math.cos(a),cy+1.1*Math.sin(a),8.24,ink,2,i%3 ? .063 : .11,.065)
  }
  box(0,cy-.062,8.33,1.03,.124,.109,ink,4)
  box(0,cy-.08,8.34,.73,.16,.109,ink,5)
  pin(0,cy,8.3,brick,2,.16,.16)
  const jade = 0x1b8765, lime = 0xa6be3c
  for (const sign of [-1,1]) {
    const x = -11 + sign
    box(x,18.8,7,1,1.2,1,jade)
    box(x+sign,19.2,7,1,.8,1,0x3d9b3f,1)
    box(x+sign*.5,20,7,1,.4,1,lime,1)
  }
  box(-11,16.8,7.5,3,.4,2,ink)
  box(-11,17.2,7.5,3,1.2,2,0x24b6bb,2)
  box(-11,18.4,8,4,.4,3,0x5dd6bb)
  box(-11,18.8,7.3,1,2,1,lime,1)
  pin(-11,20.35,7.3,0xffcc29,2,.62,.3)
  pin(-11,20.35,7.6,0xf76a29,2,.28,.21)
  for (let i = 0; i < 3; i++) {
    const y = 16.8+i*1.06, x = [11,10.8,11.25][i], w = 5.4-.47*i
    const cover = [0x147e79,0xf0a12a,0xb42c27][i]
    box(x,y,7.8,w,.235,3.1,cover)
    box(x,y+.235,7.7,w-.24,.59,2.88,cream)
    box(x,y+.825,7.8,w,.235,3.1,cover)
    box(x+(i===1?1:-1)*(w-.4)*.5,y+.235,7.79,.4,.59,3,cover)
  }

  // Stepped mantel and paired supports, with a shallow corbel arch.
  for (const side of [-1,1]) {
    const x = 13 * side
    box(x,0,8,7,.8,5,mocha)
    box(x,.8,7.8,6.4,.4,4,gold)
    for (let j = 1; j < 11; j++) {
      const y = j*1.2, width = j%2 ? 2 : 4
      box((10+.5*width)*side,y,7.5,width,1.2,3,pick(reds),j%4===2?2:0)
      box((13+.5*width)*side,y,7.5,6-width,1.2,3,pick(reds),j%4===2?2:0)
    }
    box(15.5*side,1.2,7.83,1,10.8,.33,brick)
    box(x,11.6,7.8,2,1.6,1,mocha,2)
    box(x,13.2,8.3,4,.8,2,mocha)
    box(x,14,8.8,5,.8,3,mocha)
    box(x,14.8,9,6,.4,3,gold)
    for (let j = 0; j < 3; j++) box((9.5-.5*j)*side,10.8+.4*j,7.5,1+j,.4,3,brick)
    for (let i = 0; i < 12; i++) {
      for (let j = 0; j < 3; j++) box(side*11,i*1.2,4.5-j*4.5,2,1.2,4.5,pick(firebox))
    }
  }
  row(-10,10,12,7.5,1.2,3,reds)
  row(-16,16,13.2,7.5,1.2,3,reds)
  row(-16,16,14.4,7.5,.8,3,reds)
  box(0,11.8,7.85,2,1.8,.65,0xe48532)
  pin(0,12.73,7.85,gold,2,.55,.2)
  box(0,15.2,8.35,34,.4,5,ink)
  box(0,15.6,9,36,.4,6,gold)
  row(-18,18,16,9,.8,6,[mocha,0x642c20])
  for (let i = -17.5; i <= 17.5; i++) {
    if (Math.abs(i)>14 || Math.abs(i)>2.5 && Math.abs(i)<8) pin(i,16.8,8.5,mocha,1)
  }

  // Hearth and floor. A continuous dark substrate closes all the seams.
  for (let i = 0; i < 2; i++) row(-17,17,-1.6+.8*i,10.5,.8,2,[ink,0x243f53])
  row(-17,17,0,10.5,.4,2,[0x3a5971,0x476880],1)
  box(0,-1.6,8.5,34,1.6,17.5,iron)
  for (let j = 0; j < 10; j++) row(-34,34,-2.4,20-j*3,.8,3,wood)
  for (let j = 0; j < 28; j++) {
    row(-36,36,j*1.2-1.6,-10,1.2,2,wall,0,.95)
    if (j < 14) row(-12,12,j*1.2,-9,1.2,1,firebox,0,.68)
  }
  box(0,-3,-12,78,38,1,0x10212a)
  box(0,-4,21,78,1.6,35,coal)

  // A grate of little black bars with brass button fasteners.
  box(0,2,5.5,15,.48,.55,iron)
  for (let i = -3; i <= 3; i++) {
    const x = i*2.18, outer = Math.abs(i) === 3
    box(x,1.85,5,.48,.55,9,iron)
    box(x,outer ? 0 : 2.46,5.57,.56,outer ? 4.6 : 1.54,.65,iron)
    pin(x,2.23,5.54,outer ? gold : 0x42455b,2,.201,.14)
    pin(x,outer ? 4.6 : 4,5.24,iron,1,.19,.11)
    if (outer) box(x,0,6,1.2,.4,2,iron)
  }
  for (let z = 6; z >= -4; z--) {
    for (let x = -8; x < 8; x++) {
      const r = (x+.5)**2/64 + (z-1)**2/36
      if (r > 1.05) continue
      const heat = (.6+random(8)/10)*(1.18-.54*r)
      const h = .4 * (1+random(2)+Math.round(2.6*(1-r)))
      const c = pick([0xfd6222,0xffa021,0xcf3318,coal,coal])
      box(x+.5,0,z+1,1,h,1,c,0,c===coal ? .04 : heat)
      pin(x+.5,h,z+.5,pick([0xff9221,0xf34510,coal]),1,.31,.23,heat*.7)
    }
  }

  // Billets are eight studs long in their local coordinates. The
  // vertex shader fits each to its current endpoints and burn radius.
  for (log = 1; log <= 7; log++) {
    box(4,-1.15,.65,8,.4,1.3,coal)
    box(4,.75,.64,8,.4,1.28,pick(wood),1)
    box(4,-.75,.5,8,1.5,1,pick(wood))
    for (const sign of [-1,1]) {
      let i = 0
      while (i < 8) {
        const w = Math.min(8-i,pick([1,2,2,3,4]))
        const x = i+w*.5, front = sign > 0
        box(x,-.27,front ? 1 : -.5,w,1,.5,pick(wood),front ? 2 : 0)
        box(x,-.75,front ? .94 : -.5,w,.48,.44,pick([coal,mocha,0x9a3316]),0,random(7)/10)
        i += w
      }
      pin(sign>0?8:0,0,0,0xbf6a32,3*sign,.74,.21)
      pin(sign>0?8.2:-.2,0,0,0xf6ac57,3*sign,.45,.11)
    }
  }
  return [blocks,pins]
}

// Bake visibility for the front and upper faces of the static model.
// Propagate shadows from neighboring cells, then check the stored depth
// when applying the shadow so it cannot leak through a projecting part.
const width = 384, height = 256
function contacts(model) {
  const map = new Uint8Array(width*height*4)
  const depth = new Float32Array(width*height)
  const occlusion = new Float32Array(depth.length), sweep = new Float32Array(depth.length)
  for (const floor of [false,true]) {
    depth.fill(-16)
    for (const list of model) {
      for (let i = 0; i < list.length; i+=16) {
        if (list[i+3]) continue
        const pin = list[i+15], rotate = pin && list[i+12] === 2
        const x = list[i], y = list[i+1], z = list[i+2]
        const rx = list[i+4], ry = list[i+(rotate ? 6 : 5)], rz = list[i+(rotate ? 5 : 6)]
        const u = 8*(x+24), v = 8*(floor ? z+12 : y+4)
        const w = rx*8, h = (floor ? rz : ry)*8
        const top = floor ? y+ry : z+rz
        for (let j=Math.max(0,Math.round(v-h)); j<Math.min(height,Math.round(v+h)); j++) {
          for (let k=Math.max(0,Math.round(u-w)); k<Math.min(width,Math.round(u+w)); k++) {
            if (pin && !!rotate !== floor && (k+.5-u)**2+(j+.5-v)**2>w*w) continue
            const a = j*width+k
            if (top>depth[a]) depth[a] = top
          }
        }
      }
    }
    occlusion.fill(0)
    const up = floor ? width : -width
    for (const j of [1,-1,up,-up,up+1,up-1]) {
      sweep.fill(0)
      const step = Math.sign(j), end = j > 0 ? depth.length : -1
      const fade = Math.abs(j) === 1 ? .81 : .83
      const weight = j === up ? .22 : .124
      for (let i=j>0 ? j : depth.length+j-1; i!==end; i+=step) {
        const shade = sweep[i-j]*fade + .83*(depth[i-j]-depth[i])
        sweep[i] = Math.max(0,Math.min(1,shade))
        occlusion[i] += weight*sweep[i]
      }
    }
    for (let i = 0; i < depth.length; i++) {
      const k = 4*i + (floor ? 2 : 0)
      map[k] = Math.round(255*(1-occlusion[i]))
      map[k+1] = Math.max(0,Math.min(255,Math.round(7*(depth[i]+12))))
    }
  }
  return map
}

const vertex = `
layout(location=0) in vec3 corner;
layout(location=1) in vec3 normal;
layout(location=2) in vec4 center;
layout(location=3) in vec4 size;
layout(location=4) in vec4 tint;
layout(location=5) in vec4 mount;
uniform vec4 logs[14];
uniform sampler2D thermal;
uniform vec2 hands;
out vec3 world;
out vec3 face;
out vec3 local;
flat out vec3 halfSize;
flat out vec4 dye;
flat out vec4 style;
flat out vec4 flame;

vec3 orient(vec3 p) {
  if (mount.w > .5) {
    if (mount.x == 2.) return vec3(p.x,-p.z,p.y);
    if (abs(mount.x) == 3.) return vec3(sign(mount.x)*vec2(p.y,-p.x),p.z);
  }
  float a = mount.x == 4. ? hands.x : mount.x == 5. ? hands.y : mount.z;
  return vec3(mat2(cos(a),sin(a),-sin(a),cos(a))*p.xy,p.z);
}

void main() {
  halfSize = size.xyz;
  local = corner * (size.xyz - size.w) + normal * size.w;
  if (mount.w > .5 && corner.y < 0.) local.y = -size.y;
  vec3 pivot = vec3(mount.x >= 4. ? size.x : 0.,0.,0.);
  vec3 p = center.xyz + orient(local+pivot);
  face = orient(normal);
  world = .074 * p;
  dye = tint;
  style = vec4(mount.x,mount.y,mount.w,center.w);
  float x = .074*center.x;
  if (center.w > .5) {
    int index = int(center.w)-1;
    vec4 head = logs[index*2];
    vec4 tail = logs[index*2+1];
    if (head.w < .0004) {
      gl_Position = vec4(3.,3.,3.,1.);
      return;
    }
    vec3 axis = tail.xyz - head.xyz;
    vec3 along = normalize(axis);
    vec3 z = normalize(cross(along,vec3(0.,1.,0.)));
    vec3 y = cross(z,along);
    float c = cos(tail.w), s = sin(tail.w);
    mat3 basis = mat3(along,c*y+s*z,c*z-s*y);
    vec3 scale = vec3(length(axis)*.125,head.w*.83,head.w*.88);
    world = head.xyz + basis * (p * scale);
    // Hide the incoming part behind the lintel until it drops into view.
    world.y = min(world.y,1.032);
    face = normalize(basis * (face/scale));
    float u = sat(center.x*.125);
    x = mix(head.x,tail.x,u);
    float angle = fract(atan(center.y,-center.z+.0001)*.15915494);
    vec4 skin = textureLod(thermal,vec2((.5+47.*u)/48.,(16.*float(index)+.5+15.*angle)/112.),0.);
    dye.rgb *= 1. - .56*skin.g;
    dye.a *= skin.r * skin.g * 1.42;
    style.y *= .94+.2*skin.r;
  } else {
    dye.a *= coals * (.94+.11*sin(3.7*t+4.2*center.x+9.4*center.z));
  }
  // One moving key light per piece. Pick it by the center of the part
  // to keep reflection direction continuous across adjacent triangles.
  flame = mix(firelight(1),firelight(x < 0. ? 0 : 2),sat(abs(x)*2.9));
  float w = 1. - world.z/3.1;
  vec2 projected = world.xy + vec2(0.,.5*(w-1.));
  gl_Position = vec4(2.*(projected-lens.zw*w)/lens.xy-w,-world.z*.36,w);
}`

const fragment = `
in vec3 world;
in vec3 face;
in vec3 local;
flat in vec3 halfSize;
flat in vec4 dye;
flat in vec4 style;
flat in vec4 flame;
uniform sampler2D irradianceMap;
uniform sampler2D toyContact;
out vec4 result;

float contact() {
  if (style.z > .5) return .67+.33*smoothstep(-halfSize.y,halfSize.y,local.y);
  vec3 d = halfSize - abs(local);
  float edge = max(min(d.x,d.y),min(d.z,max(d.x,d.y)));
  float ao = .64+.36*smoothstep(.0,.15,edge);
  // A short, dark shadow at the foot of each circular stud.
  if ((style.x == 1. && local.y > halfSize.y-.05) ||
      (style.x == 2. && local.z > halfSize.z-.05)) {
    vec2 coord = vec2(local.x+halfSize.x,style.x == 1. ? local.z+halfSize.z : local.y+.5);
    vec2 uv = fract(coord+.009)-.5;
    ao *= .47+.53*smoothstep(.26,.51,length(uv));
  }
  return ao;
}

void main() {
  vec3 n = normalize(face);
  vec3 eye = normalize(vec3(0.,.5,3.1) - world);
  vec3 mirror = reflect(-eye,n);
  vec3 toFire = flame.xyz - world;
  float distance2 = dot(toFire,toFire);
  vec3 incident = toFire * inversesqrt(max(distance2,.0001));
  float incidence = sat(dot(n,incident));
  float flux = flame.w / (.34+distance2);
  float x = abs(world.x);
  float y = world.y;
  float z = world.z;
  float opening = 1. - smoothstep(.67,.84,max(x,1.47*abs(y-.48)));
  float firebox = opening * (1. - smoothstep(.52,.61,z));
  float dark = .18+.62*smoothstep(-.62,.56,z)+.46*(1.-smoothstep(-.744,-.695,z));
  float ao = style.y*contact();
  if (style.w < .5) {
    vec3 stud = world/.074;
    vec2 uv = vec2((stud.x+24.)/48.,(stud.y+4.)/32.);
    vec2 front = textureLod(toyContact,uv,0.).rg;
    vec2 top = textureLod(toyContact,vec2(uv.x,(stud.z+12.)/32.),0.).ba;
    vec2 gap = abs(vec2(front.y,top.y)*(255./7.)-12.-stud.zy);
    vec2 fade = 1.-smoothstep(vec2(.12),vec2(.8),gap);
    ao *= 1. - dot(vec2(1.-front.x,1.-top.x)*fade,max(vec2(0.),n.zy)*.88);
  }
  // The surrounding masonry gets a softer wash from the opening.
  float bounce = .26*flux + .12*light.y;
  if (z < -.5 && firebox > 0.) {
    vec2 p = (world.xy-vec2(0.,.5))/(1.-z/3.1)+vec2(0.,.5);
    bounce += .68*textureLod(irradianceMap,vec2(.5625*p.x+.5,p.y),0.).r;
  }
  float fill = sat(dot(n,vec3(-.49,.72,.47)));
  float facing = sat(dot(n,eye));
  float ambient = dark*(.33+.52*fill+.11*facing);
  ambient *= 1. - .47*smoothstep(1.18,2.37,length(vec2(x,.69*(y-.65))));
  vec3 key = vec3(1.,.57,.25)*(bounce + (.13+.44*firebox)*flux*incidence);
  vec3 base = dye.rgb * (ambient * vec3(1.,1.02,1.18) + key);
  // Two softbox reflections define the gloss of the molded plastic.
  // Use the live flame field for highlights along the floor and edges.
  float rim = sq(1.-facing);
  float stripe = smoothstep(.65,.81,mirror.y)*(1.-smoothstep(.89,.99,mirror.y));
  float left = pow(sat(dot(mirror,normalize(vec3(-.67,.44,.71)))),34.);
  float panel = smoothstep(.14,.25,mirror.y-.14*mirror.x)
    * (1.-smoothstep(.25,.54,mirror.y-.14*mirror.x)) * (1.-smoothstep(-.32,.16,mirror.x));
  float spec = (.16*stripe+.39*left+.128*rim+.074*panel)*dark;
  vec3 shine = vec3(.89,.93,1.)*spec*min(1.,.38+1.5*ambient);
  shine += vec3(.49,.22,.061)*flux*pow(sat(dot(mirror,incident)),24.);
  if (mirror.z < -.13 && z > .01) {
    vec2 hit = world.xy - mirror.xy*z/mirror.z;
    if (abs(hit.x) < .82 && hit.y > 0. && hit.y < 1.) {
      float hot = dot(textureLod(field,toUV(hit),3.6).rgb,vec3(.67,.76,.83));
      shine += hot*vec3(.44,.189,.065)*(.58+rim);
    }
  }
  vec3 ember = vec3(1.,.15+.36*dye.g,.029)*dye.a*(.64+.48*incidence);
  vec3 color = (base+shine)*ao+ember;
  result = vec4(color,sat((z+.65)/1.4));
}`

function upload(gl,round,instances) {
  const {vertices,indices} = shape(round)
  const vao = gl.createVertexArray()
  const mesh = gl.createBuffer(), elements = gl.createBuffer(), data = gl.createBuffer()
  gl.bindVertexArray(vao)
  gl.bindBuffer(gl.ARRAY_BUFFER,mesh)
  gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(vertices),gl.STATIC_DRAW)
  for (let i = 0; i < 2; i++) {
    gl.enableVertexAttribArray(i)
    gl.vertexAttribPointer(i,3,gl.FLOAT,false,24,i*12)
  }
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER,elements)
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,new Uint16Array(indices),gl.STATIC_DRAW)
  gl.bindBuffer(gl.ARRAY_BUFFER,data)
  gl.bufferData(gl.ARRAY_BUFFER,new Float32Array(instances),gl.STATIC_DRAW)
  for (let i = 0; i < 4; i++) {
    gl.enableVertexAttribArray(i+2)
    gl.vertexAttribPointer(i+2,4,gl.FLOAT,false,64,i*16)
    gl.vertexAttribDivisor(i+2,1)
  }
  gl.bindVertexArray(null)
  return {vao,count:indices.length,instances:instances.length/16,release() {
    gl.deleteVertexArray(vao)
    for (const b of [mesh,elements,data]) gl.deleteBuffer(b)
  }}
}

export class ToyHearth {
  constructor(gl,program) {
    this.pass = program(gl,vertex,fragment)
    this.flames = new ToyFlames(gl,program)
    this.gl = gl
    const pieces = model()
    this.parts = pieces.map((list,i)=>upload(gl,i,list))
    this.contact = gl.createTexture()
    gl.activeTexture(gl.TEXTURE21)
    gl.bindTexture(gl.TEXTURE_2D,this.contact)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false)
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,width,height,0,gl.RGBA,gl.UNSIGNED_BYTE,contacts(pieces))
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true)
    gl.activeTexture(gl.TEXTURE0)
  }

  draw(renderer,look) {
    const {gl,pass} = this
    gl.clear(gl.DEPTH_BUFFER_BIT)
    gl.enable(gl.DEPTH_TEST)
    gl.enable(gl.CULL_FACE)
    renderer.use(pass)
    gl.uniform4fv(pass.logs,renderer.beams)
    const minute = Math.floor(Date.now()/60000)
    if (this.minute !== minute) {
      this.minute = minute
      gl.uniform2f(pass.hands,...clockHands(minute))
    }
    for (const part of this.parts) {
      gl.bindVertexArray(part.vao)
      gl.drawElementsInstanced(gl.TRIANGLES,part.count,gl.UNSIGNED_SHORT,0,part.instances)
    }
    this.flames.draw(renderer,look)
    gl.disable(gl.CULL_FACE)
    gl.disable(gl.DEPTH_TEST)
  }

  release() {
    this.flames.release(this.gl)
    for (const part of this.parts) part.release()
    this.gl.deleteTexture(this.contact)
    this.gl.deleteProgram(this.pass.handle)
  }
}
