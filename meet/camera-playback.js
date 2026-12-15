// A decoder can keep receiving and decoding frames while the video element
// stops presenting them. Probe once per stats sample, never once per frame.
const stallMs = 4500
const samples = new WeakMap()
const retried = new WeakSet()

export function stopPlaybackProbe(video) {
  const sample = samples.get(video)
  if (!sample) return
  samples.delete(video)
  video.cancelVideoFrameCallback?.(sample.id)
}

export function needsPlaybackRestart(video, decoded, now = performance.now()) {
  const stream = video.srcObject
  const track = stream?.getVideoTracks()[0]
  if (!Number.isFinite(decoded) || !video.requestVideoFrameCallback || !video.isConnected ||
      !track?.enabled || track.muted || track.readyState !== 'live' || retried.has(track)) {
    stopPlaybackProbe(video)
    return false
  }

  const previous = samples.get(video)
  if (previous?.track === track && now - previous.last < 3500 && decoded >= previous.decoded) {
    if (decoded === previous.decoded) return false
    previous.last = now
    previous.decoded = decoded
    if (now - previous.since < stallMs) return false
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

  stopPlaybackProbe(video)
  const sample = { track, decoded, since: now, last: now }
  sample.id = video.requestVideoFrameCallback(() => {
    if (samples.get(video) === sample) samples.delete(video)
  })
  samples.set(video, sample)
  return false
}
