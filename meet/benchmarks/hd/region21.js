// Lab only. A hint is a lease on the middle band of an already protected
// camera image. No display dimensions or tracking coordinates go on the wire.
export const bandWidth = 5 / 8
export const trackedBand = 3 / 4
export const broadBand = .85
const grants = new Map([[bandWidth,'centerOf'],[trackedBand,'middleOf'],[broadBand,'windowOf']])
export const refreshMs = 2000
export const leaseMs = 6500
export const settleMs = 3500

const dimension = n => Number.isFinite(n) && n >= 1 && n <= 65536

// Use actual image dimensions and the rendered content box. The caller
// supplies the full pan envelope, never a detected eye position. An unknown
// layout, an unbounded tracker or a screen share cannot grant a lease.
export function middleOnly(view, band = bandWidth) {
  if (view?.kind !== 'camera' || view.live !== true || view.fit !== 'cover' || view.fullscreen ||
      !grants.has(band)) return false
  // A tracker must guarantee a hard bound for the whole session. Send
  // the same lease for the entire range, even when the subject moves.
  const bounded = view.follow && band >= trackedBand && Number.isFinite(view.maxOffset) && view.maxOffset >= 0
  if (!bounded && (view.follow || view.moving || view.pending)) return false
  const { videoWidth: w, videoHeight: h, width, height, center = .5 } = view
  if (![w,h,width,height].every(dimension) || !(w > h) || !Number.isFinite(center)) return false
  const half = (width * h) / (2 * w * height)
  // Leave two source pixels on each side for geometric rounding.
  const envelope = bounded ? Math.max(Math.abs(center - .5), view.maxOffset) : Math.abs(center - .5)
  return envelope + half + 2 / w <= band / 2
}

// Bind each lease to the profile's existing target, session, sequence and
// current outgoing camera stream ID. Call sync with admitted recipients only,
// including new peers until their camera preference is known. Exclude peers
// with camera off once their outgoing video track is actually detached.
export function regionPolicy(band = bandWidth) {
  const field = grants.get(band)
  if (!field) throw RangeError('Unsupported field of view')
  let peers = new Map(), since, last, local = false
  function advance(now) {
    if (!Number.isFinite(now) || now < 0 || now < last) throw RangeError('Monotonic milliseconds required')
    last = now
    if (!local || !peers.size) since = undefined
    for (const entry of peers.values()) {
      if (!(now < entry.until)) since = undefined
    }
  }
  function update(now) {
    advance(now)
    if (local && peers.size && [...peers.values()].every(entry => now < entry.until)) since ??= now
    return since !== undefined && now - since >= settleMs
  }
  function sync(now, targets, preview) {
    advance(now)
    local = preview === 'hidden' || middleOnly(preview, band)
    const next = new Map()
    for (const { peer, session, stream, token = stream } of targets) {
      const previous = peers.get(peer)
      if (!peer || !session || !stream || !token || next.has(peer)) local = false
      // If the outgoing track can change within a stream, rotate this
      // opaque token on replacement or rotation. A prior lease cannot follow.
      const same = previous && previous.session === session && previous.stream === stream && previous.token === token
      next.set(peer, same ? previous : {
        session, stream, token, until: 0,
        sequence: previous?.session === session ? previous.sequence : -1
      })
    }
    peers = next
    return update(now)
  }
  // Call only after the ordinary media-profile checks. No hint is full.
  function receive(now, peer, profile) {
    advance(now)
    const entry = peers.get(peer)
    if (entry && profile?.sessionId === entry.session &&
        Number.isSafeInteger(profile.sequence) && profile.sequence > entry.sequence) {
      entry.sequence = profile.sequence
      const { wants } = profile
      const active = ['normal', 'thumbnail', 'pinned'].includes(wants?.camera)
      entry.until = active && entry.stream && wants[field] === entry.token ? now + leaseMs : 0
    }
    return update(now)
  }
  function active(now) {
    advance(now)
    return since !== undefined && now - since >= settleMs
  }
  return { sync, receive, active }
}

// Ease the peripheral overlay over six frames. Expand computation on the
// first broad request. Shrink only after the edge is fully protected.
export function transition(length = 6) {
  if (!Number.isInteger(length) || length < 2 || length > 24) throw RangeError('Invalid transition length')
  let steps = 0
  return narrow => {
    steps = narrow === true ? Math.min(length, steps + 1) : Math.max(0, steps - 1)
    return { skip: steps === length, blend: steps / length }
  }
}
