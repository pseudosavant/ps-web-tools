import { barkCoordinates } from './wood.js'

// Seven cylindrical strips. Columns run head to tail. Rows run around
// the bark in the billet's unrolled UVs. The repeated row seals the seam.
const W = 48, RING = 15, STRIDE = W * (RING + 1), COUNT = 7
const clamp = x => Math.max(0, Math.min(1, x))
const ease = x => x * x * (3 - 2 * x)
const mix = (a, b, f) => a + (b - a) * f

// Four normalized channels per texel. For nonnegative byte values,
// truncation after adding half rounds to nearest. Handle the first bin
// separately because adding 0.5 to the double just below 0.5 rounds up to 1.
function quantize(value) {
  const scaled = 255 * value
  return scaled < 0.5 ? 0 : (scaled + 0.5) | 0
}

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
    this.bedWeight = new Float64Array(RING)
    this.dustWeight = new Float64Array(RING)
    this.sources = Array.from({length: 2 * COUNT}, () => ({}))
    this.elapsed = 0
    this.fuelElapsed = 0
    this.burnStep = 0
    this.phase = 0
    this.time = 0
    this.resetMask = 0
  }

  update(dt, fire, endpoints, cuts, force = false) {
    if (!fire.paused && dt > 0 && Number.isFinite(dt)) {
      this.elapsed += dt
      this.fuelElapsed += dt * fire.speed
    }
    const changed = this.sequence !== fire.sequence || this.out !== (fire.remaining === 0)
    if (!force && !changed && this.elapsed < 0.08) return false
    const reset = fire.sequence - this.sequence >= COUNT
    this.sequence = fire.sequence
    this.out = fire.remaining === 0
    this.resetMask = 0
    dt = this.elapsed
    this.elapsed = 0
    this.time += dt
    this.burnStep = this.fuelElapsed
    this.fuelElapsed = 0
    if (dt) this.phase = (this.phase + .61803398875) % 1
    // Each hot section illuminates every other section. Reuse its axis
    // and squared length across all 48 columns of all receiving logs.
    this.sourceCount = 0
    for (let n = 0; n < endpoints.length; n++) {
      const b = endpoints[n], heat = fire.logs[n % COUNT].heat
      if (!heat || !b[3]) continue
      const source = this.sources[this.sourceCount++]
      source.axis = b
      source.heat = heat
      const x = source.bx = b[4] - b[0]
      const y = source.by = b[5] - b[1]
      const z = source.bz = b[6] - b[2]
      source.square = x * x + y * y + z * z
    }
    for (let i = 0; i < COUNT; i++) {
      const log = fire.logs[i]
      if (this.out || !log.visibility || !endpoints[i][3]) {
        this.resetMask |= 1 << i
        if (this.seeds[i] !== -1) this.data.fill(0, i * STRIDE * 4, (i + 1) * STRIDE * 4)
        this.seeds[i] = -1
        continue
      }
      const fresh = reset || this.seeds[i] !== log.seed || this.ages[i] > log.age
      if (fresh) this.resetMask |= 1 << i
      this.seeds[i] = log.seed
      this.ages[i] = log.age
      const cut = cuts?.[i] ?? 1
      this.billet(i, fire, endpoints, dt, fresh, 0, cut)
      if (cut < 1) this.billet(i, fire, endpoints, dt, fresh, cut, 1)
      const start = i * STRIDE
      this.data.copyWithin(4 * (start + RING * W), 4 * start, 4 * (start + W))
    }
    const previous = this.temperature
    this.temperature = this.next
    this.next = previous
    return true
  }

  billet(i, fire, endpoints, dt, fresh, lo, hi) {
    const log = fire.logs[i], a = endpoints[lo ? i + COUNT : i], start = i * STRIDE
    const {up, front, flux, data, temperature, next, soak, ash, grain} = this
    const {sources, sourceCount, bedWeight, dustWeight} = this
    // Use the same rotation as solidVertex. The glowing face should turn
    // with the timber, then slowly cool after it rolls out of the fire.
    const ax = a[4] - a[0], ay = a[5] - a[1], az = a[6] - a[2]
    const length = Math.hypot(ax, ay, az), horizontal = Math.hypot(ax, az)
    const fx = -az / horizontal, fz = ax / horizontal
    const ux = -fz * ay / length, uy = horizontal / length, uz = fx * ay / length
    const roll = a[7]
    for (let j = 0; j < RING; j++) {
      const angle = j * 2 * Math.PI / RING + roll
      up[j] = Math.sin(angle)
      front[j] = -Math.cos(angle)
      const slope = up[j] * uy
      bedWeight[j] = 0.13 + 0.63 * Math.max(0, -slope)
      dustWeight[j] = 0.47 + 0.34 * slope
    }
    const warm = fresh ? 1 : -Math.expm1(-dt * 2.1)
    const dry = fresh ? 1 : -Math.expm1(-this.burnStep / 18)
    const deposit = fresh ? 1 : -Math.expm1(-this.burnStep / 23)
    const shed = fresh ? 1 : -Math.expm1(-dt * (0.27 + 2 * fire.boost))
    // A thin skin can scorch against a hot neighbour long before the
    // new log has lost an appreciable fraction of its mass.
    const scorch = 0.73 * log.heat * ease(clamp((log.burnAge - 1) / 43))
    // These inputs stay fixed across all 720 surface cells. Read them
    // before updating the thermal fields in the inner loops.
    const level = log.heat, boost = fire.boost, radius = a[3]
    const offset = 2731 * log.seed + 83 * i
    const t = this.time
    const conduction = warm * (1 - warm)
    const c = log.char, variation = 4 * c * (1 - c)

    const first = lo ? 1 + Math.floor(lo * (W - 1)) : 0
    const last = Math.floor(hi * (W - 1))
    for (let x = first; x <= last; x++) {
      const u = x / (W - 1)
      const f = (u - lo) / (hi - lo)
      const px = a[0] + f * ax, py = a[1] + f * ay, pz = a[2] + f * az
      // Project the closest point on each neighbouring log once per
      // column. Only the side facing that log receives its radiant heat.
      for (let j = 0; j < RING; j++) flux[j] = 0
      for (let n = 0; n < sourceCount; n++) {
        const {axis: b, heat: source, bx, by, bz, square} = sources[n]
        if (a === b) continue
        const dx = b[0] - px, dy = b[1] - py, dz = b[2] - pz
        const v = clamp(-(bx * dx + by * dy + bz * dz) / square)
        const rx = dx + bx * v, ry = dy + by * v, rz = dz + bz * v
        const distance = Math.sqrt(rx * rx + ry * ry + rz * rz)
        const gap = Math.max(b[3], distance - radius)
        const power = source * (b[3] / gap) ** 2 / gap
        const vertical = ux * rx + uy * ry + uz * rz, forward = fx * rx + fz * rz
        for (let j = 0; j < RING; j++) {
          flux[j] += power * Math.max(0, up[j] * vertical + front[j] * forward - radius)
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
        const facing = (up[j] * rise + front[j] * toward) * inv
        const exposure = clamp(bed * bedWeight[j] +
          gas * (0.45 + 0.34 * facing) + 0.47 * flux[j])
        if (fresh) grain[k] = sample(offset + u * 7, j * 4 / RING, 4)
        const fibre = grain[k]
        const target = clamp(level * (0.4 + 0.59 * exposure + 0.11 * c +
          0.14 * fibre + 0.075 * pulse + 0.15 * boost))
        // Conduct heat primarily along the grain. Use the previous field
        // for every sample, so diffusion has no preferred travel direction.
        const across = temperature[j ? k - W : k + W * (RING - 1)] +
                       temperature[j + 1 < RING ? k + W : k - W * (RING - 1)]
        const along = temperature[x > first ? k - 1 : k] + temperature[x < last ? k + 1 : k]
        const diffusion = 0.24 * along + 0.08 * across - 0.64 * temperature[k]
        const heat = next[k] = mix(temperature[k], target, warm) + conduction * diffusion

        // Charring is irreversible. Ash gathers on cooler upper faces and
        // lifts away quickly under a burst of air from the bellows.
        const dose = soak[k] = mix(soak[k], exposure, dry)
        const skin = scorch * ease(clamp((dose + 0.12 * fibre - 0.43) / 0.55))
        const char = Math.max(skin, clamp(c + variation * (0.49 * (dose - 0.46) + 0.19 * fibre)))
        const index = 4 * k
        const depth = Math.max(fresh ? 0 : data[index + 1], quantize(char))
        const dust = ease(clamp((depth - 136) / 106)) * clamp(dustWeight[j] -
          0.21 * fibre - 0.38 * heat - 0.66 * boost)
        ash[k] = mix(ash[k], dust, dust > ash[k] ? deposit : shed)
        data[index] = quantize(heat)
        data[index + 1] = depth
        data[index + 2] = quantize(ash[k])
        data[index + 3] = quantize(exposure)
      }
    }
  }
}

// Transfer heat from the last gas volume into the same material coordinates
// the next volume samples. The two histories stay on the GPU. Each log can
// be replaced without disturbing accumulated scorch marks on its neighbours.
export const scorch = barkCoordinates + `
uniform sampler2D baseline;
uniform sampler2D thermal;
uniform highp sampler3D gases;
uniform vec4 logs[28];
uniform vec4 planes[7];
uniform float fault[7];
uniform float cuts[7];
uniform int resetMask;
uniform float dt;
uniform float burnStep;
uniform float rounding;
uniform vec4 source[7]; // contact, grain seed, settling, fuel
uniform bool blocks;
uniform sampler2D charcoal;
uniform sampler2D profiles;
uniform sampler2D emberBed;
layout(location=0) out vec4 result;
layout(location=1) out vec4 outlet;

// Cache the seam pattern at thermal update rate, in the same UVs as
// the eroding bark. A parcel of gas needs only one filtered lookup.
vec4 releaseAt(vec4 skin, vec2 shape, vec4 plate, float edge, vec3 fracture) {
  float hot = sat(.25+.72*skin.r+.44*skin.a-.3*skin.b);
  // Newly placed wood gives off gas first on the faces nearest the
  // fire and coals. Once charred, the existing cracks stay open.
  if (!blocks) {
    float raw = 1.-smoothstep(.065,.39,skin.g);
    float lit = smoothstep(.23,.76,skin.r+.22*skin.a);
    // A lone log on a cold grate relies on its initial ignition.
    hot *= 1.-.93*smoothstep(.44,.72,power)*raw*(1.-lit);
  }
  float radius = barkRadius(plate,edge,skin.g,fracture.x,fracture.y);
  float vent = smoothstep(.115,.37,plate.r)*edge;
  if (!blocks) {
    // Gas can escape along the hot check before the two ends part.
    // Keep it narrow and let the fuel switch to the exposed faces.
    float check = sq(sq(sq(fracture.y)))*fracture.z*smoothstep(.47,.85,skin.g);
    vent = max(vent,check*(.34+.44*skin.r)*(1.-.47*fracture.x));
  }
  // A fresh face releases gas over a broad area. As it chars, the
  // supply concentrates in the open checks between shrinking plates.
  float charred = smoothstep(.48,.91,skin.g);
  return vec4(hot,shape.r*radius,max(shape.g,vent)*charred,charred);
}

float received(vec3 p) {
  vec2 q = (p.xy - vec2(0.,.5))/(1. - p.z/3.1) + vec2(0.,.5);
  vec4 cell = textureLod(gases,vec3(toUV(q),p.z+.5),0.);
  return max(0.,dot(cell.rgb,vec3(.7,-.38,.83)));
}

void main() {
  ivec2 pixel = ivec2(gl_FragCoord.xy);
  int logIndex = pixel.y/16;
  vec4 ground = texelFetch(baseline,pixel,0);
  float u = float(pixel.x)/47.;
  float cut = cuts[logIndex];
  bool second = u > cut;
  int id = logIndex + (second ? 7 : 0);
  vec4 head = logs[2*id], tail = logs[2*id+1];
  if (head.w < .002) {
    result = ground;
    outlet = vec4(0.);
    return;
  }
  float v = float(pixel.y%16%15)/15.;
  vec2 shape = texelFetch(profiles,pixel,0).rg;
  float seed = source[logIndex].y;
  float settling = source[logIndex].z;
  vec3 fracture = vec3(smoothstep(.245,.57,settling),
    1.-smoothstep(0.,.114,abs(u-fault[logIndex])),smoothstep(.104,.18,settling));
  vec2 location = barkUV(timberUV(vec2(u,v),seed),seed);
  vec4 plate = textureLod(charcoal,location,4.);
  float edge = smoothstep(0.,.035,min(v,1.-v));
  if ((resetMask & (1<<logIndex)) != 0) {
    result = ground;
    outlet = releaseAt(ground,shape,plate,edge,fracture);
    return;
  }
  vec4 previous = texelFetch(thermal,pixel,0);
  vec3 axis = normalize(tail.xyz - head.xyz);
  vec3 front = normalize(cross(axis,vec3(0.,1.,0.)));
  vec3 up = cross(front,axis);
  // The seam samples the exact same point at row zero and row fifteen.
  float angle = v*6.2831853 + tail.w;
  vec3 n = sin(angle)*up - cos(angle)*front;
  float axial = second ? (u-cut)/(1.-cut) : u/cut;
  float radius = blocks ? 1. : 1.25*shape.r*barkRadius(plate,edge,previous.g,fracture.x,fracture.y);
  if (!blocks) {
    vec4 cutsAt = planes[logIndex];
    vec2 local = (1.25*shape.r)*vec2(sin(v*6.2831853),-cos(v*6.2831853));
    float cant = dot(mix(cutsAt.xy,cutsAt.zw,u),local);
    float fraction = second ? 1.-cut : cut;
    axial += cant/fraction;
    float lever = second ? (1.-u)/fraction : u/fraction;
    float cantOpen = .14*head.w*fracture.x*lever*local.y;
    axial += (second ? cantOpen : -cantOpen)/length(tail.xyz-head.xyz);
  }
  vec3 p = mix(head.xyz,tail.xyz,axial) + n*(head.w*radius);
  vec3 side = .028*cross(axis,n);
  float heat = .42*received(p+.018*n) + .2*received(p+.075*n);
  heat += .19*(received(p+.04*n+side) + received(p+.04*n-side));
  // The CPU model supplies the mean glow. Resolve a locally exposed
  // patch of embers on the underside as the wood shifts above it.
  if (!blocks && p.y < .42) {
    vec4 bed = textureLod(emberBed,vec2(p.x/1.29+.5,.55-p.z),0.);
    float facing = sat(.24-.91*n.y)*(1.-smoothstep(.17,.42,p.y));
    float delta = .45*(bed.r-.54)+.19*(.48-bed.g)+.56*bed.b;
    heat += coals*delta*facing;
  }
  float wash = smoothstep(.07,.73,heat);
  // Fast surface heating and slower cooling. Start a new layer of char
  // only after sustained exposure. Hot gas strips away some loose ash.
  float incident = mix(previous.a,ground.a + .59*wash,1.-exp(-dt*4.));
  float target = ground.r + .51*wash*(1.-ground.r);
  float temp = mix(previous.r,target,1.-exp(-dt*(target > previous.r ? 4.8 : 1.9)));
  float dose = smoothstep(.56,.93,temp)*smoothstep(.08,.7,wash);
  float limit = ground.g + .34*(1.-ground.g)*dose;
  // Round fractional increments across the surface and over time.
  // A weak dose can add much less than half a byte per update.
  // Match both sides of the seam. Never reverse a scorch mark.
  float threshold = fract(rounding + .754878*float(pixel.x) + .56984*float(pixel.y%16%15));
  float before = floor(previous.g*255.+.5);
  float grown = before + floor(burnStep*.072*255.*dose+threshold);
  float depth = max(before,min(grown,floor(limit*255.+.5)))/255.;
  depth = max(depth,ground.g);
  float dust = mix(previous.b,ground.b*(1.-.87*wash),1.-exp(-dt*3.));
  result = vec4(temp,depth,dust,incident);
  outlet = releaseAt(result,shape,plate,edge,fracture);
}`
