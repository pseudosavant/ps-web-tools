// A decoder can keep receiving and decoding frames while the video element
// stops presenting them. Probe once per stats sample, never once per frame.
const stallMs = 4500
const samples = new WeakMap()
const retried = new WeakSet()
const presented = new WeakMap()

export function recentlyPresented(video, now = performance.now()) {
  const latest = presented.get(video)
  return !!latest && latest.stream === video.srcObject && now - latest.at <= 3500
}

export function stopPlaybackProbe(video) {
  presented.delete(video)
  const sample = samples.get(video)
  if (!sample) return
  samples.delete(video)
  video.cancelVideoFrameCallback?.(sample.id)
}

export function needsPlaybackRestart(video, decoded, now = performance.now()) {
  const stream = video.srcObject
  const track = stream?.getVideoTracks()[0]
  if (!Number.isFinite(decoded) || !video.requestVideoFrameCallback || !video.isConnected ||
      !track?.enabled || track.muted || track.readyState !== 'live') {
    stopPlaybackProbe(video)
    return false
  }

  const previous = samples.get(video)
  if (previous?.track === track && now - previous.last < 3500 && decoded >= previous.decoded) {
    if (decoded === previous.decoded) return false
    previous.last = now
    previous.decoded = decoded
    // A successful restart still needs presentation evidence. Leave a
    // pending observer alone if this track already had its single retry.
    if (now - previous.since < stallMs || retried.has(track)) return false
    stopPlaybackProbe(video)

    // Background tabs, scrolled-out thumbnails and fullscreen siblings can
    // intentionally stop rendering. Do not restart a healthy offscreen track.
    const box = video.getBoundingClientRect()
    const clip = video.parentElement?.parentElement?.getBoundingClientRect()
    if (!box.width || !box.height || !clip || box.right <= Math.max(0, clip.left) ||
        box.bottom <= Math.max(0, clip.top) || box.left >= Math.min(innerWidth, clip.right) ||
        box.top >= Math.min(innerHeight, clip.bottom)) return false
    retried.add(track)
    return true
  }

  if (previous) stopPlaybackProbe(video)
  const sample = { track, decoded, since: now, last: now }
  sample.id = video.requestVideoFrameCallback(() => {
    if (samples.get(video) === sample) {
      presented.set(video, { stream, at: performance.now() })
      samples.delete(video)
    }
  })
  samples.set(video, sample)
  return false
}
