// Horizontal movement in fractions of the incoming frame, with time in seconds.
// The sender's image and the tile's zoom never change.
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x))
const epsilon = 1e-7

export function fieldOfView(vw, vh, w, h) {
  if (![vw, vh, w, h].every(Number.isFinite) || vw < 320 || vh < 180 || vh / vw < .4 ||
      vh > vw || Math.min(w, h) < 220) return null
  const width = w * vh / (h * vw)
  return width >= .45 && width <= .88 ? { width, ratio: vh / vw } : null
}

function singleFace(faces, width) {
  if (faces.length !== 1) return null
  const face = faces[0]
  const { x, l, r, score } = face
  if (![x, l, r, score].every(Number.isFinite) || score < .75 || score > 1 ||
      x < 0 || x > 1 || x < l || x > r || r - l < .1 || r - l > width) return null
  return face
}

function ease(t, braking) {
  // Match velocity when slowing early. A normal glide starts and ends at rest.
  if (braking) return t * (2 + t * t * (t - 2))
  return clamp(t * t * t * (10 + t * (6 * t - 15)), 0, 1)
}

export function positionAt({ position, motion, at }, now) {
  if (!motion) return position
  const { from, to, elapsed, duration, braking } = motion
  const t = clamp((elapsed + clamp(now - at, 0, .65)) / duration, 0, 1)
  return from + (to - from) * ease(t, braking)
}

// Keep eye coordinates and all detector history in the worker. Only a bounded
// CSS motion plan crosses back to the player. See benchmarks/hd/framing21.md.
export function schedule(width, initial = .5) {
  if (!(width >= .45 && width <= .88)) throw RangeError('Invalid camera crop')
  if (!(initial >= 0 && initial <= 1)) throw RangeError('Invalid starting position')
  // Permit the whole crop range. A centered square on a 16:9 camera
  // hides almost 22% on each side, even for a fully visible face.
  const edge = width / 2
  const bound = x => clamp(x, edge, 1 - edge)
  const css = x => clamp((x - width / 2) / (1 - width), 0, 1)
  const samples = []
  let center = bound(width / 2 + initial * (1 - width))
  let pan, holdUntil = -Infinity
  let prior, last, began, lastSeen = -Infinity, direction = 0
  let confirmed = false, latest = -Infinity, wasGroup = -Infinity, idleSince

  // Center the eyes when possible. A close or asymmetric face may instead
  // need the crop shifted slightly to make room for both cheeks.
  function target(face) {
    const room = Math.min(.06 * width, (width - (face.r - face.l)) / 2)
    return bound(clamp(face.x, face.r - edge + room, face.l + edge - room))
  }

  // Compare with the visible crop BEFORE limiting travel to the source.
  // A wide tile can need a very small correction for a badly clipped face.
  function urgency(face, now) {
    if (!face || Math.abs(target(face) - center) < .004) return -1
    const offset = Math.abs(face.x - center) / width
    const margin = Math.min(face.l - center + edge, center + edge - face.r) / width
    // The middle 46% is quiet unless a cheek is at risk. Resist repeating
    // a small adjustment after settling, but never hold a clipped view.
    if ((offset <= .23 && margin >= .06) || (now < holdUntil && margin >= 0)) return -1
    const t = clamp(Math.max((offset - .23) / .27, (.06 - margin) / .08), 0, 1)
    return t * t * (3 - 2 * t)
  }

  function stop(now) {
    if (pan) holdUntil = now + 1.6
    pan = null
    direction = 0
    samples.length = 0
  }

  function observe(now, face) {
    if (!face) {
      stop(now)
      prior = null
      return
    }
    const approach = prior && pan ? pan.sign * (prior.x - face.x) : 0
    if (prior && (Math.abs(prior.x - face.x) > .12 ||
        Math.abs(Math.log((face.r - face.l) / (prior.r - prior.l))) > .5)) stop(now)
    prior = { x: face.x, l: face.l, r: face.r }
    const dx = target(face) - center
    if (pan) {
      // Never chase a moving destination. Brake gently when the person
      // returns early, and stop immediately on conflicting observations.
      const gap = pan.sign * dx
      const returning = approach > .015 && gap < Math.min(.068, .022 + approach)
      const close = gap < .025 && Math.abs(pan.target - center) > .03
      if (gap < -.01) stop(now)
      else if (!pan.braking && pan.duration - pan.elapsed >= .4 && (returning || close)) {
        const t = pan.elapsed / pan.duration
        const v = (pan.target - pan.start) * 30 * t * t * (1 - t) * (1 - t) / pan.duration
        const drift = Math.min(.2 * Math.abs(v), Math.abs(pan.target - center))
        if (drift < .0001) stop(now)
        else pan = { sign: pan.sign, start: center, target: center + pan.sign * drift,
          elapsed: 0, duration: 2 * drift / Math.abs(v), braking: true }
      }
      return
    }
    const priority = urgency(face, now)
    if (priority < 0) return stop(now)
    const sign = Math.sign(dx)
    if (sign !== direction) {
      samples.length = 0
      began = now
      direction = sign
    }
    samples.push(center + dx)
    if (samples.length > 15) samples.shift()
    // Even at the edge, ignore a momentary lean or a single bad detection.
    const delay = 1.2 - .8 * priority
    if (now - began < delay - epsilon || samples.length < 3) return
    const sorted = [...samples].sort((a, b) => a - b)
    const median = (sorted[sorted.length >> 1] + sorted[(sorted.length - 1) >> 1]) * .5
    const duration = 1.6 - .65 * priority
    pan = { sign, start: center, target: median, elapsed: 0, duration, braking: false }
    direction = 0
    samples.length = 0
  }

  function advance(now) {
    const dt = now - (last ?? now)
    last = now
    if (!pan) return
    pan.elapsed += Math.min(dt, .08)
    const t = Math.min(1, pan.elapsed / pan.duration)
    center = pan.start + (pan.target - pan.start) * ease(t, pan.braking)
    if (t === 1) stop(now)
  }

  return (now, probe, verify) => {
    if (!Number.isFinite(now) || now < last) throw RangeError('Expected monotonic seconds')
    // Match the player's interpolation, including its limit on stale motion.
    if (pan) {
      const until = Math.min(now, last + .65 - epsilon)
      for (let t = last + .075; t < until; t += .075) advance(t)
      if (now > until) advance(until)
    }
    if (now - lastSeen > .65) observe(now, null)
    advance(now)

    // Confirm with a larger image before starting and throughout each move.
    const small = pan ? null : probe()
    // A missed small detection during confirmation is common near an edge.
    // Require a fresh, larger detection to keep the pending correction.
    const checking = !small || (direction !== 0 && !small.length)
    const faces = checking ? verify() : small
    let face = singleFace(faces, width)
    const far = urgency(face, now) >= 0
    if (faces.length > 1) wasGroup = now
    if (checking) {
      latest = now
      confirmed = !!face
    } else if (!face || now - latest >= 1.2 - epsilon) confirmed = false
    if (!checking && far && !confirmed && now - wasGroup >= 2) {
      const check = verify()
      const found = singleFace(check, width)
      if (check.length > 1) wasGroup = now
      confirmed = found && Math.abs(found.x - face.x) < .04
      latest = now
      face = found
    }
    const valid = confirmed && now - wasGroup >= 2 && face
    if (valid) lastSeen = now
    observe(now, valid)
    const busy = direction !== 0 || !!pan
    if (busy || far || now < holdUntil) idleSince = undefined
    else idleSince ??= now
    // Confirm urgent shifts promptly and check for reversals while moving.
    const fast = pan ? pan.duration <= 1.3 : direction !== 0 && urgency(face, now) > .01
    const next = fast ? .2 : busy ? .4 : now - idleSince >= 2.4 - epsilon ? 1.6 : .8
    const motion = pan && { from: css(pan.start), to: css(pan.target), elapsed: pan.elapsed,
      duration: pan.duration, braking: pan.braking }
    return { at: now, position: css(center), motion, next }
  }
}
