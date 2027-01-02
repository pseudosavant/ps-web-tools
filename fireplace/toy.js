import { fractureU, Supports } from './geometry.js'
import { lodge } from './lodge.js'
import { deco } from './deco.js'
import { chateau } from './chateau.js'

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
  const vertices = [], indices = [], mirror = []
  function vertex(x,y,z,nx,ny,nz) {
    vertices.push(x,y,z,nx,ny,nz)
    return vertices.length / 6 - 1
  }
  if (kind === 2) {
    // Twenty arc segments and four across the foot of a 2339 bow.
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
      for (let j=1; j<=24; j++) {
        const t = j/24
        const sample = v => vertex(...v.map((x,k)=>a[k]+(x-a[k])*t))
        const u = sample(b), v = sample(c)
        indices.push(l,u,v)
        if (l !== r) indices.push(l,v,r)
        l = u
        r = v
      }
    }
  } else if (kind === 3) {
    const sides = 20, rows = 12
    for (let j=0; j<=rows; j++) {
      const y = -Math.cos(j*Math.PI/rows), r = Math.sin(j*Math.PI/rows)
      for (let i=0; i<sides; i++) {
        const a = -2*Math.PI*i/sides
        const x = r*Math.cos(a), z = r*Math.sin(a)
        const u = vertex(x,y,z,x,y,z), v = j*sides+(i+1)%sides
        if (j) indices.push(u-sides,v-sides,v, u-sides,v,u)
      }
    }
  } else if (kind) {
    // Revolve a clear plate with its stud or a beveled cylinder.
    const plate = kind === 4
    const rings = plate ? [
      [.445,-.195,0,-1],[.485,-.153,1,0],[.485,.153,1,0],[.442,.195,0,1],
      [.312,.195,0,1],[.295,.209,1,0],[.295,.343,1,0],[.267,.38,0,1]
    ] : [
      [1,-1,0,-1],[1,-1,1,0],[1,1,1,0],[1,1,0,1]
    ]
    const sides = plate ? 16 : 32, last = rings.length-1
    const top = vertex(0,rings[last][1],0,0,1,0)
    const bottom = vertex(0,rings[0][1],0,0,-1,0)
    for (let i=0; i<sides; i++) {
      const angle = -2*Math.PI*i/sides, x = Math.cos(angle), z = Math.sin(angle)
      for (const [r,y,s,t] of rings) vertex(x*r,y,z*r,x*s,t,z*s)
    }
    // The 96-pixel-tall blurred reflection can reuse eight spokes of
    // the same mesh. Both end caps and the tilted studs stay closed.
    for (const [list,step] of [[indices,1],[mirror,sides/8]]) {
      for (let i=0; i<sides; i+=step) {
        const a = 2+i*rings.length, b = 2+(i+step)%sides*rings.length
        list.push(b,a,bottom,a+last,b+last,top)
        for (let j=0; j<last; j++) list.push(a+j,b+j,b+j+1, a+j,b+j+1,a+j+1)
      }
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
  return {vertices,indices,mirror}
}

// Drop loose 1×1 plates onto a small height field once, when assembling
// the model. Intersect each upright ray with both cylinders of a tilted
// plate. A new piece can land on a rim, a stud or the floor between them.
function pourCoals() {
  const out = []
  const density = 14, rows = 18*density
  const height = new Float32Array(rows*rows)
  const cells = new Uint32Array(17*17), tops = new Float32Array(cells.length)
  const colors = [0xff0800,0xe31500,0xff3601,0xff6100,0xff8b02]
  let seed = 1413
  function random() {
    seed = (Math.imul(seed,1664525) + 1013904223) >>> 0
    return seed/4294967296
  }

  const gap = x => Math.abs(x-pitch*Math.round(x/pitch))
  function drop(x,z,tilt,ceiling) {
    const angle = random()*Math.PI*2
    const s = Math.sin(tilt), c = Math.cos(tilt)
    const nx = s*Math.cos(angle), nz = s*Math.sin(angle)
    const cx = Math.floor((x+9)*density), cz = Math.floor((z+6)*density)
    let y = .195*c+.485*s, count = 0
    const floor = y
    let near = 0
    const rise = Math.max(y,.38*c+.295*s)
    for (let j=cz-8; j<=cz+8; j++) {
      const b = (j+.5)/density-6-z
      for (let i=cx-8; i<=cx+8; i++) {
        const a = (i+.5)/density-9-x
        const r2 = a*a+b*b
        if (r2 > .28) continue
        let lo, hi
        if (s === 0) {
          if (r2 > .485*.485) continue
          lo = -.195
          hi = r2 < .295*.295 ? .38 : .195
        } else {
          // Project into the tilt plane. Each cylinder contributes the
          // overlap of its end planes and the roots of its round wall.
          const cross = a*nz-b*nx, along = a*nx+b*nz
          const span = .485*.485*s*s-cross*cross
          if (span < 0) continue
          const d = Math.sqrt(span)
          lo = Math.max((-.195-along)/c,(c*along-d)/(s*s))
          hi = Math.min((.195-along)/c,(c*along+d)/(s*s))
          const pin = .295*.295*s*s-cross*cross
          if (pin >= 0) {
            const r = Math.sqrt(pin)
            const lower = Math.max((.195-along)/c,(c*along-r)/(s*s))
            const upper = Math.min((.38-along)/c,(c*along+r)/(s*s))
            if (upper > lower) {
              lo = hi < lo ? lower : Math.min(lo,lower)
              hi = Math.max(hi,upper)
            }
          }
          if (hi < lo) continue
        }
        const k = j*rows+i
        y = Math.max(y,height[k]-lo)
        if (r2 < .10) near = Math.max(near,height[k]-lo)
        if (y+rise > ceiling) return
        cells[count] = k
        tops[count++] = hi
      }
    }
    // Avoid balancing a piece on one unsupported outer edge.
    if (s && (y-floor < .035 || (y-floor > .12 && y-near > .075))) return
    // Sink the ideal cylinders to the small bevel on the molded rim.
    if (s) y -= .022
    for (let i=0;i<count;i++) height[cells[i]] = y+tops[i]
    const color = colors[Math.floor(random()*colors.length)]
    const heat = (.66+.48*random())*(z > 6.5 ? 1.22 : 1.-.29*x*x/68)
    out.push([x,y,z,0,.485,.195,.485,.04,
      (color >> 16)/255,(color >> 8 & 255)/255,(color & 255)/255,heat,nx,1,nz,4])
  }
  for (let i=0;i<350;i++) {
    const x = 16*random()-8, z = 11.7*random()-4.85
    if (x*x/73 + (z-1.2)**2/51 < 1.) drop(x,z,0,.6)
  }
  for (let i=0;i<110;i++) {
    const x = 14*random()-7, z = 7.3+2.35*random()
    if (gap(x) > 1.125) drop(x,z,0,.6)
  }
  for (let i=0;i<425;i++) {
    const x = 15.6*random()-7.8, z = 8.4*random()-1.95
    const high = z > 4.98 && Math.abs(x) < 6.9
    const ceiling = gap(x) < .81 ? 1.60 : high ? 3.10 : 1.74
    drop(x,z,.13+1.17*random(),ceiling)
  }
  // A few pieces have spilled through the grate onto the polished tiles.
  for (let i=0;i<70;i++) {
    const x = 15.5*random()-7.75, z = 8.73+random()
    if (z < 8.9 && gap(x) < 1.125) continue
    drop(x,z,.32+random(),1.5)
  }
  // Keep the tall part of the mound between the rails, in front of the logs.
  for (let i=0;i<198;i++) {
    const x = 13.3*random()-6.65
    if (gap(x) < .81) continue
    drop(x,5.+1.5*random(),.20+1.12*random(),3.12)
  }
  return out.sort((a,b)=>a[2]-b[2]).flat()
}

export function model(design = 'lodge') {
  const pieces = [[],[],[],[],[]]
  let seed = 61, log = 0
  const random = n => {
    seed = (Math.imul(seed,1664525) + 1013904223) >>> 0
    return Math.floor(n * seed / 4294967296)
  }
  const pick = colors => colors[random(colors.length)]
  const firebox = [0x341508,0x28100a,0x2f150f,0x39150c]
  const iron = 0x141114, wood = 0x862e0e, copper = 0xb95a16
  const [walnut,mocha,chestnut] = design === 'deco' ? [0x10151c,0x1e2e33,0x87512c]
    : design === 'chateau' ? [0x462417,0x673423,0x8a502e] : [0x401608,0x5b1c0b,0x782908]
  function add(kind,x,y,z,w,h,d,r,color,axis,heat,turn=0) {
    // The mirror only sees points below y = .30 - .8*z/3.1.
    // Use the lowest and farthest extents and always keep moving logs.
    const low = y - (axis >= 8 ? Math.hypot(w,h)
      : axis === 3 || axis === 4 || axis === 7 ? w : h)
    const far = z - d - (turn ? h : 0)
    const mirror = log || (axis !== 6 && y >= 0 && unit*(low+.8*far/3.1) <= .301)
    pieces[kind].push(x,y,z,log, w,h,d,r,
      (color >> 16)/255, (color >> 8 & 255)/255, (color & 255)/255, heat,
      axis,mirror ? 1 : 0,turn,kind)
  }
  // Boxes use a centered X, bottom Y and front Z. Axis 1 has top studs.
  // Axis 9 rotates a tile about a forward stud. Axis 10 cuts a diagonal.
  function box(x,y,z,w,h,d,color,axis=0,kind=0,roll=0) {
    const bevel = Math.min(.022,.14*h,.17*w,.14*d)
    add(kind,x,y+h*.5,z-d*.5,w*.5-.006,h*.5-.006,d*.5-.006,bevel,color,axis,0,roll)
    if (axis !== 1) return
    for (let j=.5; j<d; j++) {
      for (let i=.5-w*.5; i<w*.5; i++) pin(x+i,y+h,z-j,color)
    }
  }
  // Axes 1, 3 and 4 point up, right and forward. Axis 7 has printed ends.
  function round(x,y,z,r,h,color,axis=1,turn=0,joint=0) {
    const bevel = Math.min(.043,.22*h,.12*r)
    add(1,x,y,z,r,h*.5,r,bevel,color,axis,joint,turn)
  }
  function pin(x,y,z,color) {
    round(x,y+.09,z,.30,.2,color)
  }
  function row(x,end,y,z,h,d,colors) {
    while (x < end) {
      const w = Math.min(end-x,pick([2,3,4,4,6]))
      box(x+w*.5,y,z,w,h,d,pick(colors))
      x += w
    }
  }

  const build = design === 'deco' ? deco : design === 'chateau' ? chateau : lodge
  build({box,round,pin,pick})

  // Use the same firebox, spares, tools and plinths under each mantel.
  seed = 937
  for (const side of [-1,1]) {
    for (let j=0; j<11; j++) {
      for (let k=0; k<3; k++) box(10*side,j*1.2,4.5-k*4,2,1.2,4,pick(firebox))
    }
    // Low two-layer wood and iron stands on either side of the grate.
    const depth = side < 0 ? 6 : 4
    box(11.8*side,0,7.5+depth,6,.23,depth-.5,walnut)
    box(11.8*side,.23,7.5+depth,6,.37,depth-.5,mocha)
    for (let i=-2.5; i<=2.5; i++) {
      if (side < 0 && (i === .5 || i === 1.5)) continue
      pin(11.8*side+i,.6,7+depth,mocha)
    }
  }

  // Black fire irons with jointed stands, grip collars and ferrules.
  const tx = 12.42, tz = 9.25, gap = .85
  round(tx,.79,tz,1.38,.38,iron)
  round(tx,1.07,tz,1.18,.18,0x282224)
  round(tx,1.30,tz,.48,.28,iron)
  round(tx,1.55,tz,.33,.22,copper)
  round(tx,4.26,tz,.19,5.38,iron)
  round(tx,6.65,tz,.24,2.2,iron,3)
  for (const side of [-1,1]) {
    const x = tx+gap*side
    round(x,5.8,tz+.29,.15,4.56,iron)
    round(x,6.65,tz+.23,.34,.23,iron,3)
    round(x,7.17,tz+.29,.21,.42,iron)
    round(x,7.5,tz+.29,.29,.24,copper)
    round(x,3.73,tz+.29,.29,.38,iron)
    round(x,3.99,tz+.29,.23,.14,copper)
    add(3,x,8.05,tz+.29,.43,.43,.43,0,iron,1,0)
  }
  const shovel = tx-gap
  box(shovel,1.73,tz+.33,1.21,1.84,.27,iron)
  box(shovel,1.73,tz+.93,1.21,.16,.62,iron)
  for (const side of [-1,1]) box(shovel+.53*side,1.86,tz+.79,.15,1.59,.5,iron)
  box(tx+gap,3.04,tz+.66,1.24,.49,.74,iron)
  for (let i=-4; i<=4; i++) {
    const lift = .021*i*i
    box(tx+gap+i*.13,1.58+lift,tz+.51,.13,1.46-lift,.43,0x241b18)
  }
  // Three spare logs built from short round bricks.
  addSpareLogs(round,wood)

  // Firebox, tiled floor and the unbroken backing seen in narrow seams.
  for (let j=0; j<16; j++) {
    row(-11,11,j*1.2,-7.5,1.2,1,firebox)
  }
  const panel = design === 'chateau' ? [0x52645b,0x425248] :
    design === 'deco' ? [0x131e2e,0x1c2a3b] : [0x793d28,0x71412b,0x864329]
  for (let j=0; j<22; j++) {
    row(-27,27,j*1.2,-8.5,1.2,1,panel)
  }
  // Exclude the deep backing from the mirror so it stays last in the
  // depth-sorted draw, filling only cracks between the wall pieces.
  box(0,-3,-9.5,96,42,1,0x180905,6)
  // Smooth staggered floor tiles. Change the bond and color at the apron.
  for (let j=0; j<10; j++) {
    for (let i=-6; i<=6; i++) {
      const x = i*4+(j%2)*2
      if (j === 3) {
        box(x,-.8,12,4,.8,.6,walnut,6)
        box(x,-.8,11.4,4,.8,1.8,chestnut,6)
        box(x,-.8,9.6,4,.8,.6,walnut,6)
      } else box(x,-.8,21-j*3,4,.8,3,mocha,6)
    }
  }
  box(0,-2,21,55,1.2,31,0x170905,6)
  round(0,1.45,7.67,.4,15,iron,3)
  for (let i=-2; i<=2; i++) {
    const x = i*pitch
    box(x,grateTop-.4,7.5,.52,.4,13,iron)
    box(x,0,8.3,1.18,.47,1.18,iron)
    box(x,.47,8.21,1,1.34,1,iron)
    box(x,1.81,8.3,1.18,.40,1.18,iron)
    round(x,1.24,8.30,.31,.2,0x362928,4)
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

  pieces[4] = pourCoals()

  // Place the fracture at a joint between two equal round bricks.
  for (log=1; log<=blockPile.length; log++) {
    const count = piecesPerLog[log-1], step = 8/count
    const cut = Math.round(blockCuts[log-1]*count)
    for (let i=0; i<count; i++) {
      const joint = i === cut ? -1 : i+1 === cut ? 1 : 0
      round((i+.5)*step,0,0,1,step-.015,wood,7,0,joint)
    }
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
        const pin = list[i+15], axis = list[i+12]
        const x = list[i], y = list[i+1], z = list[i+2]
        const r = list[i+4], half = list[i+5], d = list[i+6]
        const horizontal = axis === 3 || axis === 7, forward = axis === 4
        const angle = axis === 9 ? list[i+14] : axis === 8 ? Math.PI/4 : 0
        const c = Math.cos(angle), s = Math.sin(angle)
        const rx = angle ? Math.abs(c)*r+Math.abs(s)*half
          : axis === 7 ? .745*half+.667*r : horizontal ? half : r
        const rz = axis === 7 ? .667*half+.745*r : forward ? half : d
        const ry = angle ? Math.abs(s)*r+Math.abs(c)*half : horizontal || forward ? r : half
        if (!floor && z > 7.5 && y < 9 && Math.abs(x) > 8.8) {
          project(x,y,z,rx,ry)
          continue
        }
        const u = 8*(x+24), v = 8*(floor ? z+12 : y+4)
        const w = rx*8, h = (floor ? rz : ry)*8
        const top = floor ? y+ry : z+rz
        for (let j=Math.max(0,Math.round(v-h)); j<Math.min(height,Math.round(v+h)); j++) {
          for (let k=Math.max(0,Math.round(u-w)); k<Math.min(width,Math.round(u+w)); k++) {
            if (pin && !horizontal && floor !== forward && (k+.5-u)**2+(j+.5-v)**2>w*w) continue
            if (angle && !floor) {
              const dx = k+.5-u, dy = j+.5-v
              if (Math.abs(c*dx+s*dy)>8*r || Math.abs(c*dy-s*dx)>8*half) continue
            }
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

// Orthographic views from the key and fill lights for the molded parts.
// The fire inside the grate remains a separate, constantly moving light.
const softbox = `
const vec2 keyRay = vec2(-.61,.91), fillRay = vec2(.65,.46);
vec2 projectLight(vec3 p, vec2 ray) {
  return (p.xy-ray*p.z-vec2(0.,.40))*vec2(.238,.31)+.5;
}`

const vertex = `
${softbox}
uniform bool fillView;
layout(location=0) in vec3 corner;
layout(location=1) in vec3 normal;
layout(location=2) in vec4 center;
layout(location=3) in vec4 size;
layout(location=4) in vec4 tint;
layout(location=5) in vec4 mount;
uniform vec4 logs[28];
uniform float cuts[7];
uniform float jointHeat[7];
uniform bool reflected;
uniform sampler2D thermal;
out vec3 world;
out vec3 face;
out vec3 local;
flat out vec3 halfSize;
out vec4 dye;
out vec3 firing;
flat out vec4 style;
flat out vec4 flame;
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
  if (mount.w == 4.) {
    // Rotate up onto the stud axis without introducing twist.
    vec2 tilt = mount.xz;
    float up = sqrt(max(0.,1.-dot(tilt,tilt)));
    float d = dot(tilt,p.xz);
    return vec3(p.xz+tilt*(p.y-d/(1.+up)),up*p.y-d).xzy;
  }
  if (mount.x == 4.) return vec3(p.x,-p.z,p.y);
  if (mount.x == 8.) return vec3(p.x-p.y,p.y+p.x,0.)*.70710678 + vec3(0.,0.,p.z);
  if (mount.x == 3. || mount.x == 7.) p.xy = vec2(p.y,-p.x);
  float c = cos(mount.z), s = sin(mount.z);
  if (mount.x >= 9.) return vec3(mat2(c,s,-s,c)*p.xy,p.z);
  p.xz = mat2(c,s,-s,c)*p.xz;
  return p;
}

void main() {
  firing = vec3(0.);
  shelter = 1.;
  halfSize = size.xyz;
  local = mount.w == 4. ? corner : corner * (size.xyz - size.w) + normal * size.w;
  vec3 p = center.xyz + orient(local);
  face = orient(normal);
  if (mount.x == 10.) {
    // Fold the two right corners into one point. The two halves of
    // the 35787 mosaic each have their own bevel along the diagonal.
    vec2 uv = .5+.5*corner.xy;
    float r = halfSize.x-size.w;
    float width = 2.*r-1.414214*(size.w+.006);
    vec3 n = normal;
    if (n.y > .5) n.xy = vec2(.70710678);
    local.xy = width*vec2(uv.x,(1.-uv.x)*uv.y)-r+size.w*n.xy;
    p = center.xyz + orient(local);
    face = orient(n);
  } else if (mount.w == 2.) {
    // Quarter-round opening of a 1 x 5 x 4 arch. Preserve a flat
    // top, a one-stud foot and the bevel where the curve meets it.
    float side = sign(center.x);
    float span = .6*(1.+side*corner.x);
    float a = min(span,1.)*1.57079633;
    float inset = .006+size.w;
    p.x = side*(5.+inset+(4.-inset)*sin(a)+max(0.,span-1.)*5.*(1.-inset));
    if (span < 1. && normal.y < -.5) {
      face.xy = vec2(-side*sin(a),-cos(a));
      p.y += size.w*(face.y-normal.y);
    }
    p.x += size.w*face.x;
    p.y += 2.*cos(a)*(1.-corner.y);
    local = p-center.xyz;
  }
  world = .074 * p;
  dye = tint;
  // Mold marks stay fixed on each tile as the light moves.
  if (tile) {
    dye.a = fract(dot(center.xyz,vec3(.397,.811,.517)));
    if (mount.w == 0. && mount.x != 6.) {
      // Small seating differences at the seam of two interlocking parts.
      vec2 offset = fract(center.xy*vec2(.367,.671)+center.z*.571)-.5;
      world.xy += offset*.00057;
      world.z += (dye.a-.5)*.00138;
    }
  }
  if (casting) {
    gl_Position = vec4(2.*projectLight(world,fillView ? fillRay : keyRay)-1.,-.55*world.z,1.);
    return;
  }
  style = vec4(mount.x,1.,mount.w,center.w);
  float x = .074*center.x;
  if (!tile && center.w > .5) {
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
    // Read the same unrolled heat history as the fuel simulation. Each
    // rim has 32 vertices around 15 thermal rows, enough to interpolate
    // into the curved sides without a texture lookup at every pixel.
    float col = timberColumn(u+local.y*.125,cut,second);
    float v = dot(local.xz,local.xz) < .01 ? .5
      : fract((atan(-local.x,-local.z)-tail.w)*.15915494);
    vec2 st = (vec2(col,16.*float(index)+15.*v)+.5)/vec2(48.,112.);
    firing = vec3(textureLod(thermal,st,0.).rg,tint.a*jointHeat[index]);
    style.y *= .91+.15*firing.x;
  } else if (mount.w == 4.) {
    if (center.z < 6.5) {
      // More of the light reaches the surface of the heap.
      dye.a *= .56 + .44*smoothstep(.22,1.95,p.y);
    }
  }
  // One moving key light per piece.
  flame = mix(firelight(1),firelight(x < 0. ? 0 : 2),sat(abs(x)*2.9));
  float w = 1. - world.z/3.1;
  if (reflected) {
    // Mirror the scene across the tiled floor. Only the thin strip
    // below the fireplace can contribute to its reflection.
    vec2 q = vec2(world.x,-world.y+.5*(w-1.));
    gl_Position = vec4(q.x/1.552,(q.y+.10*w)*5.,-world.z*.18,w);
    return;
  }
  vec2 projected = world.xy + vec2(0.,.5*(w-1.));
  gl_Position = vec4(2.*(projected-lens.zw*w)/lens.xy-w,-world.z*.18,w);
}`

// Apply the changing part of the illumination. Both a freshly projected
// piece and one reconstructed from the stationary surfaces use this light.
const lighting = `
uniform sampler2D irradianceMap;
uniform sampler2D floorMirror;
uniform sampler2D emberBed;
uniform bool reflected;

vec3 illuminate(vec3 world, vec3 n, vec3 base, vec4 paint, float ao,
                vec4 flame, vec3 mirror, float rim) {
  float x = abs(world.x), y = world.y, z = world.z;
  vec3 ray = flame.xyz-world;
  float distance2 = max(dot(ray,ray),.0001);
  vec3 incident = ray*inversesqrt(distance2);
  float flux = flame.w/(.34+distance2);
  vec3 color = base;
  float firebox = (1.-smoothstep(.67,.84,max(x,1.47*abs(y-.48))))*(1.-smoothstep(.52,.61,z));
  float bounce = .079*flux+.012*power+.006*coals;
  if (z < -.5 && firebox > 0.) {
    vec2 p = (world.xy-vec2(0.,.5))/(1.-z/3.1)+vec2(0.,.5);
    bounce += .35*textureLod(irradianceMap,vec2(.5625*p.x+.5,p.y),0.).r;
  }
  float spill = 1.-smoothstep(.7,1.08,x);
  float key = bounce+(.09+.38*firebox)*flux*sat(dot(n,incident));
  key = key*(.49+.41*spill)+.022*flux*spill;
  vec3 direct = vec3(1.,.57,.25)*key;
  if (paint.a>.01) {
    // The upper layers of the heap take their heat from the live coals.
    vec2 bed = vec2(world.x/1.29+.5,.55-.019*z/.074);
    vec4 ember = textureLod(emberBed,bed,0.);
    float heat = coals*(.20+.62*ember.r+.99*smoothstep(.087,.55,ember.a));
    direct = mix(direct,vec3(heat*2.),paint.a);
  }
  color += paint.rgb*direct;
  color += vec3(.17,.05,.007)*flux*pow(sat(dot(mirror,incident)),24.)*ao;
  if (mirror.z < -.13 && z > .01) {
    vec2 hit = world.xy-mirror.xy*z/mirror.z;
    if (abs(hit.x) < .82 && hit.y > 0. && hit.y < 1.) {
      float hot = dot(textureLod(field,toUV(hit),3.6).rgb,vec3(.67,.76,.83));
      float fade = smoothstep(.01,.08,z)*(1.-smoothstep(-.30,-.13,mirror.z));
      color += hot*vec3(.33,.121,.032)*(.51+rim*.50)*fade*ao;
    }
  }
  // Light grazing the inside return of the arch and the polished floor.
  float jamb = (1.-smoothstep(.0,.025,abs(x-.666))) * smoothstep(.42,.55,z)
    * (1.-smoothstep(.56,.59,z)) * (1.-smoothstep(.61,.76,y));
  color += vec3(1.,.29,.049)*flux*jamb*.068;
  if (!reflected && y<.008 && n.y>.15) {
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
  return color;
}`

const screenVertex = `
out vec2 uv;
flat out vec4 a;
flat out vec4 b;
flat out vec4 c;
void main() {
  uv = vec2((gl_VertexID << 1) & 2,gl_VertexID & 2);
  gl_Position = vec4(uv*2.-1.,0.,1.);
  a = firelight(0);
  b = firelight(1);
  c = firelight(2);
}`

const lightStatic = `
in vec2 uv;
flat in vec4 a;
flat in vec4 b;
flat in vec4 c;
uniform sampler2D stillColor;
uniform sampler2D stillPaint;
uniform sampler2D stillNormal;
${lighting}
out vec4 result;
void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  vec4 base = texelFetch(stillColor,pixel,0);
  vec4 paint = texelFetch(stillPaint,pixel,0);
  vec4 normal = texelFetch(stillNormal,pixel,0);
  // Reconstruct the same position and clip depth as the original mesh,
  // including the virtual camera under the floor for the reflection.
  float z = 2.5*base.a-.85;
  float w = 1.-z/3.1;
  vec2 p = reflected ? (uv-vec2(.5,.75))*vec2(3.104,.4) : view(uv);
  vec3 world = vec3(p.x*w,(reflected ? -1. : 1.)*((p.y-.5)*w+.5),z);
  vec3 n = normalize(normal.rgb*2.-1.);
  vec3 eye = normalize(vec3(0.,reflected ? -.5 : .5,3.1)-world);
  vec3 mirror = reflect(-eye,n);
  float rim = sq(1.-sat(dot(n,eye)));
  vec4 flame = mix(b,world.x < 0. ? a : c,sat(abs(world.x)*2.9));
  vec3 color = illuminate(world,n,base.rgb,paint,normal.a,flame,mirror,rim);
  gl_FragDepth = .5-.09*z/w;
  result = vec4(color,sat((z+.65)/1.4));
}`

const fragment = `
${softbox}
uniform highp sampler2DArrayShadow blockers;
uniform int layer;
float visibility(vec3 p, vec2 ray, float side) {
  vec2 st = projectLight(p,ray);
  float depth = .5-.275*p.z-.002;
  vec2 a = vec2(.00135,.00072);
  float occ = texture(blockers,vec4(st,side,depth));
  // Keep a small filter while the camera moves. Use the full disk
  // once when capturing the stationary material.
  if (layer == 0) {
    vec2 b = vec2(-a.y,a.x)*1.37;
    return .25*(occ+texture(blockers,vec4(st+a,side,depth))
      +texture(blockers,vec4(st-a+b,side,depth))
      +texture(blockers,vec4(st-b,side,depth)));
  }
  for (int i=0; i<12; i++) {
    occ += texture(blockers,vec4(st+a*vec2(1.,1.34),side,depth-.00027*float(i)));
    a = (mat2(-.737,.676,-.676,-.737)*a)*1.16;
  }
  return occ/13.;
}
in vec3 world;
in vec3 face;
in vec3 local;
flat in vec3 halfSize;
in vec4 dye;
in vec3 firing;
flat in vec4 style;
flat in vec4 flame;
in float shelter;
uniform sampler2D toyContact;
${lighting}
out vec4 result;

// Only stationary pieces enter the three layers. Keep the ambient
// appearance, light response and true surface orientation separately.
void surface(vec3 base, vec4 paint, vec3 n, float ao, vec3 mirror, float rim) {
  if (layer == 1) result = vec4(base,(world.z+.85)/2.5);
  else if (layer == 2) result = paint;
  else if (layer == 3) result = vec4(.5*n+.5,ao);
  else {
    vec3 color = illuminate(world,n,base,paint,ao,flame,mirror,rim);
    result = vec4(color*shelter,sat((world.z+.65)/1.4));
  }
}

float contact() {
  if (style.z == 1. && style.x == 7.) {
    float seam = halfSize.y-abs(local.y);
    return .58+.42*smoothstep(.0,.12,seam+max(.0,halfSize.x-length(local.xz)));
  }
  if (style.z > .5) return .71+.29*smoothstep(-halfSize.y,halfSize.y,local.y);
  vec3 d = halfSize - abs(local);
  float edge = max(min(d.x,d.y),min(d.z,max(d.x,d.y)));
  float ao = .84+.16*smoothstep(.0,.085,edge);
  // A short, dark shadow at the foot of each circular stud.
  if (style.x == 1. && local.y > halfSize.y-.05) {
    vec2 coord = local.xz+halfSize.xz;
    vec2 uv = fract(coord+.009)-.5;
    ao *= .47+.53*smoothstep(.26,.51,length(uv));
  }
  return ao;
}

// The pressure marks span several tiles. Fade their ridges when they
// get too fine for a pixel, retaining just the wider change in polish.
float smudge(vec2 p, vec2 direction, float feather) {
  vec2 q = vec2(dot(p,direction),dot(p,vec2(-direction.y,direction.x)));
  q *= vec2(.82,1.13);
  float area = 1.-smoothstep(.28,1.22,dot(q,q));
  float pattern = q.y+.53*q.x*q.x+.14*q.x*q.y;
  return area*(.62+.38*feather*cos(111.*pattern));
}

void main() {
  vec3 normal = face;
  float oil = 0., scratch = 0., polish = 1.;
  if (tile) {
    vec2 st = (style.x == 6. ? world.xz : world.xy)/.074;
    vec2 shape = local.xy/halfSize.xy;
    vec4 haze = noise4(st*.042);
    vec4 grain = noise4(st*.683+.065*dye.a);
    vec2 line = mat2(.051,.55,-.027,.93)*st;
    float feather = 1.-smoothstep(.014,.031,max(fwidth(st.x),fwidth(st.y)));
    float swipe = smudge(st-vec2(-10.72,12.33),vec2(.64,.77),feather)
      +smudge(st-vec2(-7.22,11.8),vec2(.98,.19),feather)
      +smudge(st-vec2(11.18,6.15),vec2(.54,-.84),feather);
    oil = sat(.90*swipe + .94*smoothstep(.41,.92,haze.x)*haze.g);
    scratch = smoothstep(.84,.978,noise4(line).b)*smoothstep(.57,.82,haze.z);
    polish = (.83+.38*dye.a)*(1.-.42*oil);
    vec2 slope = shape*(.002+.007*dye.a)+(dye.a-.5)*vec2(.028,-.019);
    slope += (haze.zw-.5)*.006+(grain.zw-.5)*.0025;
    // A molded tile starts to roll over just before the corner.
    // Small changes in slope break up long straight reflections.
    vec2 rollover = 1.-smoothstep(vec2(.023),vec2(.083),halfSize.xy-abs(local.xy));
    slope += (.018+.019*dye.a)*shape*rollover*rollover;
    normal.xy += slope*face.z;
  }
  vec3 n = normalize(normal);
  vec3 eye = normalize(vec3(0.,reflected ? -.5 : .5,3.1) - world);
  vec3 mirror = reflect(-eye,n);
  // Filter the thin studio reflection and printed rings at pixel scale.
  float bandWidth = max(.035,.62*fwidth(mirror.y));
  float radial = 0.;
  if (style.x == 7. || style.z == 4.) radial = length(local.xz)/halfSize.x;
  float x = abs(world.x);
  float y = world.y;
  float z = world.z;
  float dark = .093+.91*smoothstep(-.62,.56,z);
  float fill = sat(dot(n,vec3(-.49,.72,.47)));
  float facing = sat(dot(n,eye));
  float ambient = dark*(.15+.50*fill+.18*facing);
  ambient *= 1. - .47*smoothstep(1.18,2.37,length(vec2(x,.69*(y-.65))));
  if (tile) {
    // The lip of the mantel shades the upper courses. Falloff into the
    // recesses makes the opening the main source of light on the jambs.
    float recess = smoothstep(.49,.73,x) * (1.-smoothstep(1.04,1.45,x));
    float shadow = 1.-.49*smoothstep(.79,1.16,y)*recess*(1.-smoothstep(.55,.655,z));
    float spill = 1.-smoothstep(.7,1.08,x);
    ambient *= shadow*(.95+.10*dye.a)*(.84+.19*spill);
    if (z < -.62) ambient += (.203+.14*fill)*smoothstep(.54,1.55,x+.38*y);
    if (z > .48) ambient *= .80+.43*sat(.52-.61*world.x+.29*y);
  }
  vec3 albedo = dye.rgb;
  if (!tile && style.x == 7.) {
    // Concentric growth rings printed on the smooth round end tiles.
    float cap = smoothstep(halfSize.y-.045,halfSize.y-.008,abs(local.y));
    float footprint = 27.2*fwidth(radial);
    float soft = max(.32,.57*footprint);
    float rings = smoothstep(-.1-soft,-.1+soft,-cos(27.2*radial));
    rings = mix(rings,.54,smoothstep(2.4,5.7,footprint));
    vec3 printColor = mix(vec3(.44,.208,.062),vec3(.94,.653,.308),rings);
    albedo = mix(albedo,printColor,cap*(1.-smoothstep(.83,.86,radial)));
    ambient += .08 + .465*cap;
    albedo *= mix(vec3(.72,.64,.56),vec3(1.,1.,1.),cap);
    // The molded finish and printed rings survive the darkening.
    float charred = smoothstep(.47,.94,firing.y);
    albedo *= mix(vec3(1.),vec3(.102,.121,.137),charred);
  }
  float sky = 1., reflectedFill = 1.;
  if (layer < 2 && style.w < .5 && style.z != 4.) {
    vec3 pos = world + .006*n;
    sky = visibility(pos,keyRay,0.);
    reflectedFill = visibility(pos,fillRay,1.);
    ambient *= .39+.455*sky+.155*reflectedFill;
  }
  vec3 base = albedo*ambient*vec3(1.,1.02,1.09);
  if (tile) base *= vec3(1.)+.42*(albedo-.36);
  // Two softbox reflections define the gloss of the molded plastic.
  // Use the live flame field for highlights along the floor and edges.
  float rim = sq(1.-facing);
  float stripe = smoothstep(.65,.81,mirror.y)*(1.-smoothstep(.89,.99,mirror.y));
  float left = pow(sat(dot(mirror,normalize(vec3(-.67,.44,.71)))),34.);
  float panel = smoothstep(.14,.25,mirror.y-.14*mirror.x)
    * (1.-smoothstep(.25,.54,mirror.y-.14*mirror.x)) * (1.-smoothstep(-.32,.16,mirror.x));
  float strip = smoothstep(.355-bandWidth,.355+bandWidth,mirror.y)
    - smoothstep(.4725-bandWidth,.4725+bandWidth,mirror.y);
  float spec = (.075*stripe+.23*left+.097*rim+.058*panel+.66*strip)*dark;
  if (!tile && style.x == 7.) spec *= .29+.71*smoothstep(-.9,.1,mirror.z);
  if (tile) {
    // Reflect a soft light on the left of the display and a slim
    // strip on the right. The curved corners catch the same panels.
    vec2 m = mirror.xy;
    float v = m.y+.12*m.x;
    float fresnel = .042+.36*rim*rim*(1.-facing);
    float pane = 1.-smoothstep(.048,.092+.054*oil,abs(m.x+.345));
    pane *= smoothstep(-.17,.103,v)*(1.-smoothstep(.145,.202+.08*oil,v));
    float led = 1.-smoothstep(.003,.042+.041*oil,abs(m.x-.361+.036*m.y));
    led *= 1.-smoothstep(.104,.25,abs(v-.088));
    float glint = 1.-smoothstep(.007,.046+.030*oil,abs(v-.249));
    glint *= 1.-smoothstep(.12,.44,abs(m.x+.147));
    float lamp = 1.-smoothstep(.002,.020+.021*oil,abs(m.y-.106*m.x-.018));
    lamp *= smoothstep(.17,.39,abs(m.x));
    float bar = 1.-smoothstep(.001,.014+.022*oil,abs(v-.183));
    bar *= smoothstep(.086,.228,abs(m.x+.087))*(1.-smoothstep(.32,.54,abs(m.x+.087)));
    float studio = (5.2*pane+6.52*led+6.75*glint+4.8*lamp+5.3*bar)*smoothstep(.52,.87,mirror.z);
    float film = .68*oil+.04+.29*(1.-facing) + 1.24*scratch;
    spec = dark*fresnel*(film+polish*(studio+7.1*stripe+3.37*left));
  }
  if (!tile && style.x != 7. && style.z != 4.) {
    // A rounded bevel above each outward-facing stud picks up a sliver
    // of the same light as the flat face below it.
    float rolled = pow(sat(dot(mirror,normalize(vec3(-.27,.17,1.)))),64.);
    spec = .77*spec + dark*(.15*rolled+.53*stripe+.123*left);
  }
  vec3 shine = mix(vec3(1.,.91,.84),vec3(.85,.94,1.),sat(-mirror.x*2.7))
    *spec*min(1.,.44+1.64*ambient)*(.24+.76*mix(sky,reflectedFill,smoothstep(-.15,.15,mirror.x)));
  if (!tile && style.z == 4.) {
    // The thick lip catches more of the light inside a clear round plate.
    float pin = smoothstep(.195,.209,local.y);
    float height = mix(local.y/halfSize.y,(local.y-.287)/.093,pin);
    float r = radial*mix(1.,1.644,pin);
    float band = smoothstep(.54,.92,abs(height));
    float lensing = .36 + .45*band + .51*rim + .16*smoothstep(.66,.97,r);
    // A longer path through tinted plastic turns the rim a deeper red.
    float depth = 1.-facing;
    vec3 lit = vec3(1.67,.039+1.19*dye.g,.002);
    lit *= vec3(1.-.31*depth,1.-.78*depth,1.);
    // Temper broad reflections when a flat cap faces the softbox.
    float gloss = 1.-.86*smoothstep(.97,.999,abs(height));
    vec3 color = lit*dye.a*lensing;
    color += vec3(1.,.38,.018)*dye.a*pow(sat(dot(n,normalize(vec3(.42,.033,1.)))),56.);
    color += vec3(1.,.68,.22)*dye.a*(.41*band*rim+.48*strip*gloss+.29*pow(r,10.)*band);
    color += vec3(.9,.42,.07)*dye.a*pow(facing,6.)*max(.0,height)*band;
    float strength = .52+.48*smoothstep(.0,.31,local.y+halfSize.y);
    surface((base*.38 + shine*(1.42*gloss))*strength,vec4(.5*color*strength,1.),n,1.,mirror,rim);
    return;
  }
  // Pearl-gold tiles have a satin metallic pigment. A broad lobe
  // follows the contours of the individual pieces.
  if (style.w == 0. && dye.r > .79 && dye.g > .483 && dye.b < .42) {
    vec3 glimmer = vec3(1.,.74,.35);
    float wave = 1.-smoothstep(.006,.152,abs(mirror.y+.36*mirror.x-.168));
    float gleam = pow(sat(dot(mirror,normalize(vec3(-.27,.13,1.)))),19.);
    shine = (.34+.66*sky)*glimmer*(.21*wave+.31*gleam+.41*stripe+.22*left+.24*rim)+shine*.5;
  }
  float ao = style.y*contact();
  // The projected contact maps cover the facade and hearth. Sampling
  // them on the distant wall would imprint the gaps in the grate.
  if (style.w < .5 && z > -.54) {
    vec3 stud = world/.074;
    float u = (stud.x+24.)/48.;
    float shade = .0;
    if (n.z > .0) {
      vec2 front = textureLod(toyContact,vec2(u,(stud.y+4.)/32.),0.).rg;
      float gap = abs(front.y*(255./7.)-12.-stud.z);
      shade += (1.-front.x)*(1.-smoothstep(.12,.8,gap))*n.z;
    }
    if (n.y > .0) {
      vec2 top = textureLod(toyContact,vec2(u,(stud.z+12.)/32.),0.).ba;
      float gap = abs(top.y*(255./7.)-12.-stud.y);
      shade += (1.-top.x)*(1.-smoothstep(.12,.8,gap))*n.y;
    }
    ao *= 1.-shade*.88;
  }
  vec3 color = (base+shine)*ao;
  // The grate and shelf reflect thin strips of the brighter room.
  float glint = smoothstep(.62,.78,abs(mirror.x))*(1.-smoothstep(.78,.89,abs(mirror.x)));
  if (max(dye.r,max(dye.g,dye.b)) < .15 && style.z != 3.) color += ((tile ? .116 : .145)*glint+.14*stripe+.085*rim)*vec3(.98,.99,1.)*ao;
  if (!tile && style.z == 3.) color = base + vec3(1.,.98,.94)*(.73*left+.16*stripe+.23*rim);
  color *= tile ? vec3(1.,.94,.89) : vec3(.96,.87,.80);
  if (!tile && style.x == 7.) {
    color *= .85+.40*smoothstep(-.46,.56,n.y);
    if (style.w > .5) {
      float hot = smoothstep(.44,.98,firing.x);
      float coal = smoothstep(.67,1.,firing.y);
      float edge = max(halfSize.y-abs(local.y),1.-radial);
      float lip = exp2(-edge*25.)+.32*exp2(-edge*6.);
      // Heat pools at the two faces about to part. Once exposed,
      // the sockets cool more slowly than the thin lip.
      float join = halfSize.y-sign(firing.z)*local.y;
      float ember = abs(firing.z)*exp2(-join*8.)*(.3+.7*radial);
      float glow = hot*((.11+.92*coal)*(lip+.092*coal)+1.09*ember);
      color += glow*vec3(1.27,.076+.274*glow,.014*glow);
    }
  }
  surface(color,vec4(albedo*ao*vec3(.95,.86,.79),0.),n,ao*(1.-.29*oil),mirror,rim);
}`

// Framing crops a fixed perspective. Store the projected extents once.
// Rotated ornaments and studs fit inside the sphere of their local box.
// Keep deformed arches and moving logs in every view.
function bounds(pieces) {
  const projected = new Float32Array(pieces.length/4)
  for (let i=0; i<pieces.length; i+=16) {
    const j = i/4, kind = pieces[i+15]
    if (pieces[i+3] || kind === 2) {
      projected[j] = projected[j+2] = -Infinity
      projected[j+1] = projected[j+3] = Infinity
      continue
    }
    const x = unit*pieces[i], y = unit*pieces[i+1]-.5, z = unit*pieces[i+2]
    let w = pieces[i+4]*unit, h = pieces[i+5]*unit, d = pieces[i+6]*unit
    if (kind !== 0 || pieces[i+12] >= 8) w = h = d = Math.hypot(w,h,d)
    const front = 1-(z+d)/3.1, back = 1-(z-d)/3.1
    projected[j] = (x-w)/(x < w ? front : back)
    projected[j+1] = (x+w)/(x > -w ? front : back)
    projected[j+2] = .5+(y-h)/(y < h ? front : back)
    projected[j+3] = .5+(y+h)/(y > -h ? front : back)
  }
  return projected
}

function upload(gl,round,instances) {
  const {vertices,indices,mirror} = shape(round)
  // Pack reflected pieces first. The mirror can then skip all the
  // high masonry without sending any of those vertices to the GPU.
  const visible = [], high = []
  for (let i=0; i<instances.length; i+=16) {
    const list = instances[i+13] ? visible : high
    list.push(...instances.slice(i,i+16))
  }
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
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER,new Uint16Array(indices.concat(mirror)),gl.STATIC_DRAW)
  gl.bindBuffer(gl.ARRAY_BUFFER,data)
  const all = new Float32Array(visible.concat(high)), list = new Float32Array(all.length)
  const box = bounds(all)
  gl.bufferData(gl.ARRAY_BUFFER,all,gl.DYNAMIC_DRAW)
  for (let i = 0; i < 4; i++) {
    gl.enableVertexAttribArray(i+2)
    gl.vertexAttribPointer(i+2,4,gl.FLOAT,false,64,i*16)
    gl.vertexAttribDivisor(i+2,1)
  }
  gl.bindVertexArray(null)
  return {vao,tile:round === 0 || round === 2, count:indices.length,proxy:mirror.length,
    mirror:visible.length/16,instances:instances.length/16,
    frame(lens,wholeMirror) {
      const [w,h,x,y] = lens
      // Keep the extra pixels sampled by the blurred floor reflection.
      let n=0, m=0
      for (let i=0; i<all.length; i+=16) {
        const j = i/4
        const mirrored = all[i+13] && y < .076
        if ((!wholeMirror || !mirrored) && (box[j+1] < x-.015 || box[j] > x+w+.015)) continue
        if (!mirrored && (box[j+3] < y-.002 || box[j+2] > y+h+.002)) continue
        for (let k=0; k<16; k++) list[n++] = all[i+k]
        if (mirrored) m++
      }
      this.instances = n/16
      this.mirror = m
      gl.bindBuffer(gl.ARRAY_BUFFER,data)
      if (n) gl.bufferSubData(gl.ARRAY_BUFFER,0,list,0,n)
    },
    release() {
      gl.deleteVertexArray(vao)
      for (const b of [mesh,elements,data]) gl.deleteBuffer(b)
    }
  }
}

export class ToyHearth {
  constructor(gl,program,target,design) {
    // Tile faces cover most of the frame. Specialize their shaders so
    // they never carry the thermal, glass or moving-log calculations.
    const material = tile => {
      const define = 'const bool tile = ' + tile + ';\n'
      return program(gl,'const bool casting = false;\n'+define+vertex,define+fragment)
    }
    this.cast = program(gl,'const bool casting = true, tile = true;\n'+vertex,'void main() {}')
    this.occluders = gl.createTexture()
    gl.activeTexture(gl.TEXTURE2)
    const type = gl.TEXTURE_2D_ARRAY
    gl.bindTexture(type,this.occluders)
    gl.texStorage3D(type,1,gl.DEPTH_COMPONENT16,1280,960,2)
    gl.texParameteri(type,gl.TEXTURE_MAG_FILTER,gl.LINEAR)
    gl.texParameteri(type,gl.TEXTURE_MIN_FILTER,gl.LINEAR)
    gl.texParameteri(type,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE)
    gl.texParameteri(type,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE)
    gl.texParameteri(type,gl.TEXTURE_COMPARE_MODE,gl.COMPARE_REF_TO_TEXTURE)
    this.pass = material(false)
    this.tiles = material(true)
    this.pile = blockPile
    this.supports = new BlockSupports()
    this.jointHeat = new Float32Array(blockPile.length)
    this.sources = [1.95,1.95,1.31,1.31,1.48,1.31,1.31]
    this.relight = program(gl,screenVertex,lightStatic)
    // The brick rooms use these same texture units for their surfaces.
    this.units = [5,12,14]
    gl.useProgram(this.relight.handle)
    gl.uniform1i(this.relight.stillColor,this.units[0])
    gl.uniform1i(this.relight.stillPaint,this.units[1])
    gl.uniform1i(this.relight.stillNormal,this.units[2])
    this.allocate = target
    this.layers = [[],[]]
    this.gl = gl
    this.lens = new Float32Array(4)
    this.contact = gl.createTexture()
    gl.activeTexture(gl.TEXTURE21)
    gl.bindTexture(gl.TEXTURE_2D,this.contact)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE)
    this.build(design)
    // Unit 19 holds the gas volume on its independent 3D binding.
    // Blocks only samples the 2D target. Keep unit 24 for flame motion.
    gl.activeTexture(gl.TEXTURE19)
    this.reflection = target(gl,768,96,true)
    gl.activeTexture(gl.TEXTURE0)
  }

  build(design = 'lodge') {
    const gl = this.gl
    this.design = design
    this.castShadows = true
    this.mirrorStill = 0
    this.lens.fill(NaN)
    if (this.parts) {
      for (const part of this.parts) part.release()
      this.moving.release()
    }
    const pieces = model(design)
    // Draw projecting pieces first so depth rejects hidden wall and floor pixels.
    const boxes = []
    for (let i=0; i<pieces[0].length; i+=16) boxes.push(pieces[0].slice(i,i+16))
    pieces[0] = boxes.sort((a,b)=>b[2]-a[2]).flat()
    const logs = [], rounds = []
    for (let i=0; i<pieces[1].length; i+=16) {
      const list = pieces[1][i+3] ? logs : rounds
      list.push(...pieces[1].slice(i,i+16))
    }
    this.moving = upload(gl,1,logs)
    pieces[1] = rounds
    const parts = pieces.map((list,i)=>upload(gl,i,list))
    this.parts = [parts[1],parts[3],parts[2],parts[0],parts[4]]
    gl.activeTexture(gl.TEXTURE21)
    gl.bindTexture(gl.TEXTURE_2D,this.contact)
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,false)
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,width,height,0,gl.RGBA,gl.UNSIGNED_BYTE,contacts(pieces))
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL,true)
    gl.activeTexture(gl.TEXTURE0)
  }

  shadows(renderer) {
    const {gl,cast} = this
    const fb = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER,fb)
    gl.drawBuffers([gl.NONE])
    gl.readBuffer(gl.NONE)
    gl.viewport(0,0,1280,960)
    gl.enable(gl.DEPTH_TEST)
    gl.useProgram(cast.handle)
    for (let i=0; i<2; i++) {
      gl.framebufferTextureLayer(gl.FRAMEBUFFER,gl.DEPTH_ATTACHMENT,this.occluders,0,i)
      gl.clear(gl.DEPTH_BUFFER_BIT)
      gl.uniform1i(cast.fillView,i)
      for (const part of this.parts) if (part !== this.parts[4]) this.drawPart(part,false)
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER,renderer.surface.fb)
    gl.viewport(0,0,renderer.surface.width,renderer.surface.height)
    gl.deleteFramebuffer(fb)
    this.castShadows = false
  }

  draw(renderer) {
    const {gl,pass,reflection} = this
    const design = renderer.settings?.design ?? 'lodge'
    if (design !== this.design) this.build(design)
    if (this.castShadows) this.shadows(renderer)
    const lens = renderer.lens
    if (renderer.surface !== this.surface) {
      // Changing coverage samples only invalidates the visible capture.
      // Refill the existing textures and leave the fixed mirror alone.
      if (this.surface && this.surface.width === renderer.surface.width && this.surface.height === renderer.surface.height) {
        this.still = 0
      } else this.releaseLayers()
      this.surface = renderer.surface
      this.direct = this.surface.width*this.surface.height > 4194304
      this.lowMemory = false
    }
    // The virtual camera under the floor is fixed. Capture its full
    // strip once, then relight it through every change of framing.
    const mirror = lens[3] < .076
    for (let j=0;j<4;j++) {
      if (lens[j] === this.lens[j]) continue
      this.still = 0
      this.lens.set(lens)
      for (const part of this.parts) part.frame(lens,this.mirrorStill < 5)
      break
    }
    if (mirror && !this.lowMemory && this.mirrorStill < 6) this.mirrorStill++
    // Keep drawing directly through a pan or zoom. Once the camera rests,
    // capture one layer per frame, using the same MSAA as the visible mesh.
    // In a tight crop the logs fill the screen and the few remaining parts
    // are cheaper to draw than a full-screen light pass.
    if (!this.direct && lens[0]*lens[1] > .91 && this.still < 6) this.still++
    gl.enable(gl.DEPTH_TEST)
    gl.enable(gl.CULL_FACE)
    if (this.still < 6 || (mirror && this.mirrorStill < 6)) renderer.use(this.tiles)
    renderer.use(pass)
    gl.uniform4fv(pass.logs,renderer.sections.data)
    gl.uniform1fv(pass.jointHeat,this.jointHeat)
    // A point on the floor at the rear wall projects to y = .0759.
    // Once that is cropped away there is no floor reflection to draw.
    if (mirror) {
      gl.cullFace(gl.FRONT)
      gl.bindFramebuffer(gl.FRAMEBUFFER,reflection.fb)
      gl.viewport(0,0,reflection.width,reflection.height)
      this.lit(renderer,true)
      gl.cullFace(gl.BACK)
      gl.viewport(0,0,renderer.surface.width,renderer.surface.height)
      gl.bindFramebuffer(gl.FRAMEBUFFER,renderer.surface.fb)
    }
    this.lit(renderer,false)
    gl.bindVertexArray(null)
    gl.disable(gl.CULL_FACE)
    gl.disable(gl.DEPTH_TEST)
  }

  lit(renderer,reflected) {
    const {gl,pass,relight,moving,units} = this
    const dst = reflected ? this.reflection : renderer.surface
    const {width,height} = dst
    const cache = this.layers[Number(reflected)]
    let age = reflected ? this.mirrorStill : this.still
    if (age >= 3 && age <= 5) {
      const index = age-3
      if (!cache[index]) {
        gl.activeTexture(gl.TEXTURE5)
        try {
          cache[index] = this.allocate(gl,width,height,false,gl.RGBA8)
        } catch {
          this.releaseLayers()
          this.lowMemory = this.direct = true
          age = 0
        }
        gl.activeTexture(gl.TEXTURE0)
        gl.bindFramebuffer(gl.FRAMEBUFFER,dst.fb)
      }
      if (cache[index]) {
        gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT)
        this.drawPieces(reflected,index+1)
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER,cache[index].fb)
        gl.blitFramebuffer(0,0,width,height,0,0,width,height,gl.COLOR_BUFFER_BIT,gl.NEAREST)
        gl.bindFramebuffer(gl.FRAMEBUFFER,dst.fb)
      }
    }

    gl.clear(gl.COLOR_BUFFER_BIT|gl.DEPTH_BUFFER_BIT)
    if (age >= 5) {
      for (let i=0; i<3; i++) {
        gl.activeTexture(gl.TEXTURE0+units[i])
        gl.bindTexture(gl.TEXTURE_2D,cache[i].tex)
      }
      gl.activeTexture(gl.TEXTURE0)
      renderer.use(relight)
      gl.uniform1i(relight.reflected,reflected)
      gl.uniform1i(relight.floorMirror,reflected ? 0 : 19)
      gl.bindVertexArray(null)
      if (reflected) gl.cullFace(gl.BACK)
      gl.drawArrays(gl.TRIANGLES,0,3)
      if (reflected) gl.cullFace(gl.FRONT)
    }

    // Logs still move, split, cast contact shadows and darken independently.
    gl.useProgram(pass.handle)
    gl.uniform1i(pass.reflected,reflected)
    gl.uniform1i(pass.layer,0)
    gl.uniform1i(pass.floorMirror,reflected ? 0 : 19)
    this.drawPart(moving,reflected)
    if (age < 5) this.drawPieces(reflected,0)
  }

  drawPart(part,reflected) {
    const gl = this.gl
    gl.bindVertexArray(part.vao)
    const proxy = reflected && part.proxy
    gl.drawElementsInstanced(gl.TRIANGLES,proxy || part.count,gl.UNSIGNED_SHORT,
      proxy ? 2*part.count : 0,reflected ? part.mirror : part.instances)
  }

  drawPieces(reflected,layer) {
    const {gl} = this
    let active
    for (const part of this.parts) {
      if (!part.instances || (reflected && !part.mirror)) continue
      const pass = part.tile ? this.tiles : this.pass
      if (active !== pass) {
        active = pass
        gl.useProgram(pass.handle)
        gl.uniform1i(pass.reflected,reflected)
        gl.uniform1i(pass.layer,layer)
        gl.uniform1i(pass.floorMirror,reflected ? 0 : 19)
      }
      if (part === this.parts[4]) {
        // Preserve the nearest surface depth in alpha for the gas pass.
        gl.enable(gl.BLEND)
        gl.blendColor(0,0,0,.72)
        gl.blendFuncSeparate(gl.CONSTANT_ALPHA,gl.ONE_MINUS_CONSTANT_ALPHA,gl.ONE,gl.ZERO)
      }
      this.drawPart(part,reflected)
    }
    gl.disable(gl.BLEND)
  }

  releaseLayers() {
    this.still = this.mirrorStill = 0
    this.lens.fill(NaN)
    for (const cache of this.layers) {
      for (const layer of cache) layer.release()
      cache.length = 0
    }
  }

  release() {
    this.releaseLayers()
    this.moving.release()
    this.gl.deleteProgram(this.relight.handle)
    this.reflection.release()
    for (const part of this.parts) part.release()
    this.gl.deleteTexture(this.contact)
    this.gl.deleteTexture(this.occluders)
    this.gl.deleteProgram(this.cast.handle)
    this.gl.deleteProgram(this.pass.handle)
    this.gl.deleteProgram(this.tiles.handle)
  }
}
