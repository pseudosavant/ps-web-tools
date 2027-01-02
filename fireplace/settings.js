const storageKey = 'fireplace.room'
// A full bookmark uses the default room for any omitted fields.
const preset1 = Object.freeze({
  scene: 'brick', look: 'natural', mode: 'endless', speed: '1', duration: 30,
  intensity: 40, airflow: 5, smoke: 50, distortion: 10, zoom: 100, brightness: 100,
  frameX: 50, frameY: 37, mouse: false,
  muted: false, volume: 20, output: 'auto', ambience: 'quiet', ambientVolume: 5,
  quality: 'balanced', scale: 100, auto: true, aa: 'auto', diagnostics: false, timer: 0
})
// Preserve links where the original Brick scene was implicit.
export const defaults = Object.freeze({...preset1,scene:'evergreen'})
export const scenes = Object.freeze({
  evergreen:'Evergreen', brick:'Brick', stone:'Stone', steel:'Steel', stove:'Stove'
})

const ranges = {
  duration: [5, 180], intensity: [0, 100], airflow: [0, 100], smoke: [0, 100], distortion: [0, 100],
  zoom: [100, 450], frameX: [0, 100], frameY: [0, 100], brightness: [50, 150], volume: [0, 100],
  ambientVolume: [0, 100], scale: [25, 100], timer: [0, 240]
}
const choices = {
  scene: Object.keys(scenes),
  look: ['natural', 'cinema', 'vivid', 'ink', 'cel', 'noir', 'flame-noir'],
  mode: ['endless', 'realistic', 'wind'],
  speed: ['1', '10'],
  output: ['auto', 'stereo', 'surround'],
  ambience: ['quiet', 'off', 'rain', 'storm', 'wind'],
  quality: ['performance', 'balanced', 'quality'],
  aa: ['auto', 'fxaa', 'msaa', 'off']
}

// At 450% zoom on a 4K TV, a whole percent can move the image 134 pixels.
export function framePercent(value) {
  return Math.max(0, Math.min(100, Math.round(value * 100) / 100))
}

const isFraming = key => key === 'frameX' || key === 'frameY'

function settingValue(key, value) {
  if (ranges[key]) {
    if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return
    const [min, max] = ranges[key]
    const number = Number(value)
    if (!Number.isFinite(number)) return
    return isFraming(key) ? framePercent(number) : Math.min(max, Math.max(min, Math.round(number)))
  }
  if (choices[key]) return choices[key].includes(value) ? value : undefined
  if (value === true || value === 'true' || value === '1' || value === 1) return true
  if (value === false || value === 'false' || value === '0' || value === 0) return false
}

export function readSettings(url = location.href) {
  const params = new URL(url).searchParams
  const complete = params.get('preset') === '1'
  const result = { ...defaults, ...(complete ? preset1 : {}) }
  let saved
  // Complete bookmarks define every setting. Short queries override only
  // the valid fields they supply. Never resume a timer from local storage.
  if (!complete) {
    try { saved = JSON.parse(localStorage.getItem(storageKey)) } catch {}
  }
  for (const key of Object.keys(defaults)) {
    const local = key === 'timer' ? undefined : saved?.[key]
    result[key] = settingValue(key,params.get(key)) ?? settingValue(key,local) ?? result[key]
  }
  return result
}

export function sceneURL(settings, address = location.href) {
  const url = new URL(address)
  url.hash = ''
  url.search = '?preset=1'
  for (const key of Object.keys(defaults)) {
    const value = isFraming(key) ? framePercent(settings[key]) : settings[key]
    if (value !== preset1[key]) url.searchParams.set(key, value)
  }
  return url.href
}

let pending, lastWrite = -Infinity
export function bookmark(settings, flush = false) {
  // Collapse slider and pinch input. Replacing the entry preserves Back
  // navigation and avoids hitting browser limits on History writes.
  clearTimeout(pending)
  const wait = lastWrite + 350 - performance.now()
  if (!flush && wait > 0) {
    pending = setTimeout(() => bookmark(settings), wait)
    return
  }
  const url = sceneURL(settings)
  if (url === location.href) return
  try {
    history.replaceState(history.state, '', url)
    lastWrite = performance.now()
  } catch {
    // Embedded browsers may prohibit history changes. Copy link still works.
  }
}

export function saveSettings(settings) {
  // The sleep timer is per session. A saved link can still schedule it explicitly.
  try { localStorage.setItem(storageKey, JSON.stringify({ ...settings, timer: 0 })) } catch {}
}

// Scale represents a pixel budget. 25% halves each dimension.
export function dimensions(width, height, dpr, percent, maxSide = 8192) {
  const scale = Math.min(dpr * Math.sqrt(percent / 100), maxSide / Math.max(width, height),
    Math.sqrt(16777216 / (width * height)))
  return [Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale))]
}

export class Resolution {
  constructor(settings) {
    this.settings = settings
    this.reset()
  }

  reset() {
    this.scale = this.settings.scale
    this.lastStall = false
    this.aaLimited = false
    this.aaSlow = 0
    this.good = this.slow = this.trial = 0
    this.wait = 9
    this.cooldown = 1
    this.baseline = this.hold = 0
  }

  // Sample once per second. React to large drops immediately and give
  // smaller dips time to resolve. A failed probe returns to the last
  // stable size, then waits longer before spending more pixels again.
  sample(fps, smoothing = 'off', stall = false) {
    // A lone asset upload or OS pause can dominate an otherwise smooth
    // second. Count recurring stalls as load, even on very slow devices.
    const isolated = stall && !this.lastStall
    this.lastStall = stall
    if (this.cooldown > 0) {
      this.cooldown--
      return false
    }
    if (isolated) {
      this.good = this.slow = this.aaSlow = 0
      return false
    }
    // Give Auto its own frame budget, even with a fixed pixel count.
    // Recheck at the same size without AA before considering any cuts.
    // Latch the decision until a graphics change to avoid reallocating
    // large buffers every time the frame rate recovers.
    if (this.settings.aa === 'auto' && !this.aaLimited && smoothing !== 'off') {
      this.aaSlow = fps < 56 ? this.aaSlow + 1 : 0
      if (this.aaSlow < 2) return false
      this.aaLimited = true
      this.cooldown = 1
      return true
    }
    this.aaSlow = 0
    if (!this.settings.auto) return false
    const previous = this.scale
    // A TV or browser can cap presentation below 60 Hz. If two pixel
    // reductions buy no extra frames, restore the sharper picture. Retry
    // only when the frame rate changes enough to indicate a new load.
    if (this.hold && Math.abs(fps - this.hold) < 3) return false
    this.hold = 0
    if (this.baseline && Math.abs(fps - this.baseline) >= 2.5) this.baseline = 0
    if (this.trial && --this.trial === 0) this.wait = 9
    this.good = fps >= 57 ? this.good + 1 : 0
    this.slow = fps < 53 ? this.slow + 1 : 0
    if (fps < 40 || (fps < 48 && this.slow >= 2) || this.slow >= 4) {
      if (this.trial) this.wait = Math.min(180, Math.max(45, this.wait * 2))
      const lower = this.trial && fps >= 40 ? this.stable : Math.floor(previous * Math.max(.52, fps / 59))
      if (this.trial || fps < 28) this.baseline = 0
      else if (!this.baseline && previous > 25) {
        this.baseline = fps
        this.sharp = previous
        this.cuts = 0
      }
      if (this.baseline && (this.cuts >= 2 || previous === 25)) {
        this.hold = fps
        this.scale = this.sharp
        this.baseline = 0
      } else {
        this.scale = Math.max(25, lower)
        if (this.baseline) this.cuts++
      }
      this.trial = this.slow = 0
    } else if (this.good >= this.wait && previous < this.settings.scale) {
      this.baseline = 0
      this.stable = previous
      this.trial = 30
      this.scale = Math.min(this.settings.scale, Math.ceil(previous * 1.12))
      this.good = 0
    }
    if (previous === this.scale) return false
    this.cooldown = 1
    return true
  }
}

// Match the reported frame rate and 95th percentile to the same sample.
// A high average can otherwise hide a noticeably uneven cadence on a TV.
export class FrameMeter {
  constructor() {
    this.intervals = new Float32Array(512)
    this.reset()
  }

  reset() {
    this.fps = this.p95 = this.elapsed = this.count = 0
    this.stall = false
  }

  sample(delta) {
    this.intervals[this.count++] = delta * 1000
    this.elapsed += delta
    if (this.elapsed < 1 && this.count < this.intervals.length) return false
    this.fps = this.count / this.elapsed
    const sorted = this.intervals.subarray(0, this.count).sort()
    this.p95 = sorted[Math.ceil(.95 * this.count) - 1]
    // Keep the reported statistics raw. Only flag a stall when the
    // remaining intervals would have met Auto's frame rate target.
    const longest = sorted[this.count - 1] * .001
    this.stall = this.fps < 56 && longest > .12 &&
      (this.count === 1 || this.count - 1 >= 56 * (this.elapsed - longest))
    this.elapsed = this.count = 0
    return true
  }
}
