// Seven cylindrical strips. Columns run head to tail. Rows run around
// the bark in the billet's unrolled UVs. The repeated row seals the seam.
const W = 48, RING = 15, STRIDE = W * (RING + 1), COUNT = 7
const clamp = x => Math.max(0, Math.min(1, x))
const ease = x => x * x * (3 - 2 * x)
const mix = (a, b, f) => a + (b - a) * f

// A fixed, smooth variation in density makes patches of wood char at
// different rates. The longer, scrolling span drives the gas currents.
let seed = 2723
const lattice = Float32Array.from({length: 4096}, () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed / 2147483648 - 1
})
function sample(x, y, period = 4096) {
  const i = Math.floor(x), j = Math.floor(y)
  const a = i + (j % period) * 71, b = i + ((j + 1) % period) * 71
  const f = ease(x - i)
  return mix(mix(lattice[a & 4095], lattice[(a + 1) & 4095], f),
             mix(lattice[b & 4095], lattice[(b + 1) & 4095], f), ease(y - j))
}

export class Combustion {
  constructor() {
    this.width = W
    this.height = COUNT * (RING + 1)
    // RGBA: surface temperature, char depth, ash coverage, incident heat.
    this.data = new Uint8Array(COUNT * STRIDE * 4)
    this.temperature = new Float32Array(COUNT * STRIDE)
    this.next = new Float32Array(COUNT * STRIDE)
    this.soak = new Float32Array(COUNT * STRIDE)
    this.ash = new Float32Array(COUNT * STRIDE)
    this.grain = new Float32Array(COUNT * STRIDE)
    this.seeds = new Float64Array(COUNT).fill(-1)
    this.ages = new Float64Array(COUNT)
    this.up = new Float32Array(RING)
    this.front = new Float32Array(RING)
    this.flux = new Float32Array(RING)
    this.elapsed = 0
    this.time = 0
  }

  update(dt, fire, endpoints) {
    if (!fire.paused && dt > 0 && Number.isFinite(dt)) this.elapsed += dt
    const changed = this.sequence !== fire.sequence || this.out !== (fire.remaining === 0)
    if (!changed && this.elapsed < 0.08) return false
    const reset = fire.sequence - this.sequence >= COUNT
    this.sequence = fire.sequence
    this.out = fire.remaining === 0
    dt = this.elapsed
    this.elapsed = 0
    this.time += dt
    for (let i = 0; i < COUNT; i++) {
      const log = fire.logs[i]
      if (this.out || !log.visibility || !endpoints[i][3]) {
        if (this.seeds[i] !== -1) this.data.fill(0, i * STRIDE * 4, (i + 1) * STRIDE * 4)
        this.seeds[i] = -1
        continue
      }
      const fresh = reset || this.seeds[i] !== log.seed || this.ages[i] > log.age
      this.seeds[i] = log.seed
      this.ages[i] = log.age
      this.billet(i, fire, endpoints, dt, fresh)
    }
    const previous = this.temperature
    this.temperature = this.next
    this.next = previous
    return true
  }

  billet(i, fire, endpoints, dt, fresh) {
    const log = fire.logs[i], a = endpoints[i], start = i * STRIDE
    const {up, front, flux, data, temperature, next, soak, ash, grain} = this
    // Use the same rotation as solidVertex. The glowing face should turn
    // with the timber, then slowly cool after it rolls out of the fire.
    const ax = a[4] - a[0], ay = a[5] - a[1], az = a[6] - a[2]
    const length = Math.hypot(ax, ay, az), horizontal = Math.hypot(ax, az)
    const fx = -az / horizontal, fz = ax / horizontal
    const ux = -fz * ay / length, uy = horizontal / length, uz = fx * ay / length
    const roll = (log.seed - 0.5) * 0.82 + 0.23 * log.settle
    for (let j = 0; j < RING; j++) {
      const angle = j * 2 * Math.PI / RING + roll
      up[j] = Math.sin(angle)
      front[j] = -Math.cos(angle)
    }
    const warm = fresh ? 1 : -Math.expm1(-dt * 2.1)
    const dry = fresh ? 1 : -Math.expm1(-dt / 18)
    const deposit = fresh ? 1 : -Math.expm1(-dt / 23)
    const shed = fresh ? 1 : -Math.expm1(-dt * (0.27 + 2 * fire.boost))
    // A thin skin can scorch against a hot neighbour long before the
    // new log has lost an appreciable fraction of its mass.
    const scorch = 0.73 * log.heat * ease(clamp((log.age - 1) / 43))
    const offset = 2731 * log.seed + 83 * i
    const t = this.time

    for (let x = 0; x < W; x++) {
      const u = x / (W - 1)
      const px = a[0] + u * ax, py = a[1] + u * ay, pz = a[2] + u * az
      // Project the closest point on each neighbouring log once per
      // column. Only the side facing that log receives its radiant heat.
      flux.fill(0)
      for (let n = 0; n < COUNT; n++) {
        const b = endpoints[n], source = fire.logs[n].heat
        if (i === n || !source || !b[3]) continue
        const bx = b[4] - b[0], by = b[5] - b[1], bz = b[6] - b[2]
        const dx = b[0] - px, dy = b[1] - py, dz = b[2] - pz
        const v = clamp(-(bx * dx + by * dy + bz * dz) / (bx * bx + by * by + bz * bz))
        const rx = dx + bx * v, ry = dy + by * v, rz = dz + bz * v
        const distance = Math.sqrt(rx * rx + ry * ry + rz * rz)
        const gap = Math.max(b[3], distance - a[3])
        const power = source * (b[3] / gap) ** 2 / gap
        const vertical = ux * rx + uy * ry + uz * rz, forward = fx * rx + fz * rz
        for (let j = 0; j < RING; j++) {
          flux[j] += power * Math.max(0, up[j] * vertical + front[j] * forward - a[3])
        }
      }

      // The coal bed lights the bottom of the stack. An irregular column
      // of hot gas washes the inward faces, strongest near the centre.
      const pulse = sample(offset + 6 * u, t * 0.71) + 0.47 * sample(offset + 13 * u, t * 1.87)
      const bed = fire.coals / (1 + 2.7 * px * px + 11 * (py - 0.16) ** 2 + 4 * pz * pz)
      const gas = fire.fire * (0.91 + 0.24 * pulse) / (1 + 5 * px * px + 8 * pz * pz + 9 * (py - 0.37) ** 2)
      const rise = (0.39 - py) * uy - px * ux - pz * uz, toward = -px * fx - pz * fz
      const inv = 1 / Math.sqrt(0.009 + rise * rise + toward * toward)
      for (let j = 0, k = start + x; j < RING; j++, k += W) {
        const slope = up[j] * uy
        const facing = (up[j] * rise + front[j] * toward) * inv
        const exposure = clamp(bed * (0.13 + 0.63 * Math.max(0, -slope)) +
          gas * (0.45 + 0.34 * facing) + 0.47 * flux[j])
        if (fresh) grain[k] = sample(offset + u * 7, j * 4 / RING, 4)
        const fibre = grain[k]
        const target = clamp(log.heat * (0.4 + 0.59 * exposure + 0.11 * log.char +
          0.14 * fibre + 0.075 * pulse + 0.15 * fire.boost))
        // Conduct heat primarily along the grain. Use the previous field
        // for every sample, so diffusion has no preferred travel direction.
        const across = temperature[j ? k - W : k + W * (RING - 1)] +
                       temperature[j + 1 < RING ? k + W : k - W * (RING - 1)]
        const along = temperature[x ? k - 1 : k] + temperature[x + 1 < W ? k + 1 : k]
        const diffusion = 0.24 * along + 0.08 * across - 0.64 * temperature[k]
        const heat = next[k] = mix(temperature[k], target, warm) + warm * (1 - warm) * diffusion

        // Charring is irreversible. Ash gathers on cooler upper faces and
        // lifts away quickly under a burst of air from the bellows.
        const dose = soak[k] = mix(soak[k], exposure, dry)
        const c = log.char
        const skin = scorch * ease(clamp((dose + 0.12 * fibre - 0.43) / 0.55))
        const char = Math.max(skin, clamp(c + 4 * c * (1 - c) * (0.49 * (dose - 0.46) + 0.19 * fibre)))
        const index = 4 * k
        const depth = Math.max(fresh ? 0 : data[index + 1], Math.round(255 * char))
        const dust = ease(clamp((depth - 136) / 106)) * clamp(0.47 + 0.34 * slope -
          0.21 * fibre - 0.38 * heat - 0.66 * fire.boost)
        ash[k] = mix(ash[k], dust, dust > ash[k] ? deposit : shed)
        data[index] = Math.round(255 * heat)
        data[index + 1] = depth
        data[index + 2] = Math.round(255 * ash[k])
        data[index + 3] = Math.round(255 * exposure)
      }
    }
    data.copyWithin(4 * (start + RING * W), 4 * start, 4 * (start + W))
  }
}
