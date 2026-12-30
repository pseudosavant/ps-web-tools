const storageKey = 'fireplace.room'
// Published bookmarks use these values for any fields left out of preset 1.
// Keep this baseline stable if the default scene changes in a later version.
const preset1 = Object.freeze({
  scene: 'brick', look: 'natural', mode: 'endless', duration: 30,
  intensity: 65, airflow: 55, zoom: 100, brightness: 100,
  frameX: 50, frameY: 37,
  muted: false, volume: 65, ambience: 'quiet', ambientVolume: 23,
  quality: 'balanced', scale: 100, auto: true, diagnostics: false, timer: 0
})
export const defaults = preset1

const ranges = {
  duration: [5, 180], intensity: [0, 100], airflow: [0, 100],
  zoom: [100, 450], frameX: [0, 100], frameY: [0, 100], brightness: [50, 150], volume: [0, 100],
  ambientVolume: [0, 100], scale: [25, 100], timer: [0, 240]
}
const choices = {
  scene: ['brick', 'stone', 'steel', 'stove'],
  look: ['natural', 'cinema', 'vivid', 'ink'],
  mode: ['endless', 'realistic', 'wind'],
  ambience: ['quiet', 'off', 'rain', 'storm', 'wind'],
  quality: ['performance', 'balanced', 'quality']
}

export function readSettings(url = location.href) {
  const params = new URL(url).searchParams
  const result = { ...defaults, ...(params.has('preset') ? preset1 : {}) }
  let saved
  // Shared links represent complete scenes, including values left at their defaults.
  if (!params.has('preset')) {
    try { saved = JSON.parse(localStorage.getItem(storageKey)) } catch {}
  }
  for (const key of Object.keys(defaults)) {
    const value = params.get(key) ?? saved?.[key]
    if (value == null || value === '') continue
    if (ranges[key]) {
      const [min, max] = ranges[key]
      if (isFinite(Number(value))) result[key] = Math.min(max, Math.max(min, Math.round(Number(value))))
    } else if (choices[key]) {
      if (choices[key].includes(value)) result[key] = value
    } else if (['true','false','1','0'].includes(String(value))) {
      result[key] = String(value) === 'true' || String(value) === '1'
    }
  }
  return result
}

export function sceneURL(settings, address = location.href) {
  const url = new URL(address)
  url.hash = ''
  url.search = '?preset=1'
  for (const key of Object.keys(defaults)) {
    if (settings[key] !== preset1[key]) url.searchParams.set(key, settings[key])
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
    this.good = this.slow = this.trial = 0
    this.wait = 9
    this.cooldown = 1
  }

  // Sample once per second. React to large drops immediately and give
  // smaller dips time to resolve. A failed probe returns to the last
  // stable size, then waits longer before spending more pixels again.
  sample(fps) {
    if (!this.settings.auto) return false
    if (this.cooldown > 0) {
      this.cooldown--
      return false
    }
    const previous = this.scale
    if (this.trial && --this.trial === 0) this.wait = 9
    this.good = fps >= 57 ? this.good + 1 : 0
    this.slow = fps < 53 ? this.slow + 1 : 0
    if (fps < 40 || (fps < 48 && this.slow >= 2) || this.slow >= 4) {
      if (this.trial) this.wait = Math.min(180, Math.max(45, this.wait * 2))
      const lower = this.trial && fps >= 40 ? this.stable : Math.floor(previous * Math.max(.52, fps / 59))
      this.scale = Math.max(25, lower)
      this.trial = this.slow = 0
    } else if (this.good >= this.wait && previous < this.settings.scale) {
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
  }

  sample(delta) {
    this.intervals[this.count++] = delta * 1000
    this.elapsed += delta
    if (this.elapsed < 1 && this.count < this.intervals.length) return false
    this.fps = this.count / this.elapsed
    const sorted = this.intervals.subarray(0, this.count).sort()
    this.p95 = sorted[Math.ceil(.95 * this.count) - 1]
    this.elapsed = this.count = 0
    return true
  }
}
