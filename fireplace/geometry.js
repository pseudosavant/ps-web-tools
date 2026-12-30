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

// A height profile across the billet finds both the grate and the highest
// wood beneath it. Approximate each split section by its inscribed cylinder.
// The slope is allowed to change as the supporting pieces shrink and break.
export class Supports {
  constructor() {
    this.heights = new Float32Array(21)
  }

  fit(a, beneath, count, tilt) {
    const h = this.heights
    const steps = h.length - 1
    const floor = .191 + a[3] * .87
    h.fill(floor)
    for (let i = 0; i < count; i++) {
      const b = beneath[i]
      const dx = b[4] - b[0], dz = b[6] - b[2]
      const length2 = dx * dx + dz * dz
      const radius = .91 * (a[3] + b[3])
      for (let j = 0; j <= steps; j++) {
        const u = j / steps
        const x = a[0] - b[0] + (a[4] - a[0]) * u
        const z = a[2] - b[2] + (a[6] - a[2]) * u
        const v = Math.max(0, Math.min(1, (x * dx + z * dz) / length2))
        const clearance = radius * radius - (x - v * dx) ** 2 - (z - v * dz) ** 2
        if (clearance <= 0) continue
        const y = b[1] + (b[5] - b[1]) * v + Math.sqrt(clearance)
        // Ease the final contact instead of popping when the last sliver of
        // a charred support disintegrates.
        const load = Math.min(1, clearance * 480, b[3] * 35)
        h[j] = Math.max(h[j],floor + (y - floor) * load)
      }
    }

    // Minimize the center height with a small bias toward the original
    // angle of the split. The highest contact gives the direction of torque.
    let lo = Math.min(-.04, tilt * 1.1), hi = Math.max(.04, tilt * 1.1)
    for (let n = 0; n < 10; n++) {
      const slope = (lo + hi) * .5
      let y = -Infinity, pivot = 0
      for (let j = 0; j <= steps; j++) {
        const height = h[j] - slope * (j / steps)
        if (height > y) { y = height; pivot = j / steps }
      }
      if (.5 - pivot + .85 * (slope - tilt) > 0) hi = slope
      else lo = slope
      a[1] = y
      a[5] = y + slope
    }
  }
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

  place(i, beam, tilt, count, settle, resting) {
    const left = this.axes[i], right = this.axes[i+pile.length]
    left.set(beam)
    right[3] = 0
    this.cuts[i] = 1
    if (!resting) return count
    if (settle <= .245) {
      this.beneath[count++] = left
      return count
    }
    const f = Math.min(1,(settle-.245)/.325)
    const split = f*f*(3-2*f)
    const u = this.cuts[i] = fractureU[i]
    const dx = beam[4]-beam[0], dz = beam[6]-beam[2]
    const gap = (.105 + .14*settle)*beam[3]*split / Math.hypot(dx,dz)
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
    this.supports.fit(left,this.beneath,count,tilt*u-.034)
    this.supports.fit(right,this.beneath,count,tilt*(1-u)+.034)
    left[1] = beam[1] + (left[1]-beam[1])*split
    left[5] = y + (left[5]-y)*split
    right[1] = y + (right[1]-y)*split
    right[5] = beam[5] + (right[5]-beam[5])*split
    beam[1] = left[1]
    beam[5] = right[5]
    this.beneath[count++] = left
    this.beneath[count++] = right
    return count
  }
}

// Build an irregular split log in local space. A continuous seam along the
// hidden side lets the relief and grain wrap without stretching at the ends.
function billet(index, vertices, indices) {
  const cut = breakRing(index)
  const start = vertices.length / 6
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
}

function grate(vertices, indices) {
  // Wrapping the corners gives the forged bars a narrow firelit bevel.
  const profile = [[-1,-.63],[-.63,-1],[.63,-1],[1,-.63],[1,.63],[.63,1],[-.63,1],[-1,.63]]
  function bar(begin, end, r, thickness = r) {
    const axis = unit(end.map((n, i) => n - begin[i]))
    const up = Math.abs(axis[1]) > .9 ? [1,0,0] : [0,1,0]
    const side = unit(cross(axis, up))
    const top = cross(side, axis)
    const base = vertices.length / 6
    for (const p of [begin, end]) {
      for (const [u, v] of profile) {
        const xyz = p.map((n, i) => n + r * top[i] * u + thickness * side[i] * v)
        vertices.push(...xyz, 0, 0, 0)
      }
    }
    for (let i = 0; i < 8; i++) {
      const a = base + i, b = base + (i + 1) % 8
      indices.push(a,b,b+8, b+8,a+8,a)
      if (i > 0 && i < 7) indices.push(base,a,b, base+8,b+8,a+8)
    }
  }
  grateBars(bar)
}

export function grateBars(bar) {
  for (let i = -3; i <= 3; i++) {
    const x = i * .158
    const y = Math.abs(i) === 3 ? .334 : .292
    bar([x, .18, -.31], [x, .18, .375], .0105)
    bar([x, .166, .375], [x * 1.054, y, .418], .0115)
    if (Math.abs(i) === 3) {
      bar([x, .18, .378], [x * 1.04, .094, .405], .016)
      bar([x * 1.04, .095, .386], [x * 1.04, .095, .43], .009, .025)
    }
  }
  bar([-.494, .172, .397], [.494, .172, .397], .0115, .011)
  bar([-.49, .17, -.26], [.49, .17, -.26], .013)
}

// Shards of clinker break up the ground plane. The elliptical distribution
// has a glowing, high center and trails off into scattered ash at the sides.
function fragments(vertices, indices) {
  let seed = 736
  const random = () => {
    seed = (Math.imul(1664525,seed) + 1013904223) >>> 0
    return seed / 4294967296
  }
  for (let i = 0; i < 410; i++) {
    const a = random() * 2 * Math.PI
    const r = Math.sqrt(random())
    const x = .552 * Math.cos(a) * r, z = .091 + .325 * Math.sin(a) * r
    const y = .106 + .052 * (1 - r * r) - .052 * Math.max(0, z)
    const size = .005 + .022 * random() ** 2
    const shape = .85 + 1.32 * random()
    const spin = 2 * Math.PI * random()
    const heat = .45 + random() * .65 - .44 * r * r
    const s = Math.sin(spin), c = Math.cos(spin)
    const v = vertices.length / 6
    for (let row = 0; row < 2; row++) {
      for (let j = 0; j < 7; j++) {
        const t = j * (Math.PI * 2 / 7) + .51 * row
        const radius = size * (.68 + .47 * random()) * (1 - .38 * row)
        const dx = Math.cos(t) * radius * shape, dz = Math.sin(t) * radius
        vertices.push(x + c*dx - s*dz, y + size * (row * .74 + random() * .52 - .63),
          z + s*dx + c*dz, heat, row, random())
        const k = v + j, next = v + (j + 1) % 7
        if (row) indices.push(k+7,next+7,v+14)
        else indices.push(k, k+7, next, k+7, next+7, next)
      }
    }
    vertices.push(x, y + size * .84, z, heat, 1, random())
  }
}

export function buildGeometry() {
  const vertices = [], indices = [], parts = []
  for (let i = 0; i < pile.length + 2; i++) {
    const first = indices.length
    if (i === pile.length + 1) fragments(vertices, indices)
    else if (i === pile.length) grate(vertices, indices)
    else billet(i, vertices, indices)
    parts.push({ count: indices.length - first, offset: first * 2 })
  }
  return { vertices: new Float32Array(vertices), indices: new Uint16Array(indices), parts }
}
