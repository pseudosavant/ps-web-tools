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

// Keep the more conservative budgets for mobile and larger meetings.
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

function videoPressure(reports, feedback, smallCall, motionCameraId, preserveDetail) {
  let observed = false
  let limited = false
  for (const report of reports.values()) {
    if ((report.kind ?? report.mediaType) !== 'video' || report.active === false) continue
    if (report.type === 'outbound-rtp') {
      observed = true
      // Bandwidth estimates start low even on a fast local connection.
      // Let HD cameras ramp up while motion is still smooth.
      if (report.qualityLimitationReason === 'cpu') limited = true
      if (report.qualityLimitationReason === 'bandwidth') {
        const camera = motionCameraId && reports.get?.(report.mediaSourceId)?.trackIdentifier === motionCameraId
        if (smallCall) {
          if (camera && report.framesPerSecond < 12) limited = true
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
  if (limited) return true
  return observed ? false : null
}

export class AdaptiveVideoQuality {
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
    const next = viewers.length < 3 ? 0 : copies < 6 ? 1 : copies < 10 ? 2 : 3
    if (this.#tier && !next) this.#feedback = new WeakMap()
    for (const record of viewers) {
      if (!this.#feedback.has(record)) this.#feedback.set(record, { reduced: false, streak: 0, lastLoss: -Infinity })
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
    const pressure = audioStressed || videoPressure(reports, feedback, !this.#tier, motionCameraId, preserveDetail)
    // Give HD video one extra startup poll. Require five healthy polls to
    // recover. Missing stats never count as a healthy sample.
    if (pressure === null || pressure === feedback.reduced) {
      feedback.streak = 0
      return false
    }
    const threshold = pressure ? (this.#tier || audioStressed ? 2 : 3) : 5
    if (++feedback.streak < threshold) return false
    feedback.streak = 0
    feedback.reduced = pressure
    return true
  }

  limits(record, kind, chosen = {}) {
    const request = record.requests?.[kind]
    if (!Object.hasOwn(profiles, kind) || !Object.hasOwn(profiles[kind], request)) return null
    const reduction = this.#feedback.get(record)?.reduced ? 1 : 0
    let tierIndex = this.#tier + reduction
    let profile = profiles[kind][request]
    if (kind === 'camera' && request !== 'thumbnail') {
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
