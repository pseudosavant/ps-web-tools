// Pan within the already received image. Units are seconds and fractions
// of source width. A pan has one destination. We never follow individual
// camera frames or ask the sender to zoom.
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x))
const epsilon = 1e-7
export const viewerPolicy = Object.freeze({maxOffset:.09, idle:1.6, curve:'quintic', verifyMotion:true, smoothStop:true, minFace:.1})

// The middle third of a cruise has constant speed. Ease velocity in and
// out on either side so both speed and acceleration are zero at rest.
function ease(t,curve) {
  if (curve==='quintic') return clamp(t*t*t*(10+t*(6*t-15)),0,1)
  if (curve==='cubic') return t*t*(3-2*t)
  if (curve==='brake') return t*(2+t*t*(t-2))
  if (t>=1/3 && t<=2/3) return 1.5*t-.25
  const u=3*Math.min(t,1-t)
  const edge=.5*u*u*u*(1-.5*u)
  return t<.5?edge:1-edge
}

export function cropWidth(videoWidth, videoHeight, tileWidth, tileHeight) {
  if (![videoWidth, videoHeight, tileWidth, tileHeight].every(x => Number.isFinite(x) && x > 0)) return 1
  return Math.min(1, tileWidth * videoHeight / (tileHeight * videoWidth))
}

export function singleFace(faces, width, minFace=.05) {
  const f = Array.isArray(faces) && faces.length === 1 ? faces[0] : null
  if (!f || ![f.x, f.l, f.r, f.score].every(Number.isFinite) || f.score < .75 || f.score > 1 ||
      f.x < 0 || f.x > 1 || f.x < f.l || f.x > f.r || f.r-f.l < minFace || f.r-f.l > width) return null
  return f
}

export function tracker({ width = 9/16, wait = 1.2, threshold = .04, slack = .012,
  speed = .055, pause = 1.6, maxTravel = .18, coast = .12, maxOffset = .5, curve = 'cubic', smoothStop = false } = {}) {
  if (![width, wait, threshold, slack, speed, pause, maxTravel, coast, maxOffset].every(Number.isFinite) ||
      width <= 0 || width > 1 || wait < .4 || threshold <= 0 || threshold >= .5 ||
      slack < 0 || slack >= threshold || speed <= 0 || pause < 0 || maxTravel <= 0 || coast <= 0 ||
      maxOffset <= 0 || maxOffset > .5 || !['cubic','cruise','quintic'].includes(curve)) {
    throw RangeError('Invalid field of view or motion policy')
  }
  const edge = Math.max(width/2,.5-maxOffset)
  const bound = x => clamp(x,edge,1-edge)
  const css = x => width === 1 ? .5 : clamp((x-width/2)/(1-width),0,1)
  const deadBand = Math.max(threshold, width*.065)
  let center = .5, pan, available = maxTravel, holdUntil = -Infinity
  let seen = -Infinity, prior, last, began, direction = 0
  const samples = []

  function stop(now) {
    if (pan) holdUntil = now+pause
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
    const approach = prior && pan ? pan.sign*(prior.x-face.x) : 0
    const changed = prior && (Math.abs(prior.x-face.x) > .12 ||
      Math.abs(Math.log((face.r-face.l)/(prior.r-prior.l))) > .5)
    seen = now
    prior = { x:face.x, r:face.r, l:face.l }
    if (changed) stop(now)
    const dx = bound(face.x)-center
    if (pan) {
      // Let it settle once. A turn back toward the center can cancel it,
      // but a continuing shift cannot silently extend the planned motion.
      const gap=pan.sign*dx
      const returning=approach>.015 && gap<Math.min(.068,.022+approach)
      const close=gap<.025 && Math.abs(pan.target-center)>.03
      if (gap < -.01) stop(now)
      else if (smoothStop && pan.curve==='quintic' && pan.duration-pan.elapsed>=.4 && (returning || close)) {
        // A continuous return can slow down earlier. Preserve the current
        // velocity, then ease to rest in one sampling period. Never brake
        // past the planned target or coast through a lost or second face.
        const t=pan.elapsed/pan.duration
        const v=(pan.target-pan.start)*30*t*t*(1-t)*(1-t)/pan.duration
        const drift=Math.min(.2*Math.abs(v),Math.abs(pan.target-center))
        if (drift<.0001) stop(now)
        else pan={sign:pan.sign,start:center,target:center+pan.sign*drift,
          elapsed:0,duration:2*drift/Math.abs(v),curve:'brake'}
      }
      return
    }
    if (now < holdUntil || Math.abs(dx) < deadBand) return stop(now)
    const sign = Math.sign(dx)
    if (sign !== direction) {
      samples.length = 0
      began = now
      direction = sign
    }
    samples.push(face.x)
    if (samples.length > 15) samples.shift()
    if (now-began < wait-epsilon || samples.length < 3) return
    const sorted = [...samples].sort((a,b)=>a-b)
    const mid = sorted.length >> 1
    const eye = (sorted[mid] + sorted[(sorted.length-1)>>1])*.5
    const requested = sign*(bound(eye-sign*slack)-center)
    const amount = Math.min(coast, available, requested)
    if (amount < deadBand-slack-epsilon) {
      holdUntil=now+Math.max(0,(deadBand-slack-available)*20/maxTravel)
      return stop(now)
    }
    const target = bound(center + sign*amount)
    const peak = curve==='quintic'?1.875:1.5
    pan = { sign, start:center, target, elapsed:0, duration:Math.max(1,peak*amount/speed), curve }
    direction = 0
    samples.length = 0
  }

  // A missing observation is [] and no detector run between samples is undefined.
  return function advance(now, faces) {
    if (!Number.isFinite(now) || now < last) throw RangeError('Expected monotonic seconds')
    const dt = now-(last ?? now)
    last = now
    if (now-seen > .65) {
      stop(now)
      prior = null
    }
    // A leaky budget avoids continuous motion from repeated long leans.
    available = Math.min(maxTravel,available+maxTravel*dt/20)
    const started = !!pan
    if (faces !== undefined) observe(now,singleFace(faces,width))
    if (pan && started) {
      pan.elapsed += Math.min(dt, .08)
      const t = Math.min(1,pan.elapsed/pan.duration)
      const next = pan.start + (pan.target-pan.start)*ease(t,pan.curve)
      available = Math.max(0,available-Math.abs(next-center))
      center = next
      if (t === 1) stop(now)
    }
    const motion = pan && { from:css(pan.start), to:css(pan.target), elapsed:pan.elapsed, duration:pan.duration, curve:pan.curve }
    return { center, width, edge, position:css(center), moving:!!pan, motion,
      pending:direction!==0, target:pan?.target ?? center, deadBand, cooldown:now<holdUntil }
  }
}

// Low-resolution probes are sufficient to notice displacement. A larger
// check must agree before a pan can start. Retain neither pixels nor names.
export function sampler({ width = 9/16, confirm = 1.2, rest = .8, idle = rest,
  verifyMotion = false, minFace = .05, ...options } = {}) {
  const advance = tracker({ width, ...options })
  if (![confirm, rest, idle].every(x=>Number.isFinite(x) && x>0)) throw RangeError('Invalid sampling interval')
  if (!(minFace>=.05 && minFace<=1)) throw RangeError('Invalid face width')
  let latest = -Infinity, valid = false, wasGroup = -Infinity, idleSince
  return (now, faces, wide) => {
    if (faces === undefined) return advance(now)
    const state = advance(now)
    // During actual motion, replace the low probe with a higher-resolution
    // check. A second person can appear between two ordinary confirmations.
    const checking = verifyMotion && state.moving
    if (checking) faces = wide()
    else if (typeof faces==='function') faces = faces()
    // A small, apparently solitary face can be one member of a group.
    // Multiple detections are always ambiguous, regardless of their size.
    const low = singleFace(faces, width, minFace)
    const far = low && Math.abs(clamp(low.x,state.edge,1-state.edge)-state.center) >= state.deadBand && !state.cooldown
    if (faces?.length > 1) wasGroup = now
    if (checking) {
      latest = now
      valid = !!low
    } else if (!low || now-latest >= confirm-epsilon) valid = false
    if (!checking && low && !valid && (far || state.moving) && now-wasGroup >= 2) {
      const check = wide()
      const found = singleFace(check,width,minFace)
      if (check?.length > 1) wasGroup = now
      valid = found && Math.abs(found.x-low.x) < .04
      latest = now
      faces = check
    }
    const position = advance(now,valid && now-wasGroup >= 2 ? faces : [])
    const busy = position.pending || position.moving
    if (busy || far || position.cooldown) idleSince = undefined
    else idleSince ??= now
    const interval = now-idleSince >= 2.4-epsilon ? idle : rest
    return { ...position, next:busy ? .4 : interval }
  }
}

// Keep detections in the worker. Return only a normalized CSS position
// and its easing curve. No per-frame messages are needed during motion.
export function schedule(options) {
  const follow = sampler(options)
  let previous
  return (now,faces,wide) => {
    if (previous?.motion) {
      // A slow or lost frame must not rewind what the viewer already saw.
      const until=Math.min(now,previous.at+.65-epsilon)
      for (let t=previous.at+.075; t<until; t+=.075) follow(t)
      if (now>until) follow(until)
    }
    const {position,motion,next} = follow(now,faces,wide)
    previous = {at:now,position,motion,next}
    return previous
  }
}

export function positionAt({position,motion,at},now) {
  if (!motion) return position
  const {from,to,elapsed,duration,curve} = motion
  const t = clamp((elapsed+clamp(now-at,0,.65))/duration,0,1)
  return from+(to-from)*ease(t,curve)
}
