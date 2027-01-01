import { defaults } from './settings.js'

// Each log has its own supply of wood, then a much slower carbon glow.
// The fuel clock counts seconds at the reference burn rate.
const burnRate = (intensity,airflow) => (0.545 + 0.7 * intensity) * (0.615 + 0.7 * airflow)
// Keep the fuel clock independent of the opening preset. At full
// intensity and five percent airflow one second spends one fuel second.
const reference = burnRate(1,0.05)
const BURN = 50 * 60
const GLOW = 10 * 60
const PAN = [-0.26, 0.28, -0.1, -0.2, 0.24, -0.15, 0.25]
// The fourth log is near its breaking point. Leave enough core for the
// split to happen on screen in a little over half of new fires.
const INITIAL = [0.48, 0.11, 0.88, 0.31, 0.69]
const clamp = value => Math.max(0, Math.min(1, value))
const follow = (value, target, dt, time) => value + (target - value) * -Math.expm1(-dt / time)

function ease(value) {
  const x = clamp(value)
  return x * x * (3 - 2 * x)
}

function flamePower(intensity,air) {
  const damper = 0.56 + 0.44 * ease(air / 0.05)
  return (0.25 + 1.04 * intensity) * (0.63 + 0.67 * air) * damper
}

export class Fire {
  constructor(emit = () => {}, random = Math.random) {
    this.emit = emit
    this.random = random
    this.mode = 'endless'
    this.duration = 30 * 60
    this.speed = 1
    this.rate = burnRate(defaults.intensity / 100,defaults.airflow / 100) / reference
    this.air = defaults.airflow / 100
    this.logs = PAN.map(() => ({}))
    this.sequence = 0
    this._light()
  }

  _light() {
    this.fire = Math.min(1.5,flamePower(this.intensity ?? defaults.intensity / 100,this.air))
    this.coals = 0.85
    this.boost = 0
    this.draft = this.nextDraft = 1
    this.changeDraft = 1
    this.nextPop = this.random()
    for (let i = 0; i < this.logs.length; i++) {
      this._place(i, INITIAL[i] ?? 0)
    }
    this._timer()
  }

  _place(i, fuel, automatic = false) {
    const log = this.logs[i]
    const seed = this.random()
    const fresh = fuel === 1
    // A second press reserves the next log, but it should not fly
    // through the first one. Let the first impact finish before launch.
    let wait = 0
    if (fresh) {
      for (const other of this.logs) {
        if (other.drop && other.left) wait = Math.max(wait,other.wait+other.flight-other.age+.18)
      }
    }
    // Reuse the variation in drying and fracture to size the new wood.
    // Keep the starting pile calibrated and leave room under the lintel.
    const cut = this.random()
    const thickness = fresh ? 0.84 + 0.24 * seed : 1
    const trim = fresh ? 0.06 * (1 - cut) : 0
    let life = BURN * (fresh ? thickness : 0.93 + 0.14 * seed)
    if (automatic) {
      // Stagger replenishments even after many hours. Unconstrained random
      // lifetimes can drift together and leave the grate nearly empty.
      const spacing = (BURN + GLOW) / INITIAL.length
      const last = this._timeLeft(INITIAL.length)
      const next = last + spacing * (0.87 + 0.26 * seed)
      life = Math.min(BURN * 1.08, Math.max(BURN * 0.1, next - GLOW))
    }
    this.sequence++
    // Keep the same slots and objects throughout the session. New wood has
    // its own grain, drying time and point at which it breaks under load.
    Object.assign(log, {
      seed, thickness, trim, life, fuel, automatic, order: fresh ? this.sequence : i,
      left: fuel ? life * fuel + GLOW : 0,
      age: fresh ? 0 : life * (1 - fuel),
      burnAge: fresh ? 0 : life * (1 - fuel),
      fracture: 0.24 + 0.12 * cut,
      // Round bricks separate at a joint while there is still plenty
      // of fuel. Stagger the first few breaks in an established fire.
      joint: fresh ? .43 + .12*cut
        : i === 3 ? .30 - .03*cut : i === 0 ? .41 - .05*cut
        : i === 4 ? .55 - .06*cut : .43 + .12*cut,
      drop: Number(fresh),
      wait, flight: fresh ? .72 + .08 * cut : 0,
      settle: 0, blockSettle: 0,
      visibility: Number(fuel > 0 && !wait),
      heat: 0, char: 0
    })
    if (fuel > 0 && !fresh) this._wood(i, 0, 0, false, true)
  }

  _timeLeft(count = this.logs.length) {
    let left = 0
    for (let i = 0; i < count; i++) {
      const log = this.logs[i]
      // The natural burn estimate includes waiting and flight in real
      // seconds. Wind down has a fixed deadline and Endless uses fuel.
      const delay = this.mode === 'realistic' && log.drop && log.left
        ? log.wait + log.flight - log.age : 0
      left = Math.max(left, log.left + delay * this.rate)
    }
    return left
  }

  _timer() {
    const left = this._timeLeft()
    this.remaining = this.mode === 'endless' ? Infinity
      : this.mode === 'wind' && left ? this.duration / this.speed : left / this.rate
  }

  restart() {
    this._light()
    this.emit('restart', 1, 0, 2)
  }

  addLog() {
    const i = this._timeLeft() > 0 ? this.logs.findIndex(log => log.left <= 0) : 2
    if (i === -1) return false
    this._place(i, 1)
    if (this.mode !== 'wind' || !this.remaining) this._timer()
    return true
  }

  stoke() {
    if (!this._timeLeft()) return
    this.boost = 1
    this.emit('stoke', Math.min(1, 0.3 + this.coals), 0, 2)
  }

  _wood(i, dt, burn, audible, initial = false) {
    const log = this.logs[i]
    const fuel = log.fuel
    const elapsed = dt
    // Keep the toss in real time. Once the log lands, ignition and
    // charring follow the burn clock even if speed changes mid-fire.
    if (log.wait) {
      const delay = Math.min(log.wait,dt)
      dt -= delay
      log.wait -= delay
    }
    const airborne = log.drop ? Math.min(dt,Math.max(0,log.flight-log.age)) : 0
    const resting = dt-airborne
    log.burnAge += resting*this.speed
    // Only spend the part of the step after impact. Wind down still
    // clears every slot at its deadline, including a last-second toss.
    if (log.drop && elapsed && this.remaining) burn *= resting/elapsed
    log.age += dt
    log.left = log.left - burn < 1e-7 ? 0 : log.left - burn
    if (burn) log.fuel = clamp((log.left - GLOW) / log.life)
    if (log.drop) {
      log.drop = clamp(1 - (log.age / log.flight) ** 2)
      if (!log.drop && audible) this.emit('log', 0.85, PAN[i], i)
    }
    // Most of the surface blackens well before the core is consumed.
    const spent = 1 - log.fuel
    log.char = 0.29 * ease(spent / 0.07) + 0.71 * Math.sqrt(spent)
    const glow = ease(log.left / GLOW)
    const caught = ease(log.burnAge / (12 + 22 * log.seed))
    log.heat = caught * glow * (0.8 + 0.2 * log.char)
    log.visibility = log.wait ? 0 : ease(log.left / (0.7 * GLOW))

    // A little continuous shrinkage, one sudden break, then a final slump.
    const broken = log.fuel <= log.fracture
    const target = spent * 0.26 + (broken ? 0.42 : 0) + 0.32 * ease(1 - log.fuel / 0.1)
    // Track both configurations so changing rooms never replays a
    // break or spends more fuel. Only the visible joint makes a sound.
    const joint = this.blocks ? log.joint : log.fracture
    if (!log.drop && log.fuel <= joint && fuel > joint && audible) this.emit('collapse', 0.7, PAN[i], i)
    log.settle = initial ? target : follow(log.settle, target, dt, 0.16)
    const loose = spent*.21 + (log.fuel <= log.joint ? .5 : 0) + .29*ease(1-log.fuel/.18)
    log.blockSettle = initial ? loose : follow(log.blockSettle,loose,dt,.16)
  }

  _pop(power) {
    // Sample a hot log, then a position on its length. A loud split can
    // trigger a short cluster of smaller snaps nearby in time.
    let pick = this.random() * power
    for (let i = 0; i < this.logs.length; i++) {
      const log = this.logs[i]
      pick -= log.heat
      if (pick >= 0) continue
      const strength = (0.12 + 0.88 * this.random() ** 3) * log.heat
      this.emit('pop', strength, PAN[i] + 0.84 * (this.random() - 0.5), i)
      this.nextPop = this.random() < 0.45 * strength
        ? 0.04 + this.random() * 0.1 : -Math.log1p(-this.random())
      return
    }
  }

  _step(dt, intensity, airflow, audible) {
    this.air = follow(this.air, airflow, dt, 0.6)
    this.boost *= Math.exp(-dt / 4)
    if (this.boost < 0.0001) this.boost = 0
    this.changeDraft -= dt
    if (this.changeDraft <= 0) {
      this.nextDraft = 0.87 + 0.26 * this.random()
      this.changeDraft = 0.7 + 6 * this.random()
    }
    this.draft = follow(this.draft, this.nextDraft, dt, 1.3)

    // Only the fuel clock changes with burn speed and Wind down. Motion, sounds,
    // air response and the flight of a new log still use real seconds.
    let burn = dt * this.rate * (1 + 0.4 * this.boost)
    if (this.mode === 'wind') {
      const before = this.remaining
      this.remaining = Math.max(0, before - dt)
      if (this.remaining < 1e-6) this.remaining = 0
      burn = this._timeLeft() * (this.remaining ? dt / before : 1)
    }

    let flames = 0, embers = 0, power = 0
    for (let i = 0; i < this.logs.length; i++) {
      const log = this.logs[i]
      if (log.left > 0) this._wood(i, dt, burn, audible)
      if (!log.left && this.mode === 'endless' && i < INITIAL.length) {
        // Returning to Endless with an empty grate can leave several
        // slots to fill. Let each log land before tossing the next one.
        if (!this.logs.some(other => other.left && other.drop)) this._place(i, 1, true)
      }
      power += log.heat
      flames += log.heat * ease(log.fuel / 0.23)
      embers += log.heat * (0.18 + 0.82 * log.char)
    }
    if (this.mode === 'realistic') this.remaining = this._timeLeft() / this.rate
    if (!this.remaining) {
      this.fire = this.coals = this.boost = 0
      return
    }
    const heat = flamePower(intensity,this.air) * this.draft
    const target = Math.sqrt(flames / 4.2) * (heat + 0.5 * this.boost) + 0.16 * this.coals * this.boost
    const glow = Math.sqrt(embers / 5) * (0.82 + 0.32 * this.air + 0.26 * this.boost)
    this.fire = follow(this.fire, Math.min(1.5, target), dt, 0.42)
    this.coals = follow(this.coals, clamp(glow), dt, 1.7)
    this.nextPop -= dt * (0.67 * this.fire + 0.12 * this.coals + 0.72 * this.boost)
    if (audible && this.nextPop <= 0 && power > 0) this._pop(power)
  }

  update(dt, settings = {}) {
    this.blocks = settings.scene === 'toy'
    const intensity = clamp((settings.intensity ?? defaults.intensity) / 100)
    const airflow = clamp((settings.airflow ?? defaults.airflow) / 100)
    // Seed the first frame from the chosen settings. Changes after
    // startup still ease toward the requested flame and draft.
    if (this.intensity === undefined) {
      this.air = airflow
      this.fire = Math.min(1.5,flamePower(intensity,airflow))
    }
    this.intensity = intensity
    const mode = settings.mode ?? 'endless'
    const duration = Math.max(1, (settings.duration ?? 30) * 60)
    const previousSpeed = this.speed
    this.speed = Number(settings.speed) === 10 ? 10 : 1
    // Below the normal low draft, closing the damper slows consumption.
    const damper = 0.63 + 0.37 * ease(airflow / 0.05)
    this.rate = this.speed * (burnRate(intensity,airflow) / reference) * damper
    if (mode !== this.mode || duration !== this.duration || (dt === 0 && mode === 'realistic')) {
      this.mode = mode
      this.duration = duration
      this._timer()
    } else if (mode === 'wind' && previousSpeed !== this.speed) {
      // Preserve elapsed burn progress. The countdown is in wall seconds.
      this.remaining *= previousSpeed / this.speed
    }
    // Integrate stalls in short steps. Never replay a backlog of sounds.
    if (!Number.isFinite(dt)) return this
    dt = Math.min(dt, 86400)
    while (dt > 0) {
      const step = Math.min(0.5, dt)
      this._step(step, intensity, airflow, dt <= 0.5)
      dt -= step
    }
    return this
  }
}
