import { fractureU, Supports } from './geometry.js'

const piecesPerLog = [5,5,6,6,6,6,6]
export const blockCuts = fractureU.map((u,i) => Math.round(u*piecesPerLog[i])/piecesPerLog[i])

// Dimension the assembly in stud pitches. One round brick is 1.2 studs tall.
const unit = .074
const radius = .99
const pitch = 3.72, grateTop = 2.04
export const blockPile = [
  [ .58,0,-2.78,6.58,0,-2.78],
  [-6.88,0,-4.27,-.88,0,-4.27],
  [-6.62,0,3.8,-1.62,0,-1.4],
  [1.60,1.59,-1.55,6.46,0,3.52],
  [-3.36,0,-1.03,3.33,1.33,1.26],
  [-5.1,0,-1.9,2.08,1.,-1.1],
  [-2.35,1.4,3.3,4.71,0,2.9]
].map(coords => [...coords,radius].map(x => x*unit))

function addSpareLogs(round,wood) {
  const angle = .73, c = Math.cos(angle), s = Math.sin(angle)
  for (const j of [-1,1,0]) {
    const x = -11.59 - j*radius*s
    const z = 10.62 + j*radius*c
    const y = .60 + radius + (j ? 0 : radius*Math.sqrt(3))
    for (let i=-1.5; i<=1.5; i++) {
      const q = i*1.2
      round(x+q*c,y,z+q*s,radius,1.185,wood,7,angle)
    }
  }
}

// A round tile has a flat end, so the space just beyond it cannot
// support another log. Search the disk at each station along the axis.
export class BlockSupports extends Supports {
  constructor() {
    super()
    this.base = grateTop*unit
    this.rigid = true
    this.cuts = blockCuts
  }

  profile(a,beneath,count) {
    const h = this.heights, floor = this.base + a[3]*.995
    const steps = h.length-1
    h.fill(floor)
    const ux = a[4]-a[0], uz = a[6]-a[2]
    const length = Math.hypot(ux,uz)
    const wx = -uz/length, wz = ux/length, ra = a[3]
    const limit = Math.min(.151,.48*length)
    if (ra < .0001) return limit
    for (let i=0; i<count; i++) {
      const b = beneath[i], rb = b[3]
      const dx = b[4]-b[0], dz = b[6]-b[2], dy = b[5]-b[1]
      const span = Math.hypot(dx,dz), vx = dx/span, vz = dz/span
      // Walk the first cylinder in horizontal slices. A lateral offset q
      // on a slice lands at v+c*q along the second cylinder and d+s*q
      // across it. Clip the contact to the flat ends of each piece.
      const c = wx*vx+wz*vz, s = wz*vx-wx*vz
      const fraction = -ra*s/(rb+ra*s*s)
      const x = a[0]-b[0], z = a[2]-b[2]
      let v = x*vx+z*vz, d = z*vx-x*vz
      const dv = (ux*vx+uz*vz)/steps, dd = (uz*vx-ux*vz)/steps
      const reach = rb+Math.abs(ra*s), edge = Math.abs(ra*c), rise = dy/span
      const load = Math.min(1,rb*36)
      for (let j=0; j<=steps; j++,v+=dv,d+=dd) {
        if (Math.abs(d)>=reach || v < -edge || v>span+edge) continue
        let q = Math.max(-ra,Math.min(ra,fraction*d))
        const u = v+c*q
        if (u<0) q = -v/c
        else if (u>span) q = (span-v)/c
        const lateral = d+s*q
        if (Math.abs(lateral)>=rb) continue
        const aa = ra*ra-q*q, bb = rb*rb-lateral*lateral
        if (aa<=0) continue
        const y = b[1]+rise*(v+q*c)+Math.sqrt(aa)+Math.sqrt(bb)
        const fade = Math.min(load,aa*1700,bb*1700)
        h[j] = Math.max(h[j],floor+(y-floor)*fade)
      }
    }
    return limit
  }
}

// Dimensions are in studs. One full-height brick is three plates high.
// Separate batches for boxes, cylinders, arch segments, balls and glass.
export function shape(kind) {
  const vertices = [], indices = []
  let cap = 0
  function vertex(x,y,z,nx,ny,nz) {
    vertices.push(x,y,z,nx,ny,nz)
    return vertices.length / 6 - 1
  }
  if (kind === 2) {
    // Tessellate across the width so the lower lip can follow an ellipse.
    const box = shape(0)
    const point = i => box.vertices.slice(6*i,6*i+6)
    for (let i=0; i<box.indices.length; i+=3) {
      const tri = box.indices.slice(i,i+3).map(point)
      if (tri[0][0] === tri[1][0] && tri[1][0] === tri[2][0]) {
        indices.push(...tri.map(v=>vertex(...v)))
        continue
      }
      while (tri[0][0] === tri[1][0] || tri[0][0] === tri[2][0]) tri.push(tri.shift())
      const [a,b,c] = tri
      let l = vertex(...a), r = l
      for (let j=1; j<=18; j++) {
        const sample = v => vertex(...v.map((x,k)=>a[k]+(x-a[k])*j/18))
        const u = sample(b), v = sample(c)
        indices.push(l,u,v)
        if (l !== r) indices.push(l,v,r)
        l = u
        r = v
      }
    }
  } else if (kind === 3) {
    const sides = 24
    for (let j=0; j<=16; j++) {
      const y = -Math.cos(j*Math.PI/16), r = Math.sin(j*Math.PI/16)
      for (let i=0; i<sides; i++) {
        const a = -2*Math.PI*i/sides
        const x = r*Math.cos(a), z = r*Math.sin(a)
        const u = vertex(x,y,z,x,y,z), v = j*sides+(i+1)%sides
        if (j) indices.push(u-sides,v-sides,v, u-sides,v,u)
      }
    }
  } else if (kind) {
    const sides = kind === 4 ? 24 : 44
    const lower = [], upper = []
    const top = vertex(0,1,0,0,1,0), bottom = vertex(0,-1,0,0,-1,0)
    for (let i=0; i<sides; i++) {
      const angle = -2 * Math.PI * i / sides
      const x = Math.cos(angle), z = Math.sin(angle)
      const a = vertex(x,-1,z,0,-1,0)
      vertex(x,-1,z,x,0,z)
      vertex(x,1,z,x,0,z)
      vertex(x,1,z,0,1,0)
      const b = 2 + (i+1) % sides * 4
      if (kind === 4) {
        lower.push(b,a,bottom)
        upper.push(a+3,b+3,top)
      } else indices.push(b,a,bottom,a+3,b+3,top)
      // The clear studs are upright and stay close to the center.
      // This rear arc faces away from both the eye and its mirror.
      if (kind === 4 && Math.sin(angle-Math.PI/sides) < -.5) continue
      for (let j=0;j<3;j++) indices.push(a+j,b+j,b+j+1, a+j,b+j+1,a+j+1)
    }
    // A draw range can omit the hidden cap of every clear stud.
    indices.unshift(...lower)
    indices.push(...upper)
    cap = lower.length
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
  return {vertices,indices,cap}
}

export function model() {
  const pieces = [[],[],[],[],[]]
  let seed = 61, log = 0
  const random = n => {
    seed = (Math.imul(seed,1664525) + 1013904223) >>> 0
    return Math.floor(n * seed / 4294967296)
  }
  const pick = colors => colors[random(colors.length)]
  const red = 0xcb090a, wine = 0x88120d, ochre = 0xff5908, clay = 0xc53e10
  const reds = [red,red,wine,ochre,clay,0xb4140c]
  const firebox = [0x511c10,0x3f1510,0x381711,0x531d17]
  const iron = 0x141114, mocha = 0x5b1c0b, wood = 0x862e0e
  function add(kind,x,y,z,w,h,d,r,color,axis,heat,turn=0) {
    // The mirror only sees points below y = .30 - .8*z/3.1.
    // Use the lowest and farthest extents and always keep moving logs.
    const low = y - (axis === 3 || axis === 7 ? w : h)
    const far = z - d - (turn ? h : 0)
    const mirror = log || (axis !== 6 && y >= 0 && unit*(low+.8*far/3.1) <= .301)
    pieces[kind].push(x,y,z,log, w,h,d,r,
      (color >> 16)/255, (color >> 8 & 255)/255, (color & 255)/255, heat,
      axis,mirror ? 1 : 0,turn,kind)
  }
  // Boxes use a centered X, bottom Y and front Z. Axis 1 has top studs.
  function box(x,y,z,w,h,d,color,axis=0,kind=0) {
    const bevel = Math.min(.048,.18*h,.19*w,.17*d)
    add(kind,x,y+h*.5,z-d*.5,w*.5-.01,h*.5-.01,d*.5-.01,bevel,color,axis,0)
    if (axis !== 1) return
    for (let j=.5; j<d; j++) {
      for (let i=.5-w*.5; i<w*.5; i++) pin(x+i,y+h,z-j,color)
    }
  }
  // Axes 1 and 3 point up and along X. Axis 7 has printed end caps.
  function round(x,y,z,r,h,color,axis=1,turn=0,heat=0) {
    const bevel = Math.min(.055,.24*h,.13*r)
    add(heat ? 4 : 1,x,y,z,r,h*.5,r,bevel,color,axis,heat,turn)
  }
  function pin(x,y,z,color,heat=0) {
    round(x,y+.09,z,.30,.2,color,1,0,heat)
  }
  function row(x,end,y,z,h,d,colors) {
    while (x < end) {
      const w = Math.min(end-x,pick([2,3,4,4,6]))
      box(x+w*.5,y,z,w,h,d,pick(colors))
      x += w
    }
  }

  // Flat tiles surround the opening. Leave studs on the ends of the
  // shelf and on the two smaller plates for the accessories.
  for (const side of [-1,1]) {
    const x = 12.5*side
    for (let j=0; j<11; j++) {
      const width = [6,4,6,2,4,6,3,6,5,3,4][j]
      const shift = side > 0 ? 3 : 0
      box((9+.5*width)*side,j*1.2,7.5,width,1.2,3,reds[(j+shift)%6])
      if (width < 6) box((12+.5*width)*side,j*1.2,7.5,6-width,1.2,3,pick(reds))
      for (let k=0; k<3; k++) box(10*side,j*1.2,4.5-k*4,2,1.2,4,pick(firebox))
    }
    // Curved underside, with a narrow return along the inside of each pier.
    for (const [start,end,color] of [[0,3,wine],[3,6,clay],[6,9,ochre]]) {
      box((start+end)*.5*side,9.6,7.5,end-start,3.6,3,color,0,2)
    }
    box(x,11.6,7.95,2.1,2.8,.45,mocha)
    box(x,12.1,8.44,2.1,1.7,.5,mocha)
    box(x,13.8,8.82,2.6,.4,1.32,mocha)
    box(x,14.2,8.52,3.2,.6,1.02,0x431408)
    box(x,14.8,8.82,4.4,.4,1.32,mocha)
    const depth = side < 0 ? 6 : 4
    box(11.8*side,0,7.5+depth,6,.6,depth,mocha)
    for (let i=-2.5; i<=2.5; i++) {
      // Smooth tiles under the front end of the wood stack.
      if (side < 0 && (i === .5 || i === 1.5)) continue
      pin(11.8*side+i,.6,7+depth,mocha)
    }
    for (let i=0; i<5; i++) pin(side*(10.5+i),16.36,8.85,mocha)
  }
  row(-15,15,13.2,7.5,1.2,3,reds)
  row(-15,15,14.4,7.5,.8,3,[red,wine])
  box(0,12.94,7.93,4.98,2.26,.45,red)
  box(0,15.2,8.55,30.4,.4,4,0x461808)
  box(0,15.6,9.35,31,.76,5,mocha)

  // Black fire irons, one shaft with two clips, a scoop and a brush.
  const tx = 12.42, tz = 9.25, gap = .85
  round(tx,.88,tz,1.38,.56,iron)
  round(tx,1.43,tz,.225,.64,iron)
  round(tx,4.22,tz,.19,5.45,iron)
  round(tx,6.65,tz,.24,2.2,iron,3)
  for (const side of [-1,1]) {
    const x = tx+gap*side
    round(x,5.8,tz+.29,.15,4.56,iron)
    round(x,6.65,tz+.23,.34,.23,iron,3)
    round(x,3.73,tz+.29,.29,.38,iron)
    add(3,x,8.08,tz+.29,.43,.43,.43,0,iron,1,0)
  }
  const shovel = tx-gap
  box(shovel,1.73,tz+.33,1.21,1.84,.27,iron)
  box(shovel,1.73,tz+.93,1.21,.16,.62,iron)
  for (const side of [-1,1]) box(shovel+.53*side,1.86,tz+.79,.15,1.59,.5,iron)
  box(tx+gap,3.04,tz+.66,1.24,.49,.74,iron)
  for (let i=-4; i<=4; i++) round(tx+gap+i*.123,2.33,tz+.42,.057,1.51,iron)
  // Three spare logs built from short round bricks.
  addSpareLogs(round,wood)

  // Firebox, tiled floor and the unbroken backing seen in narrow seams.
  for (let j=0; j<16; j++) {
    row(-11,11,j*1.2,-7.5,1.2,1,firebox)
    row(-27,27,j*1.2,-8.5,1.2,1,[mocha,0x712511,0x843016])
  }
  box(0,-3,-9.5,96,42,1,0x180905)
  for (let j=0; j<10; j++) {
    for (let i=-6; i<=6; i++) box(i*4,-.8,21-j*3,4,.8,3,mocha,6)
  }
  box(0,-2,21,55,1.2,31,0x170905,6)
  round(0,1.45,7.67,.4,15,iron,3)
  for (let i=-2; i<=2; i++) {
    const x = i*pitch
    box(x,grateTop-.4,7.5,.52,.4,13,iron)
    box(x,0,8.3,1.18,.47,1.18,iron)
    box(x,.47,8.3,1.18,1.74,1.18,iron)
    pin(x,2.21,7.71,iron)
  }

  // The crosspieces support the round bricks between the rails.
  // Match the 2.04 stud grate plane used when settling broken logs.
  for (const z of [-4.27,-2.78,0,1.84,3.48]) {
    for (let i=-2; i<2; i++) {
      if (z > 1 && (i === -1 || i === 0)) continue
      box((i+.5)*pitch,grateTop-.25,z+.2,pitch-.48,.25,.40,iron)
    }
  }

  // The last batch is translucent, ordered from the back of the bed.
  function coal(x,z,h,heat) {
    const color = pick([0xff3601,0xff8b02,0xff0600,0xd80200])
    if (h>.4) round(x,(h-.4)*.5,z,.47,h-.41,0xda2901,1,0,heat*.64)
    round(x,h-.2,z,.487,.399,color,1,0,heat)
    pin(x,h,z,color,heat)
  }
  for (let z=-4; z<=8; z++) {
    if (z === 5 || z === 6) {
      // Taller stacks between the rails, clear of the front logs.
      for (const side of [-1,1]) {
        for (let i=0; i<6; i++) {
          const x = side*(.82+pitch*Math.floor(i/3)+1.04*(i%3))
          const h = .4*((z === 5 ? 5 : 3)+random(2)-(i>3 ? 1 : 0))
          coal(x,z,h,(.68+random(8)/17)*1.18)
        }
      }
      continue
    }
    for (let x=-7.5; x<8; x++) {
      const r = x*x/68 + (z-1)**2/45
      const gap = Math.abs(x - pitch*Math.round(x/pitch))
      if (z >= 7 ? Math.abs(x)>6.5 || gap<1.1 : r>1.03 || (r>.66 && random(4)===0)) continue
      const heat = (.6+random(8)/17)*(z >= 7 ? 1.33 : 1.07-.31*r)
      // Keep even the stud caps below the iron.
      const stack = z >= 7 ? 1 : Math.max(1,Math.round(4.04-3.13*r+random(3)*.20))
      coal(x,z,.4*Math.min(gap < .55 ? 3 : 4,stack),heat)
    }
  }

  // Place the fracture at a joint between two equal round bricks.
  for (log=1; log<=blockPile.length; log++) {
    const count = piecesPerLog[log-1], step = 8/count
    for (let i=0; i<count; i++) round((i+.5)*step,0,0,1,step-.015,wood,7)
  }
  return pieces
}

// Bake visibility for the front and upper faces of the static model.
// Propagate shadows from neighboring cells, then check the stored depth
// when applying the shadow so it cannot leak through a projecting part.
const width = 384, height = 256
function contacts(model) {
  const map = new Uint8Array(width*height*4)
  const depth = new Float32Array(width*height)
  const occlusion = new Float32Array(depth.length), sweep = new Float32Array(depth.length)
  // The irons and spare wood sit several studs in front of the brick.
  // Project them from the upper left softbox. Widen and soften the
  // shadow with distance instead of baking their bounds into the wall.
  const softShadow = new Float32Array(depth.length)
  function project(x,y,z,rx,ry) {
    const gap = z-7.49
    const u = 8*(x+24+.31*gap), v = 8*(y+4-.46*gap)
    const blur = .13+.24*gap
    const strength = .56*Math.min(1,Math.min(rx,ry)/blur)
    const w = (rx+blur)*8, h = (ry+blur)*8
    for (let j=Math.max(0,Math.floor(v-h));j<Math.min(height,v+h);j++) {
      for (let k=Math.max(0,Math.floor(u-w));k<Math.min(width,u+w);k++) {
        const dx = Math.abs(k+.5-u)/8 - rx, dy = Math.abs(j+.5-v)/8 - ry
        const a = Math.max(0,Math.min(1,.5-.5*Math.max(dx,dy)/blur))
        const index = j*width+k
        softShadow[index] = Math.max(softShadow[index],strength*a*a*(3-2*a))
      }
    }
  }
  for (const floor of [false,true]) {
    depth.fill(-16)
    for (const list of model) {
      for (let i = 0; i < list.length; i+=16) {
        if (list[i+3]) continue
        if (list[i+15] === 2) continue
        const pin = list[i+15], horizontal = list[i+12] === 3 || list[i+12] === 7
        const x = list[i], y = list[i+1], z = list[i+2]
        const rx = list[i+(horizontal ? 5 : 4)], ry = list[i+(horizontal ? 4 : 5)], rz = list[i+6]
        if (!floor && z > 7.5 && y < 9 && Math.abs(x) > 8.8) {
          project(x,y,z,rx,ry)
          continue
        }
        const u = 8*(x+24), v = 8*(floor ? z+12 : y+4)
        const w = rx*8, h = (floor ? rz : ry)*8
        const top = floor ? y+ry : z+rz
        for (let j=Math.max(0,Math.round(v-h)); j<Math.min(height,Math.round(v+h)); j++) {
          for (let k=Math.max(0,Math.round(u-w)); k<Math.min(width,Math.round(u+w)); k++) {
            if (pin && !horizontal && floor && (k+.5-u)**2+(j+.5-v)**2>w*w) continue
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
      const shadow = !floor && Math.abs(depth[i]-7.49)<.02 ? softShadow[i] : 0
      map[k] = Math.round(255*(1-occlusion[i])*(1-shadow))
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
uniform vec4 logs[28];
uniform float cuts[7];
uniform bool reflected;
uniform sampler2D thermal;
uniform sampler2D emberBed;
out vec3 world;
out vec3 face;
out vec3 local;
out vec3 halfSize;
out vec4 dye;
out vec4 partStyle;
out vec4 flame;
out float shelter;
// Shade each curved piece by the solid angle of neighboring logs.
float shadow(vec3 p,vec3 n,int index) {
  float shade = 0.;
  for (int i=0; i<14; i++) {
    vec4 a = logs[2*i];
    if (a.w<.001 || i%7==index) continue;
    vec3 r = a.xyz - p;
    vec3 b = logs[2*i+1].xyz - a.xyz;
    vec3 d = r + b*sat(-dot(r,b)/dot(b,b));
    float inv = inversesqrt(.0001+dot(d,d));
    float near = sat(1.19*a.w*inv);
    shade += near*near*(.21 + .91*sat(dot(n,d)*inv));
  }
  return 1./(1.+1.05*shade);
}

vec3 orient(vec3 p) {
  if (mount.x == 3. || mount.x == 7.) p.xy = vec2(p.y,-p.x);
  float c = cos(mount.z), s = sin(mount.z);
  p.xz = mat2(c,s,-s,c)*p.xz;
  return p;
}

void main() {
  if (reflected && mount.y < .5) {
    gl_Position = vec4(3.,3.,3.,1.);
    return;
  }
  shelter = 1.;
  halfSize = size.xyz;
  local = corner * (size.xyz - size.w) + normal * size.w;
  vec3 p = center.xyz + orient(local);
  face = orient(normal);
  if (mount.w == 2.) {
    float part = sqrt(max(.0001,1.-sq(p.x/9.01)));
    p.y += 3.12*part*(.5-.5*corner.y);
    face.x += face.y * (3.12*p.x/(9.01*9.01*part));
  }
  world = .074 * p;
  dye = tint;
  partStyle = vec4(mount.x,1.,mount.w,center.w);
  float x = .074*center.x;
  if (center.w > .5) {
    int index = int(center.w)-1;
    float u = center.x*.125;
    float cut = cuts[index];
    bool second = u > cut;
    int part = index+(second ? 7 : 0);
    vec4 head = logs[part*2];
    vec4 tail = logs[part*2+1];
    if (head.w < .0004) {
      gl_Position = vec4(3.,3.,3.,1.);
      return;
    }
    vec3 axis = tail.xyz - head.xyz;
    vec3 along = normalize(axis);
    vec3 z = normalize(cross(along,vec3(0.,1.,0.)));
    vec3 y = cross(z,along);
    mat3 basis = mat3(along,y,z);
    float span = second ? 1.-cut : cut;
    vec3 scale = vec3(length(axis)*.125/span,head.w,head.w);
    if (second) p.x -= 8.*cut;
    world = head.xyz + basis * (p * scale);
    world.y = min(world.y,1.032);
    face = normalize(basis * (face/scale));
    if (detail > 0) shelter = shadow(world,face,index);
    x = mix(head.x,tail.x,(u-(second ? cut : 0.))/span);
    vec4 skin = textureLod(thermal,vec2((.5+47.*u)/48.,(16.*float(index)+8.)/112.),0.);
    dye.rgb *= 1. - .21*skin.g;
    partStyle.y *= .91+.15*skin.r;
  } else if (mount.w == 4.) {
    if (center.z < 6.5) {
      // Less light reaches the bases of the stacked clear plates.
      dye.a *= .32 + .68*smoothstep(.58,2.45,p.y);
    }
    vec2 bed = vec2(x/1.29+.5,.55-.019*center.z);
    vec4 ember = textureLod(emberBed,bed,0.);
    dye.a *= coals * (.2+.62*ember.r+.99*smoothstep(.087,.55,ember.a));
  }
  // One moving key light per piece.
  flame = mix(firelight(1),firelight(x < 0. ? 0 : 2),sat(abs(x)*2.9));
  float w = 1. - world.z/3.1;
  if (reflected) {
    // Mirror the scene across the tiled floor. Only the thin strip
    // below the fireplace can contribute to its reflection.
    vec2 q = vec2(world.x,-world.y+.5*(w-1.));
    gl_Position = vec4(q.x/1.552,(q.y+.10*w)*5.,-world.z*.29,w);
    return;
  }
  vec2 projected = world.xy + vec2(0.,.5*(w-1.));
  gl_Position = vec4(2.*(projected-lens.zw*w)/lens.xy-w,-world.z*.29,w);
}`

const fragment = `
in vec3 world;
in vec3 face;
in vec3 local;
in vec3 halfSize;
in vec4 dye;
in vec4 partStyle;
vec4 style;
in vec4 flame;
in float shelter;
uniform sampler2D irradianceMap;
uniform sampler2D toyContact;
uniform sampler2D floorMirror;
uniform bool reflected;
out vec4 result;

float contact() {
  if (style.z == 1. && style.x == 7.) {
    float seam = halfSize.y-abs(local.y);
    return .58+.42*smoothstep(.0,.12,seam+max(.0,halfSize.x-length(local.xz)));
  }
  if (style.z > .5) return .71+.29*smoothstep(-halfSize.y,halfSize.y,local.y);
  vec3 d = halfSize - abs(local);
  float edge = max(min(d.x,d.y),min(d.z,max(d.x,d.y)));
  float ao = .64+.36*smoothstep(.0,.15,edge);
  // A short, dark shadow at the foot of each circular stud.
  if (style.x == 1. && local.y > halfSize.y-.05) {
    vec2 coord = local.xz+halfSize.xz;
    vec2 uv = fract(coord+.009)-.5;
    ao *= .47+.53*smoothstep(.26,.51,length(uv));
  }
  return ao;
}

void main() {
  // The material is constant across a piece. Round the IDs after
  // interpolation to keep exact comparisons without flat varyings.
  style = vec4(floor(partStyle.x+.5),partStyle.y,floor(partStyle.zw+.5));
  vec3 n = normalize(face);
  vec3 eye = normalize(vec3(0.,reflected ? -.5 : .5,3.1) - world);
  vec3 mirror = reflect(-eye,n);
  vec3 toFire = flame.xyz - world;
  float distance2 = dot(toFire,toFire);
  vec3 incident = toFire * inversesqrt(max(distance2,.0001));
  float incidence = sat(dot(n,incident));
  float flux = flame.w / (.34+distance2);
  // Filter the thin studio reflection and printed rings at pixel scale.
  float bandWidth = max(.035,.62*fwidth(mirror.y));
  float radial = length(local.xz)/halfSize.x;
  float footprint = 27.2*fwidth(radial);
  float x = abs(world.x);
  float y = world.y;
  float z = world.z;
  float opening = 1. - smoothstep(.67,.84,max(x,1.47*abs(y-.48)));
  float firebox = opening * (1. - smoothstep(.52,.61,z));
  float dark = .093+.91*smoothstep(-.62,.56,z);
  // The surrounding masonry gets a softer wash from the opening.
  float bounce = .079*flux + .012*power + .006*coals;
  if (z < -.5 && firebox > 0.) {
    vec2 p = (world.xy-vec2(0.,.5))/(1.-z/3.1)+vec2(0.,.5);
    bounce += .35*textureLod(irradianceMap,vec2(.5625*p.x+.5,p.y),0.).r;
  }
  float fill = sat(dot(n,vec3(-.49,.72,.47)));
  float facing = sat(dot(n,eye));
  float ambient = dark*(.179+.554*fill+.22*facing);
  ambient *= 1. - .47*smoothstep(1.18,2.37,length(vec2(x,.69*(y-.65))));
  vec3 key = vec3(1.,.57,.25)*(bounce + (.13+.44*firebox)*flux*incidence);
  vec3 albedo = dye.rgb;
  if (style.x == 7.) {
    // Concentric growth rings printed on the smooth round end tiles.
    float cap = smoothstep(halfSize.y-.045,halfSize.y-.008,abs(local.y));
    float soft = max(.32,.57*footprint);
    float rings = smoothstep(-.1-soft,-.1+soft,-cos(27.2*radial));
    rings = mix(rings,.54,smoothstep(2.4,5.7,footprint));
    vec3 printColor = mix(vec3(.44,.208,.062),vec3(.94,.653,.308),rings);
    albedo = mix(albedo,printColor,cap*(1.-smoothstep(.83,.86,radial)));
    ambient += .08 + .465*cap;
    albedo *= mix(vec3(.72,.64,.56),vec3(1.,1.,1.),cap);
  }
  vec3 base = albedo * (ambient * vec3(1.,1.02,1.09) + key);
  // Two softbox reflections define the gloss of the molded plastic.
  // Use the live flame field for highlights along the floor and edges.
  float rim = sq(1.-facing);
  float stripe = smoothstep(.65,.81,mirror.y)*(1.-smoothstep(.89,.99,mirror.y));
  float left = pow(sat(dot(mirror,normalize(vec3(-.67,.44,.71)))),34.);
  float panel = smoothstep(.14,.25,mirror.y-.14*mirror.x)
    * (1.-smoothstep(.25,.54,mirror.y-.14*mirror.x)) * (1.-smoothstep(-.32,.16,mirror.x));
  float strip = smoothstep(.355-bandWidth,.355+bandWidth,mirror.y)
    - smoothstep(.4725-bandWidth,.4725+bandWidth,mirror.y);
  float spec = (.09*stripe+.35*left+.105*rim+.069*panel+1.04*strip)*dark;
  if (style.x == 7.) spec *= .29+.71*smoothstep(-.9,.1,mirror.z);
  vec3 shine = vec3(1.,.90,.86)*spec*min(1.,.43+1.5*ambient);
  shine += vec3(.18,.058,.009)*flux*pow(sat(dot(mirror,incident)),24.);
  if (mirror.z < -.13 && z > .01) {
    vec2 hit = world.xy - mirror.xy*z/mirror.z;
    if (abs(hit.x) < .82 && hit.y > 0. && hit.y < 1.) {
      float hot = dot(textureLod(field,toUV(hit),3.6).rgb,vec3(.67,.76,.83));
      shine += hot*vec3(.44,.189,.065)*(.58+rim);
    }
  }
  if (style.z == 4.) {
    // The thick lip catches more of the light inside a clear round plate.
    float height = local.y/halfSize.y;
    float r = radial;
    float band = smoothstep(.54,.92,abs(height));
    float lensing = .36 + .45*band + .51*rim + .16*smoothstep(.66,.97,r);
    // A longer path through tinted plastic turns the rim a deeper red.
    float depth = 1.-facing;
    vec3 lit = vec3(1.67,.039+1.19*dye.g,.002);
    lit *= vec3(1.-.31*depth,1.-.78*depth,1.);
    vec3 color = base*.38 + shine*1.48 + lit*dye.a*lensing;
    color += vec3(1.,.38,.018)*dye.a*pow(sat(dot(n,normalize(vec3(.42,.033,1.)))),56.);
    color += vec3(1.,.68,.22)*dye.a*(.41*band*rim+.48*strip+.29*pow(r,10.)*band);
    color += vec3(.9,.42,.07)*dye.a*pow(facing,6.)*max(.0,height)*band;
    color *= .52+.48*smoothstep(.0,.31,local.y+halfSize.y);
    result = vec4(color,sat((z+.65)/1.4));
    return;
  }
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
  float crown = smoothstep(.02,.19,n.y)*(1.-smoothstep(.21,.49,n.y))*(style.z == 0. ? 1. : .0);
  shine += vec3(1.,.77,.59) * crown * (.3+.32*mirror.x*mirror.x);
  vec3 color = (base+shine)*ao;
  // The grate and shelf reflect thin strips of the brighter room.
  float glint = smoothstep(.62,.78,abs(mirror.x))*(1.-smoothstep(.78,.89,abs(mirror.x)));
  if (dye.r < .15 && style.z != 3.) color += (.19*glint+.17*stripe+.18*rim)*vec3(.98,.99,1.)*ao;
  if (style.z == 3.) color = base + vec3(1.,.98,.94)*(.73*left+.16*stripe+.23*rim);
  color *= vec3(.92,.81,.72);
  if (style.x == 7.) {
    color *= .85+.40*smoothstep(-.46,.56,n.y);
    color += vec3(.33,.073,.008)*flux*pow(1.-facing,3.);
  }
  if (style.z == 0. || style.z == 2.) {
    // A small bevel and a bright window reflection along the molded rim.
    vec3 d = halfSize-abs(local);
    float bevel = 1.-smoothstep(.0,.058,min(d.x,d.y));
    float softbox = .16+.71*smoothstep(.0,.11,local.y);
    float edge = smoothstep(.0,.024,d.y) * (1.-smoothstep(.032,.072,d.y));
    color += vec3(1.,.77,.58)*(.72*edge*softbox+.045*bevel)*max(.0,n.z)*dark;
    float side = (1.-smoothstep(.0,.019,abs(x-.666))) * smoothstep(.50,.56,z) * (1.-smoothstep(.56,.59,z)) * (1.-smoothstep(.61,.76,y));
    color += vec3(1.,.29,.049)*flux*side*(.06+.46*bevel);
    color *= 1.-.29*smoothstep(.67,1.22,y)*(1.-smoothstep(.17,.55,abs(x-.92)));
    color += vec3(1.,.66,.55)*smoothstep(.25,.73,abs(n.x))*max(n.z,0.)*.32;
    color += vec3(.16,.038,.014)*smoothstep(1.13,1.28,x)*(1.-smoothstep(-.64,-.33,z));
  }
  if (style.x == 6. && n.y > .15) {
    float w = 1.-z/3.1;
    vec2 p = (world.xy+vec2(0.,.5*(w-1.)))/w;
    vec2 q = vec2(.5+p.x/3.104,.75+2.5*p.y);
    vec2 blur = vec2(.0015,.01+.023*sat(-p.y*3.));
    vec3 image = .46*textureLod(floorMirror,q,0.).rgb +
      .27*(textureLod(floorMirror,q+blur,0.).rgb+textureLod(floorMirror,q-blur,0.).rgb);
    float gloss = .25+.45*rim;
    color = .29*color + gloss*image*vec3(1.,.75,.58)*ao;
    color += vec3(1.,.48,.09)*image.r*image.g*.79;
  }
  result = vec4(color*shelter,sat((z+.65)/1.4));
}`

function upload(gl,round,instances) {
  const {vertices,indices,cap} = shape(round)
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
  return {vao,count:indices.length-cap,offset:2*cap,instances:instances.length/16,release() {
    gl.deleteVertexArray(vao)
    for (const b of [mesh,elements,data]) gl.deleteBuffer(b)
  }}
}

export class ToyHearth {
  constructor(gl,program,target) {
    this.pass = program(gl,vertex,fragment)
    this.pile = blockPile
    this.supports = new BlockSupports()
    this.sources = [1.95,1.95,1.31,1.31,1.48,1.31,1.31]
    this.gl = gl
    const pieces = model()
    // Draw projecting pieces first so depth rejects hidden wall and floor pixels.
    const boxes = []
    for (let i=0; i<pieces[0].length; i+=16) boxes.push(pieces[0].slice(i,i+16))
    pieces[0] = boxes.sort((a,b)=>(b[2]+b[6])-(a[2]+a[6])).flat()
    const parts = pieces.map((list,i)=>upload(gl,i,list))
    this.parts = [parts[1],parts[2],parts[3],parts[0],parts[4]]
    this.contact = gl.createTexture()
    gl.activeTexture(gl.TEXTURE21)
    gl.bindTexture(gl.TEXTURE_2D,this.contact)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false)
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,width,height,0,gl.RGBA,gl.UNSIGNED_BYTE,contacts(pieces))
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true)
    // Unit 19 holds the gas volume on its independent 3D binding.
    // Blocks only samples the 2D target. Keep unit 24 for flame motion.
    gl.activeTexture(gl.TEXTURE19)
    this.reflection = target(gl,768,96,true)
    gl.activeTexture(gl.TEXTURE0)
  }

  draw(renderer) {
    const {gl,pass,reflection} = this
    gl.enable(gl.DEPTH_TEST)
    gl.enable(gl.CULL_FACE)
    renderer.use(pass)
    gl.uniform4fv(pass.logs,renderer.sections.data)
    if (renderer.lens[3] < .08) {
      gl.uniform1i(pass.reflected,1)
      gl.uniform1i(pass.floorMirror,0)
      gl.cullFace(gl.FRONT)
      gl.bindFramebuffer(gl.FRAMEBUFFER,reflection.fb)
      gl.viewport(0,0,reflection.width,reflection.height)
      gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT)
      this.drawPieces(true)
      gl.cullFace(gl.BACK)
      gl.viewport(0,0,renderer.surface.width,renderer.surface.height)
      gl.bindFramebuffer(gl.FRAMEBUFFER,renderer.surface.fb)
    }
    gl.uniform1i(pass.reflected,0)
    gl.uniform1i(pass.floorMirror,19)
    gl.clear(gl.DEPTH_BUFFER_BIT)
    this.drawPieces()
    gl.bindVertexArray(null)
    gl.disable(gl.CULL_FACE)
    gl.disable(gl.DEPTH_TEST)
  }

  drawPieces(reflected=false) {
    const {gl} = this
    for (const part of this.parts) {
      if (part === this.parts[4]) {
        // Preserve the nearest surface depth in alpha for the gas pass.
        gl.enable(gl.BLEND)
        gl.blendColor(0,0,0,.72)
        gl.blendFuncSeparate(gl.CONSTANT_ALPHA,gl.ONE_MINUS_CONSTANT_ALPHA,gl.ONE,gl.ZERO)
      }
      gl.bindVertexArray(part.vao)
      gl.drawElementsInstanced(gl.TRIANGLES,part.count,gl.UNSIGNED_SHORT,reflected ? 0 : part.offset,part.instances)
    }
    gl.disable(gl.BLEND)
  }

  release() {
    this.reflection.release()
    for (const part of this.parts) part.release()
    this.gl.deleteTexture(this.contact)
    this.gl.deleteProgram(this.pass.handle)
  }
}
