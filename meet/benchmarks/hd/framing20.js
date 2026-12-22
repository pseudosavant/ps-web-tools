// Lab only. Pan inside the already received field of view. Eye coordinates,
// crop center, margin and speed all use fractions of the original image width.
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))

export function tracker({ width = 9/16, wait = 1.2, threshold = .04,
  speed = .06, smoothing = 1.05 } = {}) {
  if (!(width > 0 && width <= 1 && speed > 0 && smoothing > 0 && threshold > 0 && wait >= 0)) {
    throw RangeError('Invalid field of view or motion policy')
  }
  let center = .5, goal = .5, velocity = 0, filtered
  let previous, stamp, began, direction = 0, active = false
  function stop() {
    active = false
    direction = 0
    goal = center
  }
  const bound = x => clamp(x, width/2, 1-width/2)
  // Pass [] for a missed detection and omit faces on frames between samples.
  // No identity matching. A group or an implausible detection stops following.
  return (now, faces) => {
    if (!Number.isFinite(now) || now < previous) throw RangeError('Expected monotonic seconds')
    const dt = Math.min(.1, now - (previous ?? now))
    previous = now
    if (now-stamp > .45) {
      stop()
      filtered = undefined
      velocity = 0
    }
    if (faces !== undefined) {
      const f = faces.length === 1 ? faces[0] : null
      if (!f || !(f.score >= .75 && f.l <= f.x && f.x <= f.r && f.x >= 0 && f.x <= 1 && f.r-f.l <= width)) {
        stop()
        filtered = undefined
        velocity = 0
      } else {
        const elapsed = now - stamp
        stamp = now
        filtered = filtered === undefined ? f.x : filtered+(f.x-filtered)*(1-Math.exp(-elapsed/.3))
        const error = bound(filtered)-center
        const sign = Math.sign(error)
        if (active && (sign !== direction || Math.abs(error) < .008)) stop()
        if (!active) {
          // Require continuous evidence on the same side of the current view.
          const qualifies = Math.abs(error) >= threshold && directionOf(f.x, center, threshold) === sign
          if (!qualifies) stop()
          else {
            if (direction !== sign) began = now
            direction = sign
            active = now-began >= wait-1e-8
          }
        }
        if (active) goal = bound(filtered)
      }
    }
    const wanted = clamp((goal-center)/smoothing,-speed,speed)
    velocity += clamp(wanted-velocity, -dt*.16, dt*.16)
    const next = bound(center+dt*velocity)
    center = Math.abs(goal-center) < Math.abs(next-center) ? goal : next
    if (center === goal) velocity = 0
    // CSS object-position is relative to the excess width, not the whole frame.
    const position = width === 1 ? .5 : (center-width/2)/(1-width)
    return { center, position:clamp(position,0,1) }
  }
}

function directionOf(x, center, threshold) {
  return Math.abs(x-center) >= threshold ? Math.sign(x-center) : 0
}

// A conservative horizontal span for a landscape frame. Unknown consumers,
// a full-frame preview, and a full-frame viewer each cancel the optimization.
// These calculations never authorize transmitting unprocessed camera pixels.
export function visibleSpan(views, { halo=0, bins=0 }={}) {
  if (!views.length || !Number.isFinite(halo) || halo<0 || !Number.isSafeInteger(bins) || bins<0) return 1
  let left = 1, right = 0
  for (const view of views) {
    const { width, center=.5 } = view ?? {}
    if (!Number.isFinite(width) || !Number.isFinite(center) ||
        !(width>0 && width<1 && center>=width/2 && center<=1-width/2)) return 1
    left = Math.min(left,center-width/2-halo)
    right = Math.max(right,center+width/2+halo)
  }
  if (bins) {
    left = Math.floor(left*bins)/bins
    right = Math.ceil(right*bins)/bins
  }
  return Math.min(1,right)-Math.max(0,left)
}
