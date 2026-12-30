// Coordinates are in hearth heights, with the eye looking down -Z.
// Each billet has two supports, a radius, and an optical layer for the flames.
export const pile = [
  [-.53, .286,-.18,  .16, .282,-.081, .099, 1],
  [-.09, .305,-.307, .55, .302,-.275, .110, 1],
  [-.18, .264, .215, .39, .290, .071, .078, 1],
  [-.435,.285, .052, .125,.456, .080, .095, 2],
  [-.096,.52,  .192, .496,.272, .268, .095, 2],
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

// Build an irregular split log in local space. A continuous seam along the
// hidden side lets the relief and grain wrap without stretching at the ends.
function billet(index, vertices, indices) {
  const rings = 72, sides = 48
  const start = vertices.length / 6
  const phase = (index + 1) * 14.73
  const {sin, cos, abs, PI} = Math
  const profile = (theta, u) => {
    const a = theta + phase + u * 0.21
    const bulge = 1 + .038 * sin(17 * u + phase) + .026 * sin(23 * u + a * 3)
    const bark = .046 * sin(a * 3) + .036 * cos(6 * a) + .019 * sin(a * 15) + .011 * sin(a * 22 + 8 * u)
    // Split faces interrupted by a strip of bark.
    const bevel = Math.max(1, 1.21 * cos(a), 1.08 * cos(a + 1.92), 1.14 * cos(a - 1.95))
    return (bulge + bark) / bevel
  }
  for (let i = 0; i <= rings; i++) {
    const u = i / rings
    for (let j = 0; j <= sides; j++) {
      const v = j / sides
      const theta = 2 * PI * v
      const edge = abs(u * 2 - 1) ** 20
      const radius = profile(theta, u) * (1 - edge * .075)
      const chip = .008 * sin(5 * theta + phase) + .005 * cos(theta * 19) + .014 * sin(2 * theta + 9 * u)
      const x = u + edge * chip
      const y = radius * sin(theta) + .065 * sin(7 * u + phase)
      const z = -radius * cos(theta) + .05 * cos(6 * u + phase)
      vertices.push(x, y, z, u, v, 0)
      if (i && j) {
        const d = start + i * (sides + 1) + j, b = d - sides - 1
        indices.push(b - 1, b, d, d, d - 1, b - 1)
      }
    }
  }
  for (const end of [0, 1]) {
    const center = vertices.length / 6
    const ring = start + end * rings * (sides + 1)
    const cap = end * 2 - 1
    vertices.push(end, 0, 0, end, .5, cap)
    for (let j = 0; j <= sides; j++) {
      const k = 6 * (ring + j)
      const y = vertices[k + 1], z = vertices[k + 2]
      // Reuse the exact bark coordinates for displacement at the cut.
      // The shader projects the rings separately from the y,z position.
      vertices.push(vertices[k], y, z, end, j / sides, cap)
      if (j) indices.push(center, center + j, center + j + 1)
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
