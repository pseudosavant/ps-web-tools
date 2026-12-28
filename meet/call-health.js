// Transient evidence for the person in this tab. No further getStats calls,
// timers, device queries, pixel reads or messages to the other participants.
const memory = new WeakMap()
const lifetime = 120000
const reasons = new Set(['online', 'offline', 'visible', 'hidden', 'resume', 'discovery',
  'verification', 'connection', 'cameraInterrupted', 'micInterrupted', 'playbackRestart'])
const count = n => Number.isInteger(n) && n >= 0 && n < 100000 ? n : 0

function peak(previous, value, max) {
  return Number.isFinite(value) && value >= 0 && value <= max
    ? Math.max(previous ?? 0, Math.round(value)) : previous
}

function track(row, key, value) {
  // Null means the browser or source did not provide comparable counters.
  if (typeof value !== 'boolean') return
  const metric = row[key] ??= { reporting: 0, advancing: 0 }
  metric.reporting++
  if (value) metric.advancing++
}

function trim(rows, now, limit) {
  while (rows.length > limit || (rows.length && rows[0].at < now - lifetime)) rows.shift()
}

function timeline(rows, now) {
  return rows.filter(row => row.at >= now - lifetime)
    .map(({ at, ...fields }) => ({ secondsAgo: Math.round((now - at) / 1000), ...fields }))
}

// Only read the closed set of sanitized values we wrote ourselves. Never call
// a method or serialize arbitrary fields on a caller-supplied object.
export function recentHealth(history) {
  const state = memory.get(history)
  if (!state) return
  const now = state.clock()
  return structuredClone({ samples: timeline(state.samples, now), events: timeline(state.events, now) })
}

export class CallHealth {
  #prior
  #since = -Infinity
  #poor = 0
  #flat = 0
  #hint = ''
  #interrupted = new Set()

  constructor(clock = () => performance.now()) {
    memory.set(this, { clock, samples: [], events: [] })
  }

  clear() {
    memory.delete(this)
    this.#prior = undefined
    this.#interrupted.clear()
    this.#hint = ''
  }

  mark(kind) {
    const state = memory.get(this)
    if (!state || !reasons.has(kind)) return
    const now = state.clock()
    if (kind === 'hidden' || kind === 'resume' || kind === 'offline') {
      this.#since = -Infinity
      this.#prior = undefined
      this.#hint = ''
    }
    const last = state.events.at(-1)
    if (last?.kind === kind && now - last.at < 1500) return
    state.events.push({ at: now, kind })
    trim(state.events, now, 48)
  }

  interruptions(kinds) {
    if (!memory.has(this)) return
    for (const kind of ['camera', 'audio']) {
      if (!kinds?.has(kind)) this.#interrupted.delete(kind)
      else if (!this.#interrupted.has(kind)) {
        this.#interrupted.add(kind)
        this.mark(kind === 'camera' ? 'cameraInterrupted' : 'micInterrupted')
      }
    }
  }

  get hint() {
    const state = memory.get(this)
    return state && state.clock() - this.#since < 5000 ? this.#hint : ''
  }

  observe(connections, playback, progress, currentTime = Date.now()) {
    const state = memory.get(this)
    if (!state) return
    if (count(playback?.restarts)) this.mark('playbackRestart')
    const now = state.clock()
    const elapsed = now - this.#since
    if (elapsed < 1000) return
    this.#since = now
    if (elapsed > 4500) {
      this.#poor = this.#flat = 0
      this.#prior = undefined
    }
    const row = { at: now, connected: 0, reconnecting: 0, stale: 0, rttMs: null, jitterMs: null, lossPct: null,
      cpuLimited: 0, bandwidthLimited: 0, presenting: count(playback?.presenting), playbackBlocked: playback?.blocked === true }
    const before = this.#prior
    if (progress && Number.isSafeInteger(progress.submitted) && Number.isSafeInteger(progress.presented)) {
      if (before?.source === progress && progress.submitted >= before.input && progress.presented >= before.output) {
        row.effectInput = progress.submitted > before.input
        row.effectOutput = progress.presented > before.output
      }
      this.#prior = { source: progress, input: progress.submitted, output: progress.presented }
    } else this.#prior = undefined

    for (const stats of connections.values()) {
      if (stats?.state !== 'connected') {
        row.reconnecting++
        continue
      }
      row.connected++
      const age = currentTime - stats.sampledAt
      if (!(age >= 0 && age < 4000)) {
        row.stale++
        continue
      }
      row.rttMs = peak(row.rttMs, stats.rttMs, 60000)
      row.jitterMs = peak(row.jitterMs, stats.audioJitterMs, 60000)
      row.lossPct = peak(row.lossPct, stats.audioLossPct, 100)
      const send = stats.sending, receive = stats.receiving
      if (send?.limitation === 'cpu') row.cpuLimited++
      if (send?.limitation === 'bandwidth') row.bandwidthLimited++
      track(row, 'source', send?.sourceChanged)
      track(row, 'encode', send?.framesChanged)
      track(row, 'send', send?.transportChanged)
      track(row, 'receive', receive?.transportChanged)
      track(row, 'decode', receive?.framesChanged)
    }
    state.samples.push(row)
    trim(state.samples, now, 120)
    // Avoid attributing network symptoms to a particular person. A quiet or
    // intentionally paused camera alone is never evidence of an encoder fault.
    const stalled = row.source?.advancing && row.encode?.reporting && !row.encode.advancing &&
      !row.cpuLimited && !row.bandwidthLimited
    this.#flat = stalled ? this.#flat + 1 : 0
    this.#poor = row.lossPct >= 5 || row.jitterMs >= 60 || row.rttMs >= 500 ? this.#poor + 1 : 0
    this.#hint = this.#poor >= 3 ? 'network' : this.#flat >= 4 ? 'camera' : ''
  }
}
