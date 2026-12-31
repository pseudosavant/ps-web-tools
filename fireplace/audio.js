// This module also runs on the audio thread. All timings in the synthesizer
// come from the audio clock, including the smallest cracks between frames.
const clamp = (x, min = 0, max = 1) => Math.min(max, Math.max(min, x))
const pole = (hz, rate) => 1 - Math.exp(-2 * Math.PI * hz / rate)
const between = (a, b) => a + Math.random() * (b - a)
const interval = () => Math.max(0.001, -Math.log(1 - Math.random()))
const limit = x => x / Math.sqrt(1 + x * x)
const sideSeconds = 1.6

// A bounded approximation to pink noise. Parallel low passes at two-octave
// intervals put more energy in the lower bands. A separate random stream
// keeps the speaker check from changing the next raindrop or thunderclap.
class RearCheck {
  constructor(rate, volume) {
    this.side = Math.round(rate * sideSeconds)
    this.fade = Math.round(rate * 0.08)
    this.level = 0.18 * volume * Math.sqrt(rate / 48000)
    this.seed = 12345
    this.frame = this.hi = this.mid = this.low = this.dc = 0
    this.h = pole(5000, rate)
    this.m = pole(1250, rate)
    this.l = pole(312, rate)
    this.d = pole(78, rate)
  }

  mix(output) {
    const end = this.side * 2
    for (let i = 0; i < output[0].length && this.frame < end; i++) {
      const t = this.frame++
      const tail = this.cancel ? --this.cancel / this.fade : 1
      if (!tail) return true
      const room = 1 - tail * Math.min(1, t / this.fade, (end - t) / this.fade)
      for (let n = 0; n < 6; n++) output[n][i] *= room
      // Give the room time to fade out before either speaker plays.
      const sample = t % this.side
      const gain = Math.min(1, Math.min(sample, this.side - sample) / this.fade - 1)
      if (gain <= 0) continue
      this.seed = (Math.imul(this.seed,1664525) + 1013904223) >>> 0
      const noise = this.seed / 2147483648 - 1
      this.hi += this.h * (noise - this.hi)
      this.mid += this.m * (noise - this.mid)
      this.low += this.l * (noise - this.low)
      const pink = 0.12 * this.hi + 0.24 * this.mid + 0.48 * this.low
      this.dc += this.d * (pink - this.dc)
      output[t < this.side ? 4 : 5][i] += tail * gain * clamp((pink - this.dc) * this.level, -0.08, 0.08)
    }
    return this.frame >= end
  }
}

// A short pressure impulse excites both a noisy fracture and a damped wood
// resonance. A deeper resonance with a softer attack makes a log settling.
class Impact {
  start(rate, delay, pan, level, pitch, seconds, cutoff, ring, soft) {
    this.remaining = Math.ceil(rate * seconds * 6)
    this.delay = Math.floor(rate * delay)
    this.l = Math.sqrt(1 - pan * 0.77)
    this.r = Math.sqrt(1 + pan * 0.77)
    this.amp = level
    this.decay = Math.exp(-1 / (rate * seconds))
    this.tone = pole(cutoff, rate)
    this.burst = soft ? 0 : level * between(0.55, 0.95) * (Math.random() < 0.5 ? -1 : 1)
    const angle = 2 * Math.PI * pitch / rate
    const damping = Math.exp(-1 / (rate * Math.min(seconds * 1.8, 3 / pitch)))
    this.a = 2 * damping * Math.cos(angle)
    this.b = damping ** 2
    this.excite = Math.sin(angle) * ring * Math.sqrt(1 - this.b)
    this.current = this.burst * Math.sin(angle) * ring
    this.previous = 0
  }

  sample() {
    if (this.delay > 0) {
      this.delay--
      return 0
    }
    const impulse = (2 * Math.random() - 1) * this.amp
    this.amp *= this.decay
    const body = this.a * this.current - this.b * this.previous + this.excite * impulse
    this.previous = this.current
    this.current = body
    this.burst += this.tone * (impulse - this.burst)
    this.remaining--
    return body + this.burst
  }
}

// Noise bands share a source within each channel. Independent channels are
// mixed toward the center for the hearth and left wide for the outdoors.
class Air {
  constructor(rate) {
    this.high = this.mid = this.low = this.bass = this.deep = 0
    this.h = pole(5200, rate)
    this.m = pole(1350, rate)
    this.l = pole(360, rate)
    this.b = pole(137, rate)
    this.d = pole(52, rate)
  }

  sample() {
    this.high += this.h * (2 * Math.random() - 1 - this.high)
    this.mid += this.m * (this.high - this.mid)
    this.low += this.l * (this.mid - this.low)
    this.bass += this.b * (this.low - this.bass)
    this.deep += this.d * (this.bass - this.deep)
  }

  flame(draft, heat, hiss) {
    this.sample()
    return draft * (this.bass - 0.48 * this.deep) +
      heat * (this.low - this.bass + 0.19 * (this.mid - this.low)) +
      hiss * (this.high - this.mid)
  }

  outside(wind, rain, roll) {
    this.sample()
    return wind * (this.bass + 0.27 * this.low + 0.013 * this.mid) +
      rain * (0.23 * this.low + 0.115 * this.mid + 0.06 * this.high) +
      roll * (this.deep + 0.4 * this.bass + 0.045 * this.low)
  }
}

// A short, dark room tail. Redistribute the residual energy between four
// unequal paths after every reflection, losing high frequencies fastest.
class Reflection {
  constructor(rate, seconds) {
    this.line = new Float32Array(Math.round(rate * seconds))
    this.tone = pole(3400, rate)
    this.out = this.head = 0
  }

  step(input) {
    this.out += this.tone * (this.line[this.head] - this.out)
    this.line[this.head] = input
    if (++this.head === this.line.length) this.head = 0
    return this.out
  }
}

class Soundscape {
  constructor(rate, channels) {
    this.rate = rate
    this.normalize = Math.sqrt(rate / 48000)
    this.fL = new Air(rate)
    this.fR = new Air(rate)
    this.aL = new Air(rate)
    this.aR = new Air(rate)
    this.surround = channels === 6
    this.width = Number(this.surround)
    if (this.surround) {
      this.sL = new Air(rate)
      this.sR = new Air(rate)
      this.lowPass = pole(74, rate)
    }
    this.wall = [0.0131, 0.0217, 0.0274, 0.0373].map(t => new Reflection(rate, t))
    this.cut = pole(26, rate)
    this.voices = Array.from({length: 48}, () => new Impact())
    this.pan = 0
    this.sizzleIn = between(1, 6)
    this.sizzleDecay = 0
    this.gust = this.flicker = this.rustle = 0
    this.thunderIn = 0
    this.crackIn = interval()
    this.dropIn = interval()
    this.controlStep = Math.round(rate / 200)
    this.slew = pole(12, rate)
    this.target = {master: 0}
    this.clearMix()
  }

  clearMix() {
    this.volume = this.count = this.controlIn = this.dcL = this.dcR = 0
    this.fire = this.coals = this.air = this.boost = this.gain = this.env = 0
    this.quiet = this.wind = this.rain = this.roll = this.surge = this.flare = 0
    this.sizzle = this.sizzleL = this.sizzleR = this.thunder = 0
    this.dcSL = this.dcSR = this.dcCenter = this.rearRoll = 0
    this.dcBass = this.bass = this.lfe = 0
    for (const wall of this.wall) {
      wall.line.fill(0)
      wall.out = 0
    }
  }

  impact(delay, pan, level, pitch, seconds, cutoff, ring, soft = false, channel = 'fire') {
    if (this.count >= this.voices.length) return
    const voice = this.voices[this.count++]
    voice.fire = channel === 'fire'
    // Place each drop in one part of the room. Keep the wood in front.
    voice.behind = this.surround && !voice.fire && Math.random() < 0.52
    voice.start(this.rate, delay, clamp(pan, -1, 1),
      level, pitch, seconds, cutoff, ring, soft)
  }

  crack(delay, pan, size) {
    const scale = 0.3 + size
    this.impact(delay, pan, size * between(0.36, 0.77),
      between(450, 1960) / scale, between(0.00084, 0.0034) * scale,
      between(1750, 6500) / Math.sqrt(scale), between(0.09, 0.46))
  }

  scatter(pan, size, duration, count) {
    for (let i = 0; i < count; i++) {
      this.crack(Math.random() ** 2 * duration, pan + between(-0.23, 0.23),
        size * between(0.07, 0.61))
    }
  }

  receive(message) {
    if (!message.type) {
      this.target = message
      return
    }
    const {type, strength, pan} = message
    if (type === 'output') {
      this.surround = message.channels === 6 && !!this.sL
      if (!this.volume) this.width = Number(this.surround)
      this.check = null
    } else if (type === 'test') {
      if (this.surround && message.level > 0) this.check = new RearCheck(this.rate, clamp(message.level))
      else if (this.check && !message.immediate) this.check.cancel = this.check.fade
      else this.check = null
    } else if (type === 'pop') {
      this.crack(0, pan, 0.25 + 0.75 * strength)
      this.scatter(pan, strength, between(0.03, 0.19), 1 + strength * 5)
    } else if (type === 'log' || type === 'collapse') {
      const pitch = between(89, 168)
      const mass = 0.4 + 0.6 * strength
      this.impact(0, pan, mass * 0.52, pitch, 0.062, 620, 0.96, true)
      this.impact(0.004, pan, mass * 0.25, pitch * 2.7, 0.021, 1600, 0.7)
      this.impact(between(0.09, 0.22), pan, mass * 0.21, pitch * 1.26, 0.035, 700, 0.73, true)
      this.scatter(pan, strength, 0.46, 9)
      this.surge = 0.38 * strength
    } else if (type === 'stoke' || type === 'restart') {
      this.scatter(pan, strength, 0.61, 15)
      this.surge = strength
    }
  }

  // Low rate control signals. The event clocks consume an exponentially
  // distributed interval at a changing rate, so variations have no beat.
  control() {
    const dt = this.controlStep / this.rate
    const t = this.target
    this.fire += (t.fire - this.fire) * 0.04
    this.coals += (t.coals - this.coals) * 0.04
    this.air += (t.air - this.air) * 0.04
    this.boost += (t.boost - this.boost) * 0.04
    this.gain += (t.gain - this.gain) * 0.13
    this.env += (t.env - this.env) * 0.05
    this.quiet += (Number(t.ambience === 'quiet') - this.quiet) * 0.008
    this.wind += (Number(t.ambience === 'wind') - this.wind) * 0.008
    this.rain += (Number(t.ambience === 'rain' || t.ambience === 'storm') - this.rain) * 0.008
    this.surge *= 0.992
    this.gust = this.gust * 0.997 + between(-0.13, 0.13)
    this.flicker = this.flicker * 0.954 + between(-0.52, 0.52)
    this.rustle = this.rustle * 0.993 + between(-0.21, 0.21)
    this.flare += (this.surge - this.flare) * 0.085
    const flare = this.boost + this.flare
    const draft = this.fire * (0.75 + 0.45 * this.air) + 0.53 * flare
    const burn = this.coals * 0.28 + this.fire + flare
    this.low = draft * this.gain * clamp(0.92 + this.gust * 0.14 + this.flicker * 0.085, 0.32, 1.7)
    this.mid = (draft + 0.13 * this.coals) * this.gain * clamp(0.214 + this.flicker * 0.039, 0.09, 0.5)
    this.high = (burn + 0.45 * this.flare) * this.gain * 0.015
    this.breeze = this.env * (this.wind * clamp(0.68 + 0.23 * this.rustle, 0.16, 1.4) + 0.17 * this.quiet)
    this.shower = this.env * this.rain * clamp(1 + 0.09 * this.rustle, 0.6, 1.5)

    // Moisture escaping from one side of a log.
    this.sizzleIn -= dt * burn
    if (this.sizzleIn < 0) {
      this.sizzleIn = between(2.1, 10)
      this.sizzleDecay = Math.exp(-dt / between(0.12, 0.73))
      this.pan = between(-0.76, 0.76)
      this.sizzle = between(0.013, 0.039) * clamp(burn)
    }
    this.sizzle *= this.sizzleDecay
    const hiss = this.sizzle * this.gain * clamp(1 + 0.17 * this.flicker, 0.5, 1.5)
    this.sizzleL += (hiss * (1 - this.pan) - this.sizzleL) * 0.14
    this.sizzleR += (hiss * (1 + this.pan) - this.sizzleR) * 0.14

    if (t.ambience === 'storm') {
      if (!this.storm) this.thunderIn = between(3, 9)
      this.thunderIn -= dt
      if (this.thunderIn < 0) {
        this.thunderIn = between(19, 75)
        this.thunder = between(2.4, 3.6)
      }
      this.thunder *= 0.9982
    } else {
      this.thunder = 0
    }
    this.storm = t.ambience === 'storm'
    this.roll += (this.thunder * this.env * clamp(1 + 0.54 * this.flicker, 0.16, 2.35) - this.roll) * 0.057
    if (this.surround) this.rearRoll += (this.roll - this.rearRoll) * 0.024

    this.crackIn -= dt * burn * clamp(62 + 19 * this.flicker + 14 * this.gust, 8, 135)
    while (this.crackIn <= 0) {
      this.crackIn += interval()
      const pan = between(-0.76, 0.76)
      const size = (0.028 + 0.6 * Math.random() ** 9) * clamp(burn, 0.22, 1)
      this.crack(dt * Math.random(), pan, size)
      if (size > 0.24 && Math.random() < 0.62) {
        this.scatter(pan, size, between(0.01, 0.08), between(1, 6))
      }
    }
    this.dropIn -= dt * 85 * this.shower
    while (this.dropIn <= 0) {
      this.dropIn += interval()
      this.impact(dt * Math.random(), between(-1, 1), this.shower * between(0.02, 0.14),
        between(340, 2400), between(0.001, 0.008), between(400, 2800), 0.47, true, 'rain')
    }
  }

  render(output) {
    const target = this.target.master
    if (!target && this.volume < 0.00001) {
      // Settings can change while the audio clock is idle. Discard the old
      // envelopes and reflections once, after the fade has reached silence.
      if (this.volume || this.count) this.clearMix()
      for (let n = 0; n < output.length; n++) output[n].fill(0)
      if (this.check?.mix(output)) this.check = null
      return
    }
    const left = output[0], right = output[1]
    const desired = Number(this.surround)
    if (Math.abs(this.width - desired) < 0.0001) this.width = desired
    const spatial = this.surround || this.width > 0
    if (!spatial) {
      for (let n = 2; n < output.length; n++) output[n].fill(0)
    }
    const [a, b, c, d] = this.wall
    for (let i = 0; i < left.length; i++) {
      if (--this.controlIn <= 0) {
        this.control()
        this.controlIn = this.controlStep
      }
      const x = this.fL.flame(this.low, this.mid, this.high + this.sizzleL)
      const y = this.fR.flame(this.low, this.mid, this.high + this.sizzleR)
      const weatherL = this.aL.outside(this.breeze, this.shower, this.roll)
      const weatherR = this.aR.outside(this.breeze, this.shower, this.roll)
      let l = 0.89 * x + 0.45 * y + weatherL
      let r = 0.89 * y + 0.45 * x + weatherR
      let sl = 0, sr = 0
      for (let j = this.count - 1; j >= 0; j--) {
        const v = this.voices[j]
        // A burst can last over half a second. Follow the current fire
        // level even on cracks scheduled before the slider moved.
        const sound = v.sample() * (v.fire ? this.gain : 1)
        if (v.behind) {
          sl += sound * v.l
          sr += sound * v.r
        } else {
          l += sound * v.l
          r += sound * v.r
        }
        if (v.remaining === 0) {
          this.voices[j] = this.voices[--this.count]
          this.voices[this.count] = v
        }
      }
      this.volume += (target - this.volume) * this.slew
      if (spatial) {
        // Web Audio speaker order is L, R, C, LFE, SL, SR. Keep the
        // direct hearth anchored to the screen and the weather wide.
        this.width += (desired - this.width) * this.slew
        const level = this.volume * this.normalize * this.width
        const center = 0.36 * (l + r) - 0.25 * (weatherL + weatherR)
        this.dcCenter += this.cut * (center - this.dcCenter)
        output[2][i] = limit((center - this.dcCenter) * level)

        // A little band-limited thunder for the sub. The main channels
        // keep the full roll even when the output omits LFE.
        const rumble = 0.18 * this.roll * (this.aL.deep + this.aR.deep)
        this.dcBass += this.cut * (rumble - this.dcBass)
        this.bass += this.lowPass * (rumble - this.dcBass - this.bass)
        this.lfe += this.lowPass * (this.bass - this.lfe)
        output[3][i] = limit(this.lfe * level)

        // The rear weather shares the gusts but has its own noise and
        // drops. Thunder swells more slowly as it rolls behind the listener.
        sl += 0.96 * this.sL.outside(this.breeze, this.shower, this.rearRoll)
        sr += 0.96 * this.sR.outside(this.breeze, this.shower, this.rearRoll)
        this.dcSL += this.cut * (sl - this.dcSL)
        this.dcSR += this.cut * (sr - this.dcSR)
        output[4][i] = limit((sl - this.dcSL) * level)
        output[5][i] = limit((sr - this.dcSR) * level)
      }
      const sum = a.out + b.out
      const diff = a.out - b.out
      const mid = c.out + d.out
      const side = c.out - d.out
      a.step(l + 0.26 * (sum + mid))
      b.step(r + 0.26 * (diff + side))
      c.step((l + r) * 0.5 + 0.26 * (sum - mid))
      d.step((l - r) * 0.5 + 0.26 * (diff - side))
      l += 0.23 * (a.out + c.out - d.out)
      r += 0.23 * (b.out + c.out + d.out)
      this.dcL += this.cut * (l - this.dcL)
      this.dcR += this.cut * (r - this.dcR)
      const frontGain = 1 - 0.13 * this.width
      left[i] = limit((l - this.dcL) * this.volume * this.normalize * frontGain)
      right[i] = limit((r - this.dcR) * this.volume * this.normalize * frontGain)
    }
    if (this.check?.mix(output)) this.check = null
  }
}

if (typeof AudioWorkletProcessor !== 'undefined') {
  registerProcessor('hearth', class extends AudioWorkletProcessor {
    constructor(options) {
      super()
      this.synth = new Soundscape(sampleRate, options?.outputChannelCount?.[0])
      this.port.onmessage = e => this.synth.receive(e.data)
    }
    process(_inputs, outputs) {
      this.synth.render(outputs[0])
      return true
    }
  })
}

function selectChannels(out, preference) {
  if (!out || !(out.maxChannelCount >= 6)) return 2
  if (preference !== 'stereo') {
    try {
      if (out.channelCount !== 6) out.channelCount = 6
      if (out.channelCount === 6) return 6
    } catch {}
  }
  // If a destination refuses stereo the synth still feeds only L and R.
  try { if (out.channelCount !== 2) out.channelCount = 2 } catch {}
  return 2
}

export class HearthAudio {
  get active() {
    return Boolean(this.node && this.ctx.state === 'running' && !this.hidden)
  }

  get channels() {
    return this.node && this.ctx.state !== 'closed' ? this.outputChannels : 0
  }

  get testing() {
    if (!this.active || !this.testEnd || this.testEnd <= this.ctx.currentTime) return ''
    return this.testEnd - this.ctx.currentTime > sideSeconds ? 'left' : 'right'
  }

  get testVolume() {
    if (!this.settings || this.settings.muted) return 0
    return clamp(Math.max(this.settings.volume, this.settings.ambientVolume) / 100)
  }

  testSurround() {
    if (!this.active || this.channels !== 6 || !this.testVolume || this.testing) return false
    this.testEnd = this.ctx.currentTime + 2 * sideSeconds
    this.testLevel = this.testVolume
    this.send({type: 'test', level: this.testLevel})
    return true
  }

  stopTest(immediate = false) {
    if (!this.testEnd) return
    this.testEnd = 0
    this.send?.({type: 'test', level: 0, immediate})
  }

  async setup(ctx) {
    if (ctx.audioWorklet) {
      try {
        await ctx.audioWorklet.addModule(import.meta.url)
        return true
      } catch {
        // Older browsers and insecure LAN previews may lack worklet support.
      }
    }
    return false
  }

  attach(ctx, channels, worklet, mix = channels) {
    let node, send
    if (worklet) {
      node = new AudioWorkletNode(ctx, 'hearth', {
        numberOfInputs: 0, numberOfOutputs: 1, outputChannelCount: [channels]
      })
      send = data => node.port.postMessage(data)
    } else {
      node = ctx.createScriptProcessor(2048, 0, channels)
      const synth = new Soundscape(ctx.sampleRate, channels)
      const output = new Array(channels)
      node.onaudioprocess = ({outputBuffer}) => {
        for (let n = 0; n < channels; n++) output[n] = outputBuffer.getChannelData(n)
        synth.render(output)
      }
      send = data => synth.receive(data)
    }
    if (channels !== mix) send({type: 'output', channels: mix})
    node.connect(ctx.destination)
    this.node = node
    this.send = send
    this.sourceChannels = channels
    this.outputChannels = mix
  }

  async connect(ctx) {
    try {
      const worklet = await this.setup(ctx)
      if (this.ctx !== ctx) return
      // Web Audio fixes the source width at creation. On a capable device
      // keep one six-channel source and silence the extra outputs in stereo.
      // Layout changes then preserve the playing storm and every live voice.
      const out = ctx.destination
      this.preference = this.settings?.output ?? 'auto'
      if (out?.maxChannelCount >= 6) {
        try {
          return this.attach(ctx, 6, worklet, selectChannels(out, this.preference))
        } catch {
          selectChannels(out, 'stereo')
        }
      }
      if (worklet) {
        try { return this.attach(ctx, 2, true) } catch {}
      }
      this.attach(ctx, 2, false)
    } catch (error) {
      // A broken graph needs a new context. A blocked resume only needs
      // another gesture and can keep its existing graph.
      if (this.ctx === ctx) this.ctx = this.ready = null
      if (ctx.state !== 'closed') ctx.close().catch(() => {})
      throw error
    }
  }

  async unlock() {
    if (this.active) return true
    // On some consoles a gamepad can navigate the page while the browser
    // keeps resume() pending. Don't queue a promise for every stick repeat.
    if (this.starting && navigator.userActivation?.isActive === false) return false
    this.starting = true
    try {
      if (!this.ctx || this.ctx.state === 'closed') {
        const Context = window.AudioContext || window.webkitAudioContext
        if (!Context) return false
        this.ctx = new Context()
        this.node = this.send = null
        this.testEnd = 0
        this.unlocked = false
        this.ready = this.connect(this.ctx)
      }
      const ctx = this.ctx
      await Promise.all([this.ready, ctx.resume()])
      if (this.ctx !== ctx) return false
      this.unlocked = true
      if (this.hidden) this.suspend()
      else this.sync()
      return this.active
    } catch {
      return false
    } finally {
      this.starting = false
    }
  }

  update(state, settings) {
    this.state = state
    this.settings = settings
    if (!this.active) return
    const preference = settings.output ?? 'auto'
    if (this.preference !== preference) {
      this.stopTest()
      this.preference = preference
      if (this.sourceChannels === 6) {
        const channels = selectChannels(this.ctx.destination, preference)
        if (channels !== this.outputChannels) {
          this.send({type: 'output', channels})
          this.outputChannels = channels
        }
      }
    }
    if (this.testEnd && this.ctx.currentTime >= this.testEnd) this.testEnd = 0
    if (this.testEnd && this.testVolume !== this.testLevel) this.stopTest(true)
    if (this.ctx.currentTime >= this.next || this.idle !== this.silent) this.sync()
  }

  get silent() {
    const {paused, fade, remaining} = this.state
    const {muted, volume, ambience, ambientVolume} = this.settings
    // New wood has fuel while still falling. Wake before its first impact,
    // even when the grate is cold and the flames have yet to catch.
    const hearth = volume > 0 && remaining !== 0
    const outside = ambientVolume > 0 && ambience !== 'off'
    return muted || paused || fade === 0 || !(hearth || outside)
  }

  sync() {
    if (!this.active || !this.state || !this.settings) return
    const {fire, coals, air, boost, fade = 1} = this.state
    const {volume, ambience, ambientVolume} = this.settings
    this.idle = this.silent
    this.next = this.idle ? Infinity : this.ctx.currentTime + 0.05
    this.send({
      fire, coals, air, boost, ambience,
      gain: clamp(volume / 100),
      env: clamp(ambientVolume / 100),
      master: this.idle ? 0 : fade
    })
  }

  event(type, strength = 1, pan = 0) {
    if (!this.active || !this.settings?.volume || this.silent) return
    // Restart emits synchronously, before the next frame's mix update.
    if (this.idle) this.sync()
    this.send({type, strength: clamp(strength), pan: clamp(pan, -1, 1)})
  }

  suspend() {
    this.stopTest(true)
    this.hidden = true
    if (this.unlocked) this.ctx.suspend().catch(() => {})
  }

  resume() {
    this.hidden = false
    if (this.unlocked) this.ctx.resume().then(() => this.sync()).catch(() => {})
  }
}
