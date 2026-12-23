// Estimate levels from a small camera sample, before compositing. No face
// detection, device controls, saved histograms or replacement image pixels.
const clamp = (x, low, high) => Math.max(low, Math.min(high, x))
const identity = () => new Float32Array([1, 1, 1, 0])

export function estimateColor(pixels, { autoContrast, whiteBalance }, scratch) {
  const histogram = autoContrast && (scratch ? scratch.fill(0) : new Uint32Array(256))
  let red = 0, green = 0, blue = 0, weight = 0
  for (let i = 0; i < pixels.length; i += 4) {
    const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2]
    const luma = (54 * r + 183 * g + 19 * b + 128) >> 8
    if (histogram) histogram[luma]++
    // Favor bright, approximately neutral surfaces. Skin, saturated
    // objects, clipped highlights and colored light are unreliable.
    if (!whiteBalance || luma < 64) continue
    const high = Math.max(r, g, b)
    if (high >= 246) continue
    // Same 30% spread cutoff and quadratic brightness weight. A common
    // scale cancels in the channel ratios, so normalize only once.
    const neutral = 3 * luma - 10 * (high - Math.min(r, g, b))
    if (neutral <= 0) continue
    const w = neutral * luma
    red += w * r
    green += w * g
    blue += w * b
    weight += w
  }
  const n = pixels.length / 4
  const levels = identity()
  if (whiteBalance && weight > 0) {
    const mean = (54 * red + 183 * green + 19 * blue) / 256
    const trust = .78 * clamp((weight / (3 * 192 * 192 * n) - .015) / .06, 0, 1)
    for (const [i, sum] of [red, green, blue].entries()) {
      levels[i] += trust * clamp(mean / sum - 1, -.14, .14)
    }
  }
  if (autoContrast && n) {
    // Reject isolated outliers. Leave space for grain and changes between
    // samples. A flat wall or a covered lens should never get full gain.
    let low = 0, high = 255, tail = n * .01
    while (tail > histogram[low]) tail -= histogram[low++]
    tail = n * .01
    while (tail > histogram[high]) tail -= histogram[high--]
    const range = high - low
    if (range >= 32) {
      const trust = clamp((range - 32) / 48, 0, 1)
      const black = clamp(low - 6, 0, 56) * trust
      const white = 255 - clamp(249 - high, 0, 112) * trust
      const gain = Math.min(1.95, 255 / (white - black))
      for (let i = 0; i < 3; i++) levels[i] *= gain
      if (black) levels[3] = -black * gain / 255
    }
  }
  return levels
}

export function createColorMeter(options) {
  if (!options.autoContrast && !options.whiteBalance) return
  const canvas = new OffscreenCanvas(64, 36)
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true })
  const histogram = options.autoContrast && new Uint32Array(256)
  let target, current, last, next = 0
  function read(frame, asynchronous = false, now = performance.now()) {
    if (!target || (!asynchronous && now >= next)) {
      ctx.drawImage(frame, 0, 0, 64, 36)
      const sample = ctx.getImageData(0, 0, 64, 36).data
      target = estimateColor(sample, options, histogram)
      sample.fill(0)
      ctx.clearRect(0, 0, 64, 36)
      next = now + 500
    }
    if (!current) current = target.slice()
    else {
      // Smooth at the actual presentation cadence. Ignore small fluctuations.
      const blend = 1 - Math.exp(-clamp(now - last, 0, 100) / 900)
      for (let i = 0; i < 4; i++) {
        const delta = target[i] - current[i]
        if (Math.abs(delta) > (i === 3 ? .003 : .008)) current[i] += blend * delta
      }
    }
    last = now
    return current
  }
  return {
    read,
    due(now) {
      if (now < next) return false
      next = now + 500
      return true
    },
    accept(pixels) { target = estimateColor(pixels, options, histogram) }
  }
}
