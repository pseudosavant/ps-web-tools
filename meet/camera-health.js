// Per-stream counters. No extra RTC queries, peer identifiers or device names.
// The weak key goes away with its publication. Ignore old or reset counters.
const history = new WeakMap()
const valid = x => Number.isFinite(x) && x >= 0
const rounded = x => valid(x) ? Math.round(x) : null
const delta = (r, p, key) => valid(r[key]) && valid(p?.[key]) && r[key] >= p[key] ? r[key] - p[key] : null

export function cameraHealth(entry, reports, report, sending) {
  if (!report || !valid(report.timestamp)) return
  const codec = reports.get(report.codecId)?.mimeType?.split('/')[1]?.toUpperCase()
  const name = ['VP8', 'VP9', 'H264', 'AV1', 'H265'].includes(codec) ? codec : null
  const power = sending ? report.powerEfficientEncoder : report.powerEfficientDecoder
  const frames = sending ? report.framesEncoded : report.framesDecoded
  const time = sending ? report.totalEncodeTime : report.totalDecodeTime
  const bytes = sending ? report.bytesSent : report.bytesReceived
  const { id, timestamp } = report
  const source = sending && reports.get(report.mediaSourceId)
  const old = history.get(entry)
  const elapsed = timestamp - old?.timestamp
  const sample = { id, timestamp, name, frames, time, bytes, signature: entry.signature, codecId: report.codecId, qp: report.qpSum,
    sourceFrames: source?.frames, transferred: sending ? report.framesSent : report.framesReceived,
    target: report.targetBitrate, width: report.frameWidth, height: report.frameHeight }
  const prev = old && old.id === id && old.signature === sample.signature && old.name === name &&
    old.codecId === sample.codecId && elapsed > 0 && elapsed < 6000 &&
    delta(sample, old, 'bytes') !== null && delta(sample, old, 'frames') !== null ? old : null
  const count = delta(sample, prev, 'frames')
  const processing = delta(sample, prev, 'time')
  const fps = prev ? rounded(1000 * count / elapsed) : rounded(report.framesPerSecond)
  const kbps = prev ? rounded(8 * (bytes - prev.bytes) / elapsed) : null
  const points = prev ? prev.points.filter(point => timestamp - point.at < 60000).slice(-39) : []
  if (kbps !== null) points.push({ at: timestamp, kbps })
  // A low rate alone is normal for a still picture. Require sustained
  // coarse quantization, HD motion, a stable target and no reported limit.
  const qp = delta(sample, prev, 'qp')
  const starved = sending && name === 'H264' && power === true && prev && elapsed >= 900 &&
    prev.width === sample.width && prev.height === sample.height && Math.min(sample.width, sample.height) >= 720 &&
    report.qualityLimitationReason === 'none' && fps >= 20 && sample.target >= 1600000 &&
    Math.abs(sample.target - prev.target) <= sample.target * .1 && kbps > 0 && kbps * 1000 < sample.target * .4 &&
    qp !== null && qp / count >= 42
  history.set(entry, { ...sample, points, starved: starved ? (prev.starved ?? 0) + 1 : 0 })
  return {
    codec: name, efficient: typeof power === 'boolean' ? power : null,
    width: rounded(report.frameWidth), height: rounded(report.frameHeight), fps, kbps,
    target: sending && valid(report.targetBitrate) ? rounded(report.targetBitrate / 1000) : null,
    ms: count > 0 && processing !== null ? rounded(1000 * processing / count) : null,
    // The chart is only needed while Connections is open.
    get rates() { return points.map(point => point.kbps) },
    framesChanged: count === null ? null : count > 0,
    sourceChanged: advanced(sample, prev, 'sourceFrames'),
    transportChanged: advanced(sample, prev, 'transferred')
  }
}

function advanced(sample, prev, field) {
  const increase = delta(sample, prev, field)
  return increase === null ? null : increase > 0
}

// A single retry is reserved for the startup failure measured on HD H.264.
// Keep the original transport, track, resolution and negotiated codec family.
// Missing bandwidth or quality evidence always leaves WebRTC in charge.
export function recoveryRate(entry, reports, report) {
  const sample = history.get(entry)
  if (!sample || sample.starved < 2 || sample.timestamp !== report.timestamp || sample.id !== report.id) return
  const codec = reports.get(report.codecId)
  if (!/\bprofile-level-id=(42|4d)/i.test(codec?.sdpFmtpLine) || !/\bpacketization-mode=1\b/.test(codec.sdpFmtpLine)) return
  if (hasHeadroom(reports, report, sample.target)) {
    return Math.min(sample.target, Math.round(2200000 * Math.min(sample.width, sample.height) / 1080))
  }
}

export function hasHeadroom(reports, report, rate) {
  const transport = reports.get(report.transportId)
  const pair = reports.get(transport?.selectedCandidatePairId)
  const remote = reports.get(report.remoteId)
  return report.powerEfficientEncoder === true && report.qualityLimitationReason === 'none' &&
    pair?.state === 'succeeded' && Number.isFinite(pair.availableOutgoingBitrate) &&
    pair.availableOutgoingBitrate >= rate * 1.1 && remote?.fractionLost >= 0 && remote.fractionLost < .01
}

// A low-resolution encoder can survive a thumbnail or an earlier bandwidth
// reduction. Compare against the input to this sender, never its mask size.
export function checkResolution(entry, reports, report, source, cap, allowed) {
  const previous = entry.scaleCheck
  const input = Math.min(source.width, source.height)
  const target = Math.min(input, cap?.height)
  const sent = Math.min(report?.frameWidth, report?.frameHeight)
  const transport = reports.get(report?.transportId)
  const pair = reports.get(transport?.selectedCandidatePairId)
  const remote = reports.get(report?.remoteId)
  if (!allowed || !entry.detail || !(target >= 720 && sent > 0 && sent < target * .65) ||
      report.qualityLimitationReason !== 'none' || !(report.framesPerSecond >= 12) ||
      !Number.isFinite(report.timestamp) || !(report.framesEncoded > 0) ||
      pair?.state !== 'succeeded' || !(pair.availableOutgoingBitrate >= cap.bitrate * 1100) ||
      !(remote?.fractionLost >= 0 && remote.fractionLost < .01)) {
    entry.scaleCheck = null
    return
  }
  const { timestamp, id, framesEncoded } = report
  const same = previous && previous.id === id && previous.target === target &&
    timestamp > previous.timestamp && timestamp - previous.timestamp < 3000 && framesEncoded > previous.framesEncoded
  const since = same ? previous.since : timestamp
  const reapplied = same && previous.reapplied
  entry.scaleCheck = { id, timestamp, framesEncoded, target, since, reapplied }
  if (!reapplied && timestamp - since >= 4500) {
    entry.scaleCheck.reapplied = true
    return 'reapply'
  }
  if (reapplied && timestamp - since >= 10500) return 'refresh'
}
