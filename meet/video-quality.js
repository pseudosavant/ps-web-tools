export const maxVideoFrameRate = 30

export const profiles = {
  camera: {
    thumbnail: { height: 180, frameRate: 12, bitrate: 230 },
    normal: { height: 1080, frameRate: 30, bitrate: 3500 },
    pinned: { height: 1080, frameRate: 30, bitrate: 4500 }
  },
  screen: {
    thumbnail: { height: 270, frameRate: 7, bitrate: 400 },
    normal: { height: 720, frameRate: 20, bitrate: 1500 },
    pinned: { height: 1440, frameRate: 30, bitrate: 4500 }
  }
}

// Intermediate desktop budget for three to five outgoing video copies.
const groupCamera = {
  normal: { height: 720, frameRate: 24, bitrate: 1200 },
  pinned: { height: 900, frameRate: 24, bitrate: 1800 }
}
const galleryCamera = {
  medium: { height: 270, frameRate: 15, bitrate: 360 },
  large: { height: 324, frameRate: 15, bitrate: 432 }
}

// Apply these ceilings on top of manual and group limits. For a screen
// share, slow down the updates so that static slides can stay legible.
const saver = {
  camera: { height: 360, frameRate: 15, bitrate: 500 },
  screen: { frameRate: 10, bitrate: 1500 }
}
const protectAudio = {
  camera: { height: 240, frameRate: 10, bitrate: 200 },
  screen: { frameRate: 5, bitrate: 700 }
}
// The browser still picks the actual rate. A low hard bitrate cap can
// suppress the probes that reveal a recovered path.
const narrowCamera = { height: 270, frameRate: 20, bitrate: 1200 }
const narrowSaver = { ...saver.camera, height: narrowCamera.height }
const lowCapacity = 600_000
const recoveryCapacity = 650_000

// Reuse the layout calculation. Never send dimensions or display density.
// A multi-row gallery is often much taller than a pin's filmstrip.
export function gridProfile(count, stageWidth) {
  return count > Math.max(2, Math.floor(stageWidth / 230)) ? 'thumbnail' : 'normal'
}

export function galleryDemand(count, stageWidth, tileHeight, density = 1) {
  const fallback = gridProfile(count, stageWidth)
  if (count < 3 || count > 5 || stageWidth < 560 || tileHeight < 170) return fallback
  const pixels = tileHeight * Math.max(1, density)
  // Three compact tiles can otherwise start six HD encoders just as the
  // fourth person arrives. Keep full detail for larger or denser displays.
  if (count === 3) return fallback === 'normal' && pixels <= 330 ? 'large' : fallback
  if (pixels <= (fallback === 'thumbnail' ? 330 : 280)) return 'medium'
  return pixels <= 360 || fallback === 'thumbnail' ? 'large' : 'normal'
}

// This affects the shared effects pipeline only. Each sender still uses its
// own limits. A new connection cannot receive video before its first
// request. Avoid enlarging a settled gallery just to wait for that request.
export function processingHeight(preview, records, current = Infinity) {
  if (preview === 'normal' || records.size < 2) return Infinity
  let thumbnails = preview === 'thumbnail'
  let viewers = 0
  let pending = false
  let normal = false
  for (const { requests } of records.values()) {
    if (requests === null) {
      pending = true
      continue
    }
    if (requests?.camera === 'off') continue
    // In a small call require explicit compact gallery requests from both
    // viewers. A filmstrip or an older client alone cannot opt the room in.
    if (records.size === 2 && !requests?.galleryCamera) return Infinity
    if (requests?.camera !== 'thumbnail' && requests?.camera !== 'normal') return Infinity
    if (requests.camera === 'normal' && !requests.galleryCamera) normal = true
    if (requests.galleryCamera) thumbnails = false
    viewers++
  }
  if (!viewers || (records.size === 2 && viewers < 2)) return Infinity
  // With six outgoing camera copies even a normal request is capped at
  // 240p. A newcomer can request normal before its gallery is laid out.
  // Pins and a full-size local preview still expand immediately.
  if (viewers >= compactCopies && preview === 'thumbnail') return pending ? Math.max(240, current) : 240
  if (normal) return Infinity
  const height = thumbnails && records.size >= 5 && viewers >= 3 ? 240 : 480
  return pending ? Math.max(height, current) : height
}

// Keep the more conservative budgets for mobile and larger meetings.
const compactCopies = 6
const compactCamera = {
  normal: { height: 480, frameRate: 24, bitrate: 800 },
  pinned: { height: 1080, frameRate: 30, bitrate: 2400 }
}

// Fractions of each receiver's requested profile. Trade motion for legible
// screen text before reducing screen resolution. Bitrates are in kbps.
const tiers = [
  { camera: [1, 1], screen: [1, 1], bitrate: 1 },
  { camera: [3 / 4, 4 / 5], screen: [1, 3 / 5], bitrate: 2 / 3 },
  { camera: [1 / 2, 2 / 3], screen: [3 / 4, 2 / 5], bitrate: 0.45 },
  { camera: [1 / 3, 1 / 2], screen: [2 / 3, 3 / 10], bitrate: 0.3 },
  { camera: [1 / 4, 2 / 5], screen: [1 / 2, 1 / 5], bitrate: 0.2 }
]

const live = stream => stream?.getVideoTracks().some(track => track.readyState === 'live')

function videoPressure(reports, feedback, smallCall, motionCameraId, preserveDetail, measuredFps) {
  let observed = false
  let limited = false
  let narrow = false
  let capacity
  let latest = feedback.lastVideo
  for (const report of reports.values()) {
    if ((report.kind ?? report.mediaType) !== 'video' || report.active === false) continue
    if (report.type === 'outbound-rtp') {
      if (Number.isFinite(report.timestamp)) {
        if (report.timestamp <= feedback.lastVideo) continue
        latest = Math.max(latest, report.timestamp)
      }
      observed = true
      // Bandwidth estimates start low even on a fast local connection.
      // Let HD cameras ramp up while motion is still smooth.
      if (report.qualityLimitationReason === 'cpu') limited = true
      const camera = motionCameraId && reports.get?.(report.mediaSourceId)?.trackIdentifier === motionCameraId
      if (camera) {
        const transport = reports.get(report.transportId)
        const pair = reports.get(transport?.selectedCandidatePairId)
        const rate = pair?.availableOutgoingBitrate
        if (pair?.state === 'succeeded' && Number.isFinite(rate) && rate > 0) capacity = rate
      }
      if (report.qualityLimitationReason === 'bandwidth') {
        const fps = report.framesPerSecond ?? measuredFps
        // A reduced camera can stay at 7 to 10 fps with a bandwidth flag even
        // after the estimate has climbed back above its current demand.
        // The other streams, CPU and receiver loss can still block recovery.
        if (camera && feedback.narrow && (fps >= 12 || (capacity >= recoveryCapacity && fps > 0))) continue
        // Audio protection also applies a 10 fps ceiling. After it lifts,
        // allow the existing five-poll recovery on a strong moving feed.
        if (camera && feedback.postProtect && capacity >= 3_000_000 && fps >= 8) continue
        const slow = camera && Number.isFinite(fps) && fps < 12
        if (slow && capacity < lowCapacity) narrow = true
        if (smallCall) {
          if (slow) limited = true
        } else if (!(preserveDetail && camera && report.framesPerSecond >= 12)) limited = true
      }
    } else if (report.type === 'remote-inbound-rtp' && report.fractionLost > 0.05) {
      // A receiver report can be returned unchanged across several polls.
      if (Number.isFinite(report.timestamp)) {
        if (report.timestamp <= feedback.lastLoss) continue
        feedback.lastLoss = report.timestamp
      }
      limited = true
    }
  }
  feedback.lastVideo = latest
  return { pressure: limited ? true : observed ? false : null, narrow, capacity }
}

export class AdaptiveVideoQuality {
  dataSaver = false
  #tier = 0
  #feedback = new WeakMap()
  #mobile

  constructor({ mobile = false } = {}) {
    this.#mobile = mobile
  }

  updateAudience(records, local) {
    const camera = live(local.camera)
    const screen = live(local.screen)
    const viewers = []
    let copies = 0
    for (const record of records) {
      const sendsCamera = camera && Object.hasOwn(profiles.camera, record.requests?.camera)
      const sendsScreen = screen && Object.hasOwn(profiles.screen, record.requests?.screen)
      if (!sendsCamera && !sendsScreen) {
        this.#feedback.delete(record)
        continue
      }
      viewers.push(record)
      copies += sendsCamera && sendsScreen ? 2 : 1
    }
    // Each copy needs its own sender. Keep small calls at the requested
    // quality, even when both camera and screen are on.
    const next = viewers.length < 3 ? 0 : copies < compactCopies ? 1 : copies < 10 ? 2 : 3
    if (this.#tier && !next) this.#feedback = new WeakMap()
    for (const record of viewers) {
      if (!this.#feedback.has(record)) this.#feedback.set(record, {
        reduced: false, protect: false, postProtect: false, narrow: false, streak: 0, audioStreak: 0,
        narrowStreak: 0, headroom: 0, lastLoss: -Infinity, lastVideo: -Infinity
      })
    }
    if (this.#tier === next) return false
    this.#tier = next
    return true
  }

  preferDetail(record, height, bitrate) {
    if (this.#mobile || record.requests?.compactCamera || this.#feedback.get(record)?.reduced) return false
    return height >= 720 && bitrate >= (height >= 1080 ? 3000 : 1200)
  }

  sample(record, reports, audioStressed, motionCameraId, preserveDetail = false) {
    const feedback = this.#feedback.get(record)
    if (!feedback) return false
    const sending = record.stats?.sending
    const video = videoPressure(reports, feedback, !this.#tier, motionCameraId, preserveDetail, sending?.fps)
    const pressure = audioStressed || video.pressure
    const canShrink = (sending?.ceiling ?? Infinity) > narrowCamera.height
    feedback.narrowStreak = video.narrow && canShrink ? feedback.narrowStreak + 1 : 0
    feedback.headroom = !pressure && video.capacity >= recoveryCapacity ? feedback.headroom + 1 : 0
    const falling = feedback.narrow && video.capacity < recoveryCapacity && video.capacity < feedback.capacity * .85
    feedback.capacity = video.capacity
    // A second step is reserved for continuing audio trouble after the
    // initial video reduction. Recover one step at a time. Keep the normal
    // video backoff if the link is still bandwidth or CPU limited.
    if (feedback.protect) {
      feedback.streak = audioStressed || pressure === null ? 0 : feedback.streak + 1
      if (feedback.streak < 5) return false
      feedback.streak = 0
      feedback.protect = false
      feedback.postProtect = true
      return true
    }
    if (feedback.reduced && audioStressed) {
      feedback.streak = 0
      if (++feedback.audioStreak < 2) return false
      feedback.audioStreak = 0
      feedback.protect = true
      return true
    }
    feedback.audioStreak = 0
    if (!feedback.narrow && feedback.narrowStreak >= 2) {
      feedback.narrow = true
      feedback.reduced = true
      feedback.streak = 0
      return true
    }
    // Give HD video one extra startup poll. A sharp drop in an already
    // small estimate restarts the recovery wait. Missing polls never count.
    if (pressure === null || pressure === feedback.reduced || falling) {
      feedback.streak = 0
      return false
    }
    // Give a smooth camera a way out if a small image stops stimulating
    // bandwidth probes. Restore sooner on repeated evidence of headroom.
    const recover = feedback.narrow ? (feedback.headroom >= 2 ? 4 : 10) : 5
    const threshold = pressure ? (this.#tier || audioStressed ? 2 : 3) : recover
    if (++feedback.streak < threshold) return false
    feedback.streak = 0
    feedback.reduced = pressure
    feedback.narrow = false
    feedback.postProtect = false
    return true
  }

  limits(record, kind, chosen = {}) {
    const request = record.requests?.[kind]
    if (!Object.hasOwn(profiles, kind) || !Object.hasOwn(profiles[kind], request)) return null
    const feedback = this.#feedback.get(record)
    const reduction = feedback?.reduced ? 1 : 0
    let ceiling = this.dataSaver && saver[kind]
    if (feedback?.protect) ceiling = protectAudio[kind]
    else if (feedback?.narrow && kind === 'camera') ceiling = this.dataSaver ? narrowSaver : narrowCamera
    if (ceiling) chosen = {
      height: ceiling.height ? Math.min(chosen.height ?? Infinity, ceiling.height) : chosen.height,
      frameRate: Math.min(chosen.frameRate ?? Infinity, ceiling.frameRate),
      bitrate: Math.min(chosen.bitrate ?? Infinity, ceiling.bitrate)
    }
    let tierIndex = this.#tier + reduction
    let profile = profiles[kind][request]
    if (kind === 'camera' && request !== 'pinned' && Object.hasOwn(galleryCamera, record.requests.galleryCamera) &&
        !this.#mobile && !record.requests.compactCamera && this.#tier < 2) {
      profile = galleryCamera[record.requests.galleryCamera]
      tierIndex = reduction
    } else if (kind === 'camera' && request !== 'thumbnail') {
      if (this.#tier >= 2 || this.#mobile || record.requests.compactCamera) {
        profile = compactCamera[request]
      } else if (this.#tier === 1) {
        // This profile already includes the first reduction for group size.
        profile = groupCamera[request]
        tierIndex = reduction
      }
      // In a small call the selected camera settings replace the automatic
      // defaults. Thumbnails and larger groups still need per-viewer caps.
      if (!this.#tier && !reduction && !record.requests.compactCamera) return {
        height: chosen.height ?? profile.height,
        frameRate: Math.min(maxVideoFrameRate, chosen.frameRate ?? profile.frameRate),
        bitrate: chosen.bitrate ?? profile.bitrate
      }
    }
    const tier = tiers[tierIndex]
    const [height, frameRate] = tier[kind]
    return {
      height: Math.min(chosen.height ?? Infinity, Math.max(120, 2 * Math.round(profile.height * height / 2))),
      frameRate: Math.min(maxVideoFrameRate, chosen.frameRate ?? Infinity, Math.max(3, Math.round(profile.frameRate * frameRate))),
      bitrate: Math.min(chosen.bitrate ?? Infinity, Math.max(72, Math.round(profile.bitrate * tier.bitrate)))
    }
  }
}
