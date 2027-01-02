// All distances share the log simulation's coordinates. The camera is
// at (0, .5, 3.1). Z increases towards the viewer.
import { clearing } from './architecture.js'

export const campPile = [
  [-.49,.23,-.24, .21,.25,-.075,.096],
  [-.16,.25,-.245, .49,.25,-.16,.106],
  [-.25,.24,.26, .29,.25,.18,.076],
  [-.45,.25,.22, .08,.47,-.13,.094],
  [-.15,.56,.06, .42,.25,.255,.092],
  [-.41,.30,-.16, .15,.52,.15,.077],
  [-.25,.58,.23, .42,.38,-.16,.069]
]

const tau = Math.PI*2
const {cos,sin} = Math
const add = (a,b,k=1) => [a[0]+b[0]*k,a[1]+b[1]*k,a[2]+b[2]*k]
const sub = (a,b) => add(a,b,-1)
const cross = (a,b) => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]]
const scale = (v,s) => [v[0]*s,v[1]*s,v[2]*s]
const unit = v => scale(v,1/(Math.hypot(...v)||1))
const up = [0,1,0]
const soil = clearing.ground
const steel = [.29,.31,.32], black = [.092,.097,.103]
const wood = [.67,.46,.27], bark = [.37,.27,.19]

// The shader uses these material numbers for the grain, reflectance,
// transmission and motion of each surface.
export const material = {
  ground:0, granite:1, timber:2, bark:3, metal:4, canvas:5, fly:6,
  foliage:7, cut:8, ceramic:9, rope:10
}

function local(x,z,turn) {
  const c = cos(turn), s = sin(turn)
  return (u,v,w) => [x+c*u+s*w,soil+v,z-s*u+c*w]
}

// Emit one indexed mesh. Only its first section is needed in shadow views.
export function campsite() {
  let seed = 79637
  function rand() {
    seed = (Math.imul(seed,1664525)+1013904223)>>>0
    return seed/4294967296
  }
  const vertices = [], indices = []
  const M = material
  function vertex(point,normal,color,u,v,kind) {
    vertices.push(...point,...normal,...color,u,v,kind)
  }
  function grid(nx,ny,kind,color,sample,wrap=false) {
    const base = vertices.length/12
    const points = []
    for (let j=0;j<=ny;j++) for (let i=0;i<=nx;i++) points.push(sample(i/nx,j/ny))
    for (let j=0;j<=ny;j++) for (let i=0;i<=nx;i++) {
      const k = j*(nx+1)+i
      const du = sub(points[k+(i<nx?1:wrap?1-nx:0)],points[k-(i?1:wrap?1-nx:0)])
      const dv = sub(points[k+(j<ny?nx+1:0)],points[k-(j?nx+1:0)])
      vertex(points[k],unit(cross(du,dv)),color,i/nx,j/ny,kind)
      if (i && j) {
        const a = base+k, b = a-nx-1
        indices.push(b-1,b,a,a,a-1,b-1)
      }
    }
  }

  function tube(a,b,r,color,kind=M.metal,sides=8,end=r,cap=kind) {
    const axis = unit(sub(b,a))
    const x = unit(cross(axis,Math.abs(axis[1])>.94?[0,0,1]:up))
    const y = cross(axis,x)
    const base = vertices.length/12
    for (let i=0;i<=sides;i++) {
      const u = i/sides
      const d = add(scale(x,cos(tau*u)),y,sin(tau*u))
      vertex(add(a,d,r),d,color,u,0,kind)
      vertex(add(b,d,end),d,color,u,1,kind)
      const k = base+2*i
      if (i) indices.push(k-2,k,k+1,k+1,k-1,k-2)
    }
    if (cap < 0) return
    for (let side=0;side<2;side++) {
      const center = vertices.length/12
      const n = side ? axis : scale(axis,-1)
      const p = side ? b : a
      const tint = cap === M.cut ? wood : color
      vertex(p,n,tint,.5,.5,cap)
      for (let i=0;i<=sides;i++) {
        const angle = i*tau/sides
        const u = cos(angle), v = sin(angle)
        vertex(add(p,add(scale(x,u),y,v),side?end:r),n,tint,.5+.5*u,.5+.5*v,cap)
        if (i) indices.push(center,center+i,center+i+1)
      }
    }
  }
  function seam(point,count,r,color,kind=M.rope) {
    let a = point(0)
    for (let i=1;i<=count;i++) {
      const b = point(i/count)
      tube(a,b,r,color,kind,5,r,-1)
      a = b
    }
  }
  function beam(a,b,width,height,color,kind) {
    const n = unit(sub(b,a))
    const x = scale(unit(cross(n,Math.abs(n[1])>.96?[0,0,1]:up)),width*.5)
    const y = scale(unit(cross(n,x)),height*.5)
    const point = (u,v,z) => add(add(z?b:a,x,2*u-1),y,2*v-1)
    for (const side of [0,1]) {
      grid(1,1,kind,color,(u,v)=>point(u,side,v))
      grid(1,1,kind,color,(u,v)=>point(side,u,v))
      grid(1,1,kind,color,(u,v)=>point(u,v,side))
    }
  }

  function stone(x,z,turn,rx,rz,height,small=false) {
    const point = local(x,z,turn)
    const shade = .32+.29*rand()
    const color = [shade,shade*(.83+.14*rand()),shade*(.72+.28*rand())]
    const lean = (rand()-.5)*.42, phase = rand()*tau
    const count = small ? 6 : 19
    const rings = small ? [[.9,-.05],[.71,.75],[.16,1]] :
      [[.86,-.11],[1,.21],[.99,.51],[.83,.83],[.54,.97],[.23,1],[0,1]]
    grid(count,rings.length-1,M.granite,color,(u,v)=>{
      const [r,h] = rings[Math.round(v*(rings.length-1))]
      const a = u*tau
      const shape = 1+.113*sin(3*a+phase)+.074*cos(5*a+phase*3)+.058*sin(7*a+4*v)
      const corner = n => Math.sign(n)*Math.pow(Math.abs(n),.81+.16*sin(phase))
      const dx = r*corner(cos(a))*shape, dz = r*corner(sin(a))*shape
      return point(rx*(dx+lean*v),height*(h+1.24*lean*dx+.107*r*sin(4*a+phase+5*v)),rz*dz)
    },true)
  }
  const count = 17
  for (let i=0;i<count;i++) {
    const a = (i+.14*rand())*tau/count
    const front = Math.max(0,cos(a))
    const x = (.784+.024*rand())*sin(a), z = (.68+.024*rand())*cos(a)
    stone(x,z,a,.127+.047*rand(),.098+.068*rand(),(.149+.13*rand())*(1-.53*front))
  }

  function chair(x,z,turn,cloth) {
    const p = local(x,z,turn)
    // Crossed tubular legs, pivot rivets, slung canvas and hardwood arms.
    for (const side of [-1,1]) {
      const u = side*.355
      for (const dir of [-1,1]) {
        const dx = u+dir*.012
        tube(p(dx,.01,dir*.34),p(dx,.665,-dir*.246),.016,steel)
        tube(p(dx,0,dir*.34),p(dx,.045,dir*.306),.022,black)
      }
      tube(p(u-.044,.39,0),p(u+.044,.39,0),.019,steel)
      tube(p(u,.38,-.254),p(u,1.085,-.46),.015,steel)
      tube(p(u,.66,-.24),p(u,.66,.29),.014,black)
      beam(p(u,.676,-.335),p(u,.659,.329),.083,.026,wood,M.timber)
      tube(p(u,.667,.252),p(u,.675,.252),.008,steel)
      tube(p(u*.83,.435,.31),p(u*.83,.449,-.3),.015,black)
    }
    const back = (u,v) => p(.72*(u-.5),.42+.67*v-.044*sin(u*Math.PI),
      -.24-.214*v-.076*sin(Math.PI*u)*(.3+v)+.013*sin(23*u+v*3))
    const seat = (u,v) => p(.68*(u-.5),.446-.084*sin(Math.PI*u)*(.6+.4*sin(v*3))+.004*sin(27*u+v),.32-.64*v)
    grid(22,9,M.canvas,cloth,back)
    grid(18,6,M.canvas,cloth,seat)
    for (const edge of [0,1]) {
      seam(u=>back(u,edge),10,.011,scale(cloth,.57))
      seam(v=>back(edge,v),4,.014,scale(cloth,.57))
      seam(u=>seat(u,edge),8,.012,scale(cloth,.55))
    }
    if (x<0) {
      // Enamel mug resting on the inside arm, with a rolled rim.
      const enamel = [.67,.75,.74]
      const mug = (u,v,w) => p(.355+u,.675+v,.19+w)
      tube(mug(0,0,0),mug(0,.121,0),.058,enamel,M.ceramic,22,.062,-1)
      tube(mug(0,.112,0),mug(0,.123,0),.066,[.08,.17,.23],M.metal,22,.066,-1)
      tube(mug(0,.092,0),mug(0,.103,0),.061,black,M.ceramic,22)
      seam(u=>mug(0,.065+.04*cos(u*Math.PI),.054+.05*sin(u*Math.PI)),10,.008,enamel,M.ceramic)
    }
  }
  chair(-1.56,-.73,.92,[.17,.49,.42])
  chair(1.76,-.6,-1.02,[.65,.245,.125])

  // A double-wall hiking tent with crossed poles, a guyed fly, door
  // piping and a darker bathtub floor. The fabric transmits lantern light.
  const tent = local(2.04,-4.03,-.91)
  function dome(u,v) {
    const a = tau*u
    const r = cos(1.56*v)*(1-.10*cos(2*a)**2*sin(Math.PI*v))
    const corner = n => Math.sign(n)*Math.pow(Math.abs(n),.69+.31*v)
    return tent(1.36*r*corner(sin(a)),.02+1.33*sin(1.56*v)+.008*sin(16*a+3*v)*r,1.18*r*corner(cos(a)))
  }
  grid(72,24,M.fly,[1,.65,.26],dome,true)
  for (const offset of [.125,.375,.625,.875]) {
    seam(v=>dome(offset,v),24,.012,black)
    const a = dome(offset,.29)
    tube(a,add(tent(0,0,0),sub(dome(offset,0),tent(0,0,0)),1.38),.004,wood,M.rope)
  }
  seam(u=>dome(u,.078),54,.014,black)
  for (let dir of [-1,1]) {
    seam(u=>dome(dir*.093*cos(Math.PI*.5*u),.078+.54*sin(u*Math.PI*.5)),26,.009,[.25,.15,.09])
  }
  tube(tent(0,1.334,0),tent(0,1.385,0),.176,[.18,.24,.2],M.canvas,18,.125)

  // Spare logs and an axe embedded in a chopping block.
  const stack = local(-1.2,.38,.76)
  for (let j=0;j<3;j++) for (let i=0;i<3-j;i++) {
    const x = (i-1+.5*j)*.184
    const y = .083+.147*j
    tube(stack(x,y,-.34),stack(x+.06*(rand()-.5),y,.248+rand()*.21),.093,bark,M.bark,10,.077+.018*rand(),M.cut)
  }
  const block = local(1.17,.54,-.27)
  tube(block(0,-.018,0),block(-.012,.29,0),.187,bark,M.bark,23,.163,M.cut)
  tube(block(.028,.367,0),block(-.323,.585,-.024),.021,wood,M.timber,10,.027)
  // Wedge-shaped blade, with a thicker poll above the handle.
  beam(block(.012,.344,0),block(.067,.429,0),.055,.078,steel,M.metal)
  for (const side of [-1,1]) {
    const wedge = (u,v) => block(.016-.046*v+(u-.5)*(.078+.064*v),
      .36-.091*v-(u-.5)*.042,side*(.027-.024*v))
    grid(1,1,M.metal,[.44,.45,.47],wedge)
    grid(1,1,M.metal,steel,(u,v)=>add(wedge(side>0?1:0,v),[0,0,-2*side*u*(.027-.024*v)]))
  }
  tube(block(-.255,.543,-.02),block(-.339,.595,-.025),.028,[.41,.11,.068],M.canvas,10,.032)
  const casts = indices.length

  // Root flares and fissured trunks.
  function fir(x,z,radius) {
    const theta = rand()*tau
    grid(18,9,M.bark,[.26,.235,.183],(u,v)=>{
      const a = u*tau
      const r = radius*(1-.16*v+.7*Math.exp(-20*v)*(.65+.35*sin(6*a+theta))+.055*sin(9*a+theta))
      return [x+r*cos(a)+v*.22*cos(theta),soil+5.6*v-.025,z+r*sin(a)+v*.22*sin(theta)]
    },true)
    for (let i=0;i<6;i++) {
      const a = theta+i*tau/6
      tube([x,soil+.26,z],[x+radius*2.4*cos(a),soil-.03,z+radius*2.4*sin(a)],.54*radius,bark,M.bark,7,.008,-1)
    }
  }
  for (const tree of [[-2.35,-1.17,.218],[-2.76,-2.4,.127],[-1.49,-3.75,.176],
    [-4.27,-4.13,.29],[4.02,-3.43,.245],[2.54,-1.17,.178],[2.62,-2,.09]]) fir(...tree)

  // A subtly uneven surface, flat beneath the ring and on the mouse path.
  grid(96,56,M.ground,[1,1,1],(u,v)=>{
    const z = 1.95-9.4*v*v
    const x = (u-.5)*(3.5+13*v*v)
    const edge = Math.min(1,Math.max(0,Math.hypot(x,z)-.86))
    const y = soil + edge*(.02*sin(4*x+z)*cos(z*3.1)+.023*(rand()-.5))*Math.min(1,Math.max(0,1.1-z))
    return [x,y,z]
  })
  for (let i=0;i<150;i++) {
    const a = rand()*tau, r = .81+1.55*rand()**2
    const s = .009+.041*rand()**3
    const x = r*cos(a), z = r*sin(a)
    if (z<1.2) stone(x,z,a,s,s*.83,s*.82,true)
  }
  for (let j=0;j<50;j++) {
    const x = rand()*4-2, z = rand()*3-1.8
    if (Math.hypot(x,z)<.9) continue
    tube([x,soil+.006,z],[x+.23*rand()-.1,soil+.007,z+.26*rand()-.13],.006,bark,M.bark,4,.002,-1)
  }

  // Ferns made from paired, tapering leaflets. Flex increases towards
  // the end of a frond, where a small gust is easiest to see.
  for (const [x,z,size] of [[-1.86,-.28,.77],[1.78,-.79,.66],[-1.05,-1.86,.65],
    [2.04,-.12,.63],[-2.1,-1.61,.7],[-.87,-2.94,.71],[.78,-2.52,.51],[-1.35,-3.19,.6]]) {
    for (let j=0;j<9;j++) {
      const a = j*tau/9+rand()*.3
      const extent = size*(.52+.56*rand())
      const p = local(x,z,a)
      const frond = (u,w) => p(w,extent*(1.58*u-1.21*u*u),u*extent*.77)
      const green = [.093+.061*rand(),.215+.123*rand(),.106]
      grid(1,8,M.foliage,green,(s,v)=>frond(v,.004*(s-.5)))
      for (let k=1;k<=11;k++) {
        const u = k/12, width = extent*(.018+.124*sin(Math.PI*u))
        for (const side of [-1,1]) {
          grid(1,1,M.foliage,green,(s,v)=>frond(u+.075*v+s*(.08-.061*v),side*width*v*(1-.83*s)))
        }
      }
    }
  }
  // Loose clumps of grass catch thin highlights around the clearing.
  for (let j=0;j<104;j++) {
    const x = rand()*5.2-2.6, z = rand()*3.8-3.19
    if (Math.hypot(x,z)<1.21 || (z>-.95 && Math.abs(x)<1.69)) continue
    for (let i=0;i<16;i++) {
      const p = local(x+.16*rand(),z+.14*rand(),rand()*tau)
      const h = .052+.2*rand(), lean = .044+.175*rand()
      const green = [.156+.182*rand(),.26+.175*rand(),.093]
      grid(1,2,M.foliage,green,(u,v)=>p(.021*(u-.5)*(1-.95*v),h*v-.012,lean*v*v))
    }
  }
  return {vertices:new Float32Array(vertices), indices:new Uint16Array(indices), casts}
}

// Bound all possible positions of the firelight in camp.js. A triangle
// can only enter a cube face if its farthest extent along that direction
// reaches the nearest possible extent on the other two axes. Compute the
// conservative lists once to avoid transforming the whole camp six times.
export function shadowFaces({vertices,indices,casts}) {
  const faces = Array.from({length:6},()=>[])
  for (let i=0;i<casts;i+=3) {
    const a = 12*indices[i], b = 12*indices[i+1], c = 12*indices[i+2]
    const x0 = Math.min(vertices[a],vertices[b],vertices[c])-.41
    const x1 = Math.max(vertices[a],vertices[b],vertices[c])+.41
    const y0 = Math.min(vertices[a+1],vertices[b+1],vertices[c+1])-.83
    const y1 = Math.max(vertices[a+1],vertices[b+1],vertices[c+1])-.26
    const z0 = Math.min(vertices[a+2],vertices[b+2],vertices[c+2])-.21
    const z1 = Math.max(vertices[a+2],vertices[b+2],vertices[c+2])+.21
    const near = Math.max(.2,x0,-x1,y0,-y1,z0,-z1)
    const reach = [x1,-x0,y1,-y0,z1,-z0]
    for (let j=0;j<6;j++) {
      if (reach[j]>=near) faces[j].push(indices[i],indices[i+1],indices[i+2])
    }
  }
  return faces
}
