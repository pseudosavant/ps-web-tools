// Coordinates are in hearth heights, with the eye looking down -Z.
// Each billet has two supports, a radius, and an optical layer for the flames.
export const pile = [
  [-.53, .286,-.18,  .16, .282,-.081, .099, 1],
  [-.09, .305,-.307, .55, .302,-.275, .110, 1],
  [-.16, .264, .292, .304,.35, -.012, .070, 1],
  [-.471,.261, .217, .088,.482, .016, .091, 2],
  [-.083,.61,  .135, .437,.257, .287, .090, 2],
  [-.43, .395,-.058, .12, .548,-.060, .076, 2],
  [-.16, .635, .306, .44, .460, .284, .068, 2]
]

const railPitch = .158
export const separated = .57
const up = Float32Array.from({length:15}, (_,j) => Math.sin(2*Math.PI*j/15))
const side = Float32Array.from({length:15}, (_,j) => Math.cos(2*Math.PI*j/15))

// Find the highest support under each point along the axis. Both the
// height and tilt change as the fuel shrinks and individual pieces break.
export class Supports {
  constructor() {
    this.heights = new Float32Array(21)
    this.contacts = new Int8Array(this.heights.length)
    this.landings = []
    this.rises = new Float32Array(pile.length*2)
    this.floor = new Float32Array(this.heights.length)
  }

  setWood(profiles,axes,piece,char) {
    this.profiles = profiles
    this.axes = axes
    this.piece = piece
    // Approximate mean loss of material from the barkRadius shader.
    const worn = Math.max(0,Math.min(1,(char-.72)/.28))
    this.cover = 1.024 - .099*char*char - .068*worn*worn*(3-2*worn)
  }

  // Use the same cross section as the gas outlets. Project it onto
  // the vertical after the piece rolls. The two split faces give
  // different heights above and below the axis.
  bearing(a,count) {
    const id = this.piece
    const second = a === this.axes[id+pile.length]
    const cut = fractureU[id]
    const mid = second ? (.5+.5*cut) : a === this.axes[id] ? .5*cut : .5
    const x = Math.round(47*mid)
    const sin = Math.sin(a[7]), cos = Math.cos(a[7])
    let rise = 0, fall = 0
    for (let j = 0; j < up.length; j++) {
      const k = 2*((id*16+j)*48+x)
      const r = (this.profiles[k-4]+2*this.profiles[k]+this.profiles[k+4])/(4*204)
      const y = r*(cos*up[j]+sin*side[j])
      rise = Math.max(rise,y)
      fall = Math.max(fall,-y)
    }
    const radius = a[3]*this.cover
    this.rises[count + Number(second)] = radius*rise
    return radius*fall
  }

  profile(a, beneath, count) {
    const h = this.heights
    const steps = h.length - 1
    const foot = this.profiles ? this.bearing(a,count) : a[3] * .87
    // Let short pieces settle between the iron rails. The rear
    // crossbar and the coal bed limit the distance they can drop.
    const floor = .191 + foot * .966
    const left = Math.min(a[0],a[4]), right = Math.max(a[0],a[4])
    const back = Math.min(a[2],a[6]), front = Math.max(a[2],a[6])
    for (let j = 0; j <= steps; j++) {
      const u = j / steps
      const x = a[0] + (a[4]-a[0])*u
      const z = a[2] + (a[6]-a[2])*u
      this.contacts[j] = -1
      if (this.onCoals) {
        h[j] = this.floor[j] = bedHeight(x,z) + .012 + foot * .966
        continue
      }
      const rail = Math.min(3, Math.max(-3, Math.round(x/railPitch))) * railPitch
      const d = Math.max(0, Math.abs(x-rail) - .011)
      const cross = Math.max(0, Math.abs(z+.26) - .013)
      const r = foot + .009
      const dip = Math.min(.039,.47*d*d/r,.008+.47*cross*cross/r)
      h[j] = this.floor[j] = floor - dip
    }
    for (let i = 0; i < count; i++) {
      const b = beneath[i]
      const radius = this.profiles ? .94 * (foot + this.rises[i]) : .91 * (a[3] + b[3])
      // Short fragments often miss one another entirely. Reject the
      // pair before walking all 21 possible points of contact.
      if (Math.max(b[0],b[4])+radius<left || Math.min(b[0],b[4])-radius>right ||
          Math.max(b[2],b[6])+radius<back || Math.min(b[2],b[6])-radius>front) continue
      const dx = b[4] - b[0], dz = b[6] - b[2]
      const length2 = dx * dx + dz * dz
      const inv = 1/length2
      for (let j = 0; j <= steps; j++) {
        const u = j / steps
        const x = a[0] - b[0] + (a[4] - a[0]) * u
        const z = a[2] - b[2] + (a[6] - a[2]) * u
        // A sawn end supports less overhang than a rounded capsule.
        const along = x * dx + z * dz
        const v = Math.max(0, Math.min(1, along * inv))
        const overhang = along - v * length2
        const clearance = radius * radius - (x - v * dx) ** 2 - (z - v * dz) ** 2
          - .57*overhang*overhang*inv
        if (clearance <= 0) continue
        const y = b[1] + (b[5] - b[1]) * v + Math.sqrt(clearance)
        // Ease the final contact instead of popping when the last sliver of
        // a charred support disintegrates.
        const load = Math.min(1, clearance * 480, b[3] * 35)
        const support = this.floor[j]
        const height = support + (y - support) * load
        if (height > h[j]) {
          h[j] = height
          this.contacts[j] = i
        }
      }
    }

    // A long log balanced near one end needs room to tip onto a second
    // support. Limit the angle by its span, even after a fracture.
    if (!count) return .04
    return Math.max(.04, Math.min(.35, .55*Math.hypot(a[4]-a[0],a[6]-a[2])))
  }

  fit(a, beneath, count, tilt, loose = false) {
    const swing = this.profile(a,beneath,count)
    const h = this.heights
    const steps = h.length - 1
    // Minimize the center height with a small bias toward the original
    // angle of the split. The highest contact gives the direction of torque.
    let lo = Math.min(-swing,tilt*1.1), hi = Math.max(swing,tilt*1.1)
    let pivot = 0
    for (let n = 0; n < 10; n++) {
      const slope = (lo + hi) * .5
      let y = -Infinity
      for (let j = 0; j <= steps; j++) {
        const height = h[j] - slope * (j / steps)
        if (height > y) { y = height; pivot = j / steps }
      }
      if (.5 - pivot + (loose ? .065 : .85) * (slope - tilt) > 0) hi = slope
      else lo = slope
      a[1] = y
      a[5] = y + slope
    }
    this.pivot = pivot
  }

  // A new billet can roll into a gap or turn across two supports. Search
  // once at release, before aiming the throw. Refit the chosen footprint
  // to the changing pile every frame like the starting wood.
  landing(a,beneath,count,tilt,log) {
    // The same billet can be viewed on a grate or in the stone ring.
    const id = this.piece + (this.onCoals ? pile.length : 0)
    let rest = this.landings[id]
    if (!rest || rest.order !== log.order || rest.log !== log) {
      const trial = a.slice()
      const h = this.heights, steps = h.length-1
      let best = Infinity
      rest = this.landings[id] = {order:log.order,log,x:0,z:0,angle:0}
      // Sample a disk around the intended throw. Keep the ends inside
      // the stone ring outdoors or between the fireback and grate bars.
      const samples = this.onCoals ? 96 : 192
      for (let i=0;i<=samples;i++) {
        const radius = .026*Math.sqrt(i)
        const angle = i ? .55*Math.sin(i*1.78+log.seed*9) : 0
        const x = radius*Math.cos(i*2.4), z = radius*Math.sin(i*2.4)
        turnLog(trial,a,x,z,angle)
        if (this.onCoals) {
          if (ringEdge(trial,0)>1 || ringEdge(trial,4)>1) continue
        } else if (Math.max(Math.abs(trial[0]),Math.abs(trial[4])) > .54 ||
          Math.max(Math.abs(trial[2]),Math.abs(trial[6])) > .303) continue
        this.fit(trial,beneath,count,tilt,true)
        let first = steps, last = 0
        const slope = trial[5]-trial[1]
        for (let j=0;j<=steps;j++) {
          if (trial[1]+slope*j/steps-h[j] > .009) continue
          first = Math.min(first,j)
          last = j
        }
        // Favor a wide base straddling the center of mass. A single
        // round bearer is liable to roll even at the exact midpoint.
        const span = Math.min(steps/2-first,last-steps/2)/steps
        let perch = this.contacts[first]>=0 && this.contacts[first]===this.contacts[last]
        if (!this.onCoals && !perch && this.contacts[first]>=0 && this.contacts[last]>=0) {
          // A long nearly parallel contact can lift the second end
          // clear as the previous log finishes rocking. Prefer crossings.
          const dx = trial[4]-trial[0], dz = trial[6]-trial[2]
          for (let k=0;k<2;k++) {
            const support = beneath[this.contacts[k ? last : first]]
            const sx = support[4]-support[0], sz = support[6]-support[2]
            if (Math.abs(sx*dz-sz*dx)<.19*Math.abs(sx*dx+sz*dz)) perch = true
          }
        }
        const high = this.onCoals ? 0 : Math.max(0,Math.max(trial[1],trial[5])+a[3]-.77)
        const cost = .5*(trial[1]+trial[5]) + .21*radius + .055*Math.abs(angle) + 3*high
          + .21*Math.abs(slope) + 1.6*Math.max(0,.18-span) + (perch ? .16 : 0)
        if (cost < best) {
          best = cost
          rest.x = x
          rest.z = z
          rest.angle = angle
        }
      }
    }
    turnLog(a,a,rest.x,rest.z,rest.angle)
    if (log.settle>=separated) return
    const elapsed = Math.max(0,log.age-log.flight)
    const rock = Math.max(0,1-elapsed/.38)**2
    this.fit(a,beneath,count,tilt,true)
    if (rock) {
      // Tip about first contact at constant length. Pitch changes the
      // footprint, so check again for a neighboring piece in the way.
      const rise = a[5]-a[1]
      const slope = rise+rock*Math.max(-.092,Math.min(.092,tilt-rise))
      const dx = a[4]-a[0], dz = a[6]-a[2]
      const trim = .5*(1-Math.sqrt(1+(rise*rise-slope*slope)/(dx*dx+dz*dz)))
      trimEnds(a,trim)
      a[7] += .18*Math.sin(47*log.seed)*rock
      this.profile(a,beneath,count)
      const steps = this.heights.length-1
      let y = -Infinity
      for (let j=0;j<=steps;j++) {
        const height = this.heights[j]-slope*j/steps
        if (height > y) { y = height; this.pivot = j/steps }
      }
      a[1] = y
      a[5] = y+slope
    }
  }
}

function ringEdge(a,k) {
  return (a[k]/.588)**2+(a[k+2]/.444)**2
}

export function turnLog(out,a,x,z,angle) {
  const c = Math.cos(angle), s = Math.sin(angle)
  const u = .5*(a[4]-a[0]), v = .5*(a[6]-a[2])
  x += .5*(a[0]+a[4])
  z += .5*(a[2]+a[6])
  out[0] = x-c*u+s*v
  out[2] = z-s*u-c*v
  out[4] = x+c*u-s*v
  out[6] = z+s*u+c*v
}

// Start with the fitted resting pose and move the whole billet from the
// viewer's side. Work in world space so zooming never changes the throw.
export function tossLog(a, log, pivot) {
  const elapsed = log.age-log.flight
  if (!log.flight) return
  const t = Math.min(1,log.age/log.flight), q = 1-t
  const dx = a[4]-a[0], dy = a[5]-a[1], dz = a[6]-a[2]
  const span = Math.hypot(dx,dz)
  const length = Math.hypot(span,dy)
  const x = .5*(a[0]+a[4]), y = .5*(a[1]+a[5]), z = .5*(a[2]+a[6])
  // Vary the grip, release angle and spin without consuming random
  // numbers per frame. A longer throw starts a little nearer the eye.
  const grip = Math.sin(51*log.seed)
  const swing = Math.cos(83*log.seed)
  const spin = 1.13+.52*Math.sin(27*log.seed)
  const pace = Math.max(-1,Math.min(1,(log.flight-.76)*25))
  // For an off-center target, throw across the opening from the other
  // side. This keeps the sideways velocity constant until impact.
  const side = Math.abs(x) > .18 ? -Math.sign(x) : log.seed < .5 ? -1 : 1
  const yaw = Math.atan2(dz,dx)*t + side*(1.25+.18*swing)*q
  // A shallow ballistic arc above the grate. Leave headroom for the
  // lintel on a full pile. The trailing end starts closest to the eye.
  const apex = Math.max(y+.018,.65+.012*pace)
  const lift = (Math.sqrt(apex+.32) + Math.sqrt(apex-y))**2
  const px = x*t + side*(.54+.075*swing-.71*Math.max(0,side*x))*q
  // A little extra lift before release clears the near edge of the pile.
  const py = y*t - .32*q + (lift+(.68+.12*grip)*q*q)*t*q
  // Let the log level out as it clears the opening. For a low resting
  // position behind other logs, get over the stack before descending.
  const pz = z + (1.42+.042*pace-z)*q*(1-t*t)
  // Differentiate the arc at contact. A deeper landing has more speed
  // to lift the free end. Let the spin slow and reverse during the rock.
  const speed = (lift-y-.32)/log.flight
  const duration = Math.min(.155,.094+.015*speed+.009*grip)
  if (elapsed >= duration) return
  const bounce = Math.max(0,elapsed/duration)
  const rock = 4*bounce*(1-bounce)
  const rise = .05*speed*duration*rock
  const pitch = Math.atan2(dy,span)*t*t*t - side*(.465+.145*grip)*q*q
    + (.5-pivot)*3*rise/length
  const horizontal = .5*length*Math.cos(pitch)
  const ax = horizontal*Math.cos(yaw), az = horizontal*Math.sin(yaw)
  const ay = .5*length*Math.sin(pitch)
  const center = elapsed > 0 ? py + .24*rise + Math.abs(ay-dy*.5) : py
  a[0] = px-ax
  a[1] = center-ay
  a[2] = pz-az
  a[4] = px+ax
  a[5] = center+ay
  a[6] = pz+az
  a[7] += side*spin*(q-duration/(4*log.flight)*rock)
}

function unit([x, y, z]) {
  const inv = 1 / Math.hypot(x, y, z)
  return [x * inv, y * inv, z * inv]
}

function cross(a, b) {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

const rings = 72, sides = 56
const breakRing = index => 24 + (index * 7) % 23
export const fractureU = pile.map((_, index) => breakRing(index) / rings)

// Shrink each charcoal fragment about its own center before finding
// the supports beneath it. The fragment can settle between two rails.
function trimEnds(axis,fraction) {
  const x = (axis[4]-axis[0])*fraction
  const z = (axis[6]-axis[2])*fraction
  axis[0] += x
  axis[2] += z
  axis[4] -= x
  axis[6] -= z
}

// The whole billet keeps a single fuel clock. The two sides of a broken
// billet land independently. Store the second seven axes after the first
// seven so a surface sample keeps its original log number and grain.
export class Sections {
  constructor() {
    this.data = new Float32Array(2 * pile.length * 8)
    this.axes = Array.from({length: pile.length * 2}, (_,i) => this.data.subarray(i*8,i*8+8))
    this.cuts = new Float32Array(pile.length)
    this.beneath = new Array(this.axes.length)
    this.supports = new Supports()
  }

  place(i, beam, tilt, count, settle, resting, length = 1) {
    const left = this.axes[i], right = this.axes[i+pile.length]
    left.set(beam)
    right[3] = 0
    this.cuts[i] = 1
    if (!resting) return count
    if (settle <= .245) {
      this.beneath[count++] = left
      return count
    }
    const f = Math.min(1,(settle-.245)/(separated-.245))
    const split = f*f*(3-2*f)
    const u = this.cuts[i] = fractureU[i]
    const dx = beam[4]-beam[0], dz = beam[6]-beam[2]
    const opening = .105 + .14*settle
    const gap = opening*beam[3]*split / Math.hypot(dx,dz)
    right.set(beam)
    left[4] = beam[0] + dx*(u-gap)
    left[6] = beam[2] + dz*(u-gap)
    right[0] = beam[0] + dx*(u+gap)
    right[2] = beam[2] + dz*(u+gap)
    left[7] -= .17*split
    right[7] += .22*split
    // The broken ends shed some of the original cross section. Fit both
    // before adding either to the support list to avoid stacking siblings.
    left[3] = right[3] = beam[3]*(1-.078*split)
    const y = beam[1] + (beam[5]-beam[1])*u
    if (length < 1) {
      const trim = .5*(1-length)
      trimEnds(left,trim)
      trimEnds(right,trim)
    }
    this.supports.fit(left,this.beneath,count,length*(tilt*u-.034))
    this.supports.fit(right,this.beneath,count,length*(tilt*(1-u)+.034))
    if (split<1) {
      left[1] = beam[1] + (left[1]-beam[1])*split
      left[5] = y + (left[5]-y)*split
      right[1] = y + (right[1]-y)*split
      right[5] = beam[5] + (right[5]-beam[5])*split
    }
    beam[1] = left[1]
    beam[5] = right[5]
    this.beneath[count++] = left
    this.beneath[count++] = right
    return count
  }
}

// Build an irregular split log in local space. A continuous seam along the
// hidden side lets the relief and grain wrap without stretching at the ends.
function billet(index, vertices, indices, part) {
  const cut = breakRing(index)
  const start = vertices.length / 6
  part.start = start
  // Directions of two cleaved faces and the cant of each saw cut. Positive
  // cant exposes part of the end grain to the front of the hearth.
  const [face, turn, left, right] = [
    [1.94, -1.72, -.024, .034],
    [4.26,  1.86,  .032, .016],
    [2.32, -1.98,  .031,-.015],
    [2.63, -1.82,  .067, .009],
    [3.73,  1.75,  .033, .062],
    [ .91,  1.67,  .041,-.022],
    [2.18, -1.76, -.019, .043]
  ][index]
  function grain(j, k) {
    let a = Math.imul(j + 131 * index, 374761393) ^ Math.imul(k + 1, 668265263)
    a = Math.imul(a ^ (a >>> 13), 1274126177)
    return ((a ^ (a >>> 16)) >>> 0) / 4294967296
  }
  function strip(j, x) {
    const k = Math.floor(x), f = x - k
    return grain(j, k) * (1 - f) + grain(j, k + 1) * f
  }
  const rake = [.046 * (grain(2, 40) - .5), .049 * (grain(3, 41) - .5)]
  // Displacement along the grain per unit of local y and z at each end.
  part.planes = [rake[0],left,rake[1],-right]
  const cant = (end, y, z) => rake[end] * y + (end ? -right : left) * z
  const checks = [14 + Math.floor(12 * grain(0, 42)), 29 + Math.floor(13 * grain(1, 42))]
  const extent = [.15 + .18 * grain(4, 43), .1 + .16 * grain(5, 43)]
  const taper = (grain(6, 45) - .5) * .15
  const twist = (grain(7, 45) - .5) * .29
  const span = (a, b) => (vertices[a * 6 + 1] - vertices[b * 6 + 1]) ** 2
    + (vertices[a * 6 + 2] - vertices[b * 6 + 2]) ** 2

  // Two closed pieces meet at a jagged transverse fracture. Duplicate
  // the ring so both halves can move apart when the core gives way.
  for (let i = 0; i <= rings + 1; i++) {
    const u = (i > cut ? i - 1 : i) / rings
    const joint = i === cut || i === cut+1
    const materialU = u + (joint ? (i === cut ? -.0001 : .0001) : 0)
    const end = u < .5 ? 0 : 1
    const distance = Math.abs(u - end)
    const rim = Math.max(0, 1 - distance * 16) ** 2
    const check = Math.max(0, 1 - distance / extent[end])
    const heading = face + twist * (u - .5)
    const size = 1 + taper * (u - .5) + .036 * (strip(57, 3 * u) - .5)
    for (let j = 0; j <= sides; j++) {
      const col = j % sides
      // Cluster vertices at the lips of a narrow drying check. Give it a
      // broken path along the fibres and taper it out into the solid wood.
      const offset = col - checks[end]
      const lip = Math.abs(offset) <= 1
      const drift = lip ? check * (.31 * (strip(58, u * 22) - .5) - .72 * offset) : 0
      const v = (j + drift) / sides
      const theta = 2 * Math.PI * (col + drift) / sides
      const depth = offset === 0 ? check : 0
      const a = theta - heading
      const section = 1 / Math.max(1 / 1.036, Math.cos(a) / .776, Math.cos(a - turn) / .843)
      const bark = Math.max(0, (section - .956) / .08)
      // Long ridges follow the grain. Shorter overlapping plates break away
      // on the bark, leaving the two split faces comparatively smooth.
      const ridge = grain(col, 50) - .5
      const patch = 70 + Math.floor(col / 3)
      const plate = strip(patch, u * (9 + 9 * grain(patch, 56)) + grain(patch, 57))
      const nick = strip(col, u * 35 + 3 * ridge)
      const fibres = .028 * ridge + .021 * (strip(col, 5 * u) - .5)
      const scales = .065 * ridge + .062 * (plate - .5) + .041 * (nick - .5)
        - .24 * Math.max(0, .42 - plate - .24 * nick)
      const chip = grain(col, 51 + end)
      const radius = size * section + fibres + bark * scales
        - rim * (.022 + .066 * chip) - .155 * depth
      const y = radius * Math.sin(theta), z = -radius * Math.cos(theta)
      const rough = rim * (.013 * (chip - .35) + .015 * depth)
      const split = joint ? .013 * (grain(col, 113) - .5) : 0
      const x = u + (1 - u) * cant(0, y, z) + u * cant(1, y, z) + (end ? -rough : rough) + split
      vertices.push(x, y, z, materialU, v, 0)
      if (i && i !== cut + 1 && j) {
        const d = start + i * (sides + 1) + j, b = d - sides - 1
        // Join the nearer lips of a flake instead of giving every ridge
        // the same diagonal crease.
        if (span(b - 1, d) < span(b, d - 1)) indices.push(b - 1, b, d, d, d - 1, b - 1)
        else indices.push(b - 1, b, d - 1, b, d, d - 1)
      }
    }
  }
  for (const [row,cap] of [[0,-1],[rings+1,1],[cut,2],[cut+1,-2]]) {
    // The last two caps stay buried until the billet separates.
    if (cap === 2) part.intact = indices.length - part.offset/2
    const center = vertices.length / 6
    const ring = start + row * (sides + 1)
    const end = Number(cap > 0), joint = Math.abs(cap) === 2
    const materialU = vertices[ring * 6 + 3]
    const u = joint ? fractureU[index] : end
    vertices.push(u, 0, 0, materialU, .5, cap)
    // Inset rings keep the saw cut planar behind the chipped rim. The
    // drying check runs partway into the heartwood as a shallow V.
    for (const r of [.3, .62, .86, 1]) {
      for (let j = 0; j <= sides; j++) {
        const k = 6 * (ring + j)
        const y = vertices[k + 1] * r, z = vertices[k + 2] * r
        const slit = j === checks[end] ? .038 * (r - .3) : 0
        // Match both position and displacement UV at the shared edge.
        const x = r === 1 ? vertices[k] : joint ? u + r*(vertices[k]-u) - .008*cap*(1-r)
          : end + cant(end, y, z) - cap * slit
        const d = vertices.length / 6, b = d - sides - 1
        vertices.push(x, y, z, materialU, vertices[k + 4], cap)
        if (!j) continue
        if (r === .3) {
          if (end) indices.push(center, d - 1, d)
          else indices.push(center, d, d - 1)
        } else if (end) indices.push(b - 1, d - 1, d, d, b, b - 1)
        else indices.push(b - 1, b, d, d, d - 1, b - 1)
      }
    }
  }
  // Match the painted checks to the centers of the two V-shaped cuts.
  const rimV = (end, row) => vertices[6 * (start + row * (sides+1) + checks[end]) + 4]
  part.checks = new Float32Array([rimV(0,0),rimV(1,rings+1),...extent])
}

// Sample the side mesh in its unrolled material coordinates. The same
// point on the wood stays at the same texel when it rolls or fractures.
export function skinProfiles(vertices,parts,width,height) {
  const data = new Uint8Array(width*height*2)
  const stride = height / pile.length
  for (let n=0; n<pile.length; n++) {
    const {start, checks} = parts[n]
    const cut = breakRing(n)
    function ringRadius(i,v) {
      const row = start + (i > cut ? i+1 : i)*(sides+1)
      let j = Math.min(sides-1,Math.floor(v*sides))
      const y = k => vertices[6*(row+k)+4]
      if (j && y(j)>v) j--
      else if (j+1<sides && y(j+1)<v) j++
      const f = (v-y(j))/(y(j+1)-y(j))
      const k = 6*(row+j)
      return Math.hypot(vertices[k+1]*(1-f) + vertices[k+7]*f,
                        vertices[k+2]*(1-f) + vertices[k+8]*f)
    }
    for (let row=0; row<stride; row++) {
      const v = (row % (stride-1))/(stride-1)
      for (let x=0; x<width; x++) {
        const u = x/(width-1), i = Math.min(rings-1,Math.floor(u*rings))
        const f = u*rings-i
        const r = ringRadius(i,v)*(1-f) + ringRadius(i+1,v)*f
        const end = u < .5 ? 0 : 1
        const lip = Math.max(0,1-Math.abs(v-checks[end])/.069)
        const reach = Math.min(1,Math.max(0,(checks[end+2]-Math.abs(u-end))*13))
        const k = 2*((n*stride+row)*width+x)
        data[k] = Math.round(204*r)
        data[k+1] = Math.round(255*lip*reach)
      }
    }
  }
  return data
}

function grate(vertices, indices) {
  // Wrapping the corners gives the forged bars a narrow firelit bevel.
  const profile = [[-1,-.63],[-.63,-1],[.63,-1],[1,-.63],[1,.63],[.63,1],[-.63,1],[-1,.63]]
  function bar(begin, end, r, thickness = r) {
    const line = end.map((n,i) => n - begin[i])
    const length = Math.hypot(...line)
    const axis = unit(line)
    const up = Math.abs(axis[1]) > .9 ? [1,0,0] : [0,1,0]
    const side = unit(cross(axis, up))
    const top = cross(side, axis)
    const base = vertices.length / 6
    const edge = Math.min(.16,.27*r/length)
    const rows = Math.ceil(length/.029) + 4
    for (let j=0; j<=rows; j++) {
      const bevel = Math.min(j,rows-j)
      const size = bevel === 0 ? .67 : bevel === 1 ? .91 : 1
      const k = bevel < 2 ? (j < 2 ? j*edge*.5 : 1 - bevel*edge*.5)
        : edge + (1-2*edge)*(j-2)/(rows-4)
      const p = begin.map((n,i) => n+k*line[i])
      // Small changes in section and rake catch light on the hammer marks.
      const scale = size*(1 + .029*Math.sin(198*k*length + base))
      for (const [u, v] of profile) {
        const angle = .043*Math.sin(j*.66+base+v)
        const xyz = p.map((n,i) => n + scale*(r*top[i]*(u+angle*v) + thickness*side[i]*(v-u*angle)))
        vertices.push(...xyz, size, scale, k)
      }
      const row = base+j*8
      for (let i = 0; i < 8; i++) {
        const a = row + i, b = row + (i + 1) % 8
        if (j) indices.push(a-8,b-8,b, b,a,a-8)
        if (i > 0 && i < 7) {
          if (!j) indices.push(row,b,a)
          else if (j === rows) indices.push(row,a,b)
        }
      }
    }
  }
  grateBars(bar)
  for (let i=-3; i<=3; i++) {
    const x = i*.1585
    bar([x,.172,.405],[x,.172,.413],.0065)
  }
}

export function grateBars(bar) {
  for (let i = -3; i <= 3; i++) {
    const x = i * railPitch
    const y = Math.abs(i) === 3 ? .334 : .292 + .004*Math.sin(3.7*i+.35)
    bar([x, .18, -.31], [x, .18, .375], .0105)
    bar([x, .166, .375], [x * 1.054, y, .418], .0115)
    if (Math.abs(i) === 3) {
      bar([x, .18, .378], [x * 1.04, .094, .405], .016)
      bar([x * 1.04, .090, .386], [x * 1.04, .090, .43], .009, .025)
    }
  }
  bar([-.494, .172, .397], [.494, .172, .397], .0115, .011)
  bar([-.49, .17, -.26], [.49, .17, -.26], .013)
}

export function bedHeight(x,z) {
  const r2 = (x/.609)**2 + ((z-.028)/.405)**2
  // Bank the rear coals against the grate. Keep the leading slope
  // shallow and taper both sides continuously down to the stone.
  if (r2 >= 1) return .081
  const rear = Math.min(1,Math.max(0,(.06-z)*5.9))
  return .081 + .068*(1-r2+rear*(r2-r2**5))
}

// Narrow strips of the bed limit the search to nearby chips at startup.
function bedBand(z) {
  return Math.max(0,Math.min(31,Math.floor(16+32*z)))
}

// Store the contact shade below -1 in the mound's material coordinate.
// Nonnegative values on the loose chips specify heat.
function ashCover(chips,x,z) {
  let cover = 0
  const row = chips[bedBand(z)]
  for (const chip of row) {
    const dx = x-chip.x, dz = z-chip.z
    if (Math.abs(dx)>chip.reach) continue
    const along = (dx*chip.c+dz*chip.s)*chip.long
    const across = (dz*chip.c-dx*chip.s)*chip.short
    cover = Math.max(cover,1.4-along*along-across*across)
  }
  return -1-Math.min(1,cover)
}

// The mound under the grate buries the bases of the loose fragments.
// Give it a ragged edge and real depth to intercept flames near the floor.
function mound(vertices,indices,random,chips) {
  const rings = 44, sides = 174
  const center = vertices.length/6
  vertices.push(0,bedHeight(0,.028),.028,ashCover(chips,0,.028),.5,0)
  for (let i=1; i<=rings; i++) {
    const r = i/rings
    for (let j=0; j<sides; j++) {
      const a = j*2*Math.PI/sides
      const edge = 1 + .019*Math.sin(11*a) + .012*Math.sin(27*a) + .009*Math.sin(41*a)
      const x = .609*r*Math.cos(a)*edge
      const z = .028+.405*r*Math.sin(a)*edge
      vertices.push(x,bedHeight(x,z)+.006*(random()-.5),z,ashCover(chips,x,z),random(),r)
    }
  }
  for (let j=0; j<sides; j++) indices.push(center,center+1+(j+1)%sides,center+1+j)
  // Keep neighboring rings close in the vertex cache.
  for (let startCol=0; startCol<sides; startCol+=6) {
    for (let i=1; i<rings; i++) {
      for (let j=startCol; j<Math.min(sides,startCol+6); j++) {
        const v = center+1+i*sides+j, next = j === sides-1 ? v-sides+1 : v+1
        indices.push(v-sides,next,v, v-sides,next-sides,next)
      }
    }
  }
}

// Shards of clinker break up the bed. The elliptical distribution
// has a glowing, high center and trails off into scattered ash at the sides.
function fragments(vertices, indices) {
  const chips = Array.from({length:32},()=>[])
  let seed = 736
  const random = () => {
    seed = (Math.imul(1664525,seed) + 1013904223) >>> 0
    return seed / 4294967296
  }
  // Most fragments lie on the viewer's side. A row of hotter
  // fragments fills the gaps under the bars at the back.
  const order = []
  const front = 410, backCount = 96
  for (let i = 0; i < front + backCount; i++) {
    const back = i >= front
    const a = random() * 2 * Math.PI
    const r = Math.sqrt(random())
    const x = .552 * Math.cos(a) * r
    const z = back ? -.079 - .248 * Math.abs(Math.sin(a)) * r : .091 + .325 * Math.sin(a) * r
    const y = bedHeight(x,z)
    const size = back ? .013 + .019*random() : .006 + .024 * random() ** 2.4
    // The iron bars limit the height of the largest chips.
    const crown = Math.min(.166-y,size*(.72 + .29*Math.sin(21*x+13*z)**2))
    const shape = .91 + 1.63 * random()
    const spin = 2 * Math.PI * random()
    const heat = (back ? .835 : .45) + random() * .65 - .44 * r * r
    const s = Math.sin(spin), c = Math.cos(spin)
    const v = vertices.length / 6
    const long = size*shape*1.2+.007, short = size*1.25+.007
    const reach = 1.2*Math.max(long,short)
    const chip = {x,z,c,s,reach,long:1/long,short:1/short}
    for (let j=bedBand(z-reach); j<=bedBand(z+reach); j++) chips[j].push(chip)
    for (let row = 0; row < 3; row++) {
      for (let j = 0; j < 7; j++) {
        const t = j * (Math.PI * 2 / 7) + .22 * row
        const radius = size * (.67 + .55 * random()) * (row === 2 ? .63 : row ? .93 : 1)
        const dx = Math.cos(t) * radius * shape, dz = Math.sin(t) * radius
        const slope = row === 0 ? 1 : row === 1 ? .95 : .53
        const level = (row-1)*.65 + random() * .37 - .12
        vertices.push(x + c*dx - s*dz, Math.max(.080,y + (level < 0 ? size : crown)*level),
          z + s*dx + c*dz, heat, slope*Math.cos(t+spin), slope*Math.sin(t+spin))
      }
    }
    vertices.push(x+.24*c*size, y + crown, z+.24*s*size, heat, 0, 0)
    order.push({v,z})
  }

  // Submit the closest fragments first so the depth buffer rejects
  // covered chips before shading them. Draw the mound underneath last.
  order.sort((a,b) => b.z-a.z)
  for (const {v} of order) {
    for (let row=0; row<3; row++) {
      for (let j=0; j<7; j++) {
        const k = v + row*7 + j, next = v + row*7 + (j + 1) % 7
        if (row === 2) indices.push(k,v+21,next)
        else indices.push(k, k+7, next, k+7, next+7, next)
      }
    }
  }
  mound(vertices,indices,random,chips)
  // Small, dark chips at the foot of the mound. Scatter them in
  // groups with bare stone between. Each needs just five triangles.
  for (let i=0; i<42; i++) {
    const x = (random()-.5)*.954
    const z = .028+.405*Math.sqrt(1-(x/.609)**2) + .051*random()**2
    const width = .0018+.0051*random()
    for (let j=0; j<5; j++) {
      const size = width/(1+.42*j)
      const cx = x+.021*j*(random()-.5)
      const cz = z+.013*j*(random()-.5)
      if (cz>.478 || Math.abs(cx)>.513) continue
      const v = vertices.length/6
      const heat = .12*random()
      const angle = 6.28*random()
      for (let k=0; k<5; k++) {
        const a = angle+k*2*Math.PI/5, c = Math.cos(a), s = Math.sin(a)
        const r = size*(.77+.54*random())
        vertices.push(cx+1.31*r*c,.081,cz+r*s,heat,.87*c,.87*s)
        indices.push(v+k,v+5,v+(k+1)%5)
      }
      vertices.push(cx,.081+size*(.43+.55*random()),cz,heat,0,0)
    }
  }
}

export function buildGeometry() {
  const vertices = [], indices = [], parts = []
  for (let i = 0; i < pile.length + 2; i++) {
    const first = indices.length
    const part = {offset:first*2}
    if (i === pile.length + 1) fragments(vertices, indices)
    else if (i === pile.length) grate(vertices, indices)
    else billet(i, vertices, indices, part)
    part.count = indices.length - first
    parts.push(part)
  }
  return { vertices: new Float32Array(vertices), indices: new Uint16Array(indices), parts }
}
