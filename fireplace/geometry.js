// Coordinates are in hearth heights, with the eye looking down -Z.
// Each billet has two supports, a radius, and an optical layer for the flames.
export const pile = [
  [-.55, .29, -.15,  .15, .315, -.24, .090, 1],
  [-.09, .35, -.32,  .54, .310, -.13, .095, 1],
  [-.29, .24,  .21,  .39, .260,  .02, .079, 1],
  [-.49, .27,  .25,  .16, .430, -.01, .083, 2],
  [-.08, .51,  .18,  .47, .265,  .29, .091, 2],
  [-.44, .34,  .28,  .13, .545,  .22, .078, 2],
  [-.16, .48,  .33,  .45, .395,  .22, .072, 2]
]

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
    const bark = .064 * sin(a * 3) + .043 * cos(6 * a) + .023 * sin(a * 15) + .014 * sin(a * 22 + 8 * u)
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
    vertices.push(end, 0, 0, .5, .5, cap)
    for (let j = 0; j <= sides; j++) {
      const k = 6 * (ring + j)
      const y = vertices[k + 1], z = vertices[k + 2]
      vertices.push(vertices[k], y, z, .5 + .45 * y, .5 + .45 * z, cap)
      if (j) indices.push(center, center + j, center + j + 1)
    }
  }
}

function grate(vertices, indices) {
  // Wrapping the corners gives the forged bars a narrow firelit bevel.
  const profile = [[-1,-.76],[-.76,-1],[.76,-1],[1,-.76],[1,.76],[.76,1],[-.76,1],[-1,.76]]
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
    const x = i * .156
    const y = Math.abs(i) === 3 ? .362 : .31
    bar([x, .18, -.31], [x, .18, .375], .0115)
    bar([x, .167, .375], [x * 1.024, y, .41], .013)
    if (Math.abs(i) === 3) bar([x, .18, .378], [x * 1.04, .083, .405], .018)
  }
  bar([-.493, .172, .397], [.493, .172, .397], .014, .012)
  bar([-.49, .17, -.26], [.49, .17, -.26], .013)
}

export function buildGeometry() {
  const vertices = [], indices = [], parts = []
  for (let i = 0; i <= pile.length; i++) {
    const first = indices.length
    if (i === pile.length) grate(vertices, indices)
    else billet(i, vertices, indices)
    parts.push({ count: indices.length - first, offset: first * 2 })
  }
  return { vertices: new Float32Array(vertices), indices: new Uint16Array(indices), parts }
}
