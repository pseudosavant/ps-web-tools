// Pair adjacent Gaussian taps using the texture sampler's interpolation.
export function gaussian(sigma, n = Math.min(12, Math.ceil(sigma * 1.5))) {
  const taps = new Float32Array(13 * 4)
  const weight = x => Math.exp(-0.5 * (x / sigma) ** 2)
  let sum = 1
  taps[0] = 1
  taps[1] = n
  for (let i = 1; i <= n; i++) {
    const x = 2 * i - 1
    const a = weight(x), b = weight(x + 1)
    sum += 2 * (a + b)
    taps[i * 4] = a + b
    taps[i * 4 + 1] = x + b / (a + b)
  }
  for (let i = 0; i <= n; i++) taps[i * 4] /= sum
  return taps
}

// These levels need linear-light reduction to keep diagonal edges smooth.
export const fineBlur = strength => strength > 0 && strength <= .15
export const halfGrid = strength => fineBlur(strength) && strength < .15

export function blurRadius(width, height, strength) {
  const shortEdge = Math.round(Math.min(width, height) / 4)
  return Math.max(2, Math.round(shortEdge / 24)) * strength
}

function variance(sigma, radius) {
  let total = .5, moment = 0
  for (let i = 1; i <= radius; i++) {
    const weight = Math.exp(-.5 * (i / sigma) ** 2)
    moment += i * i * weight
    total += weight
  }
  return moment / total
}

// Keep the old effective spread at double the sampling density. A 4:1 box
// followed by bilinear enlargement adds 4 px² on average, a 2:1 box adds
// 1 px². Fit the remaining variance on the half-size grid with a three
// standard deviation tail. Run only on a strength or size change.
export function fineGaussian(sigma) {
  const target = 4 * variance(sigma, 2 * Math.min(12, Math.ceil(sigma * 1.5))) + .75
  const pairs = Math.min(12, Math.ceil(Math.sqrt(target) * 1.5))
  let lo = 0, hi = 2 * Math.sqrt(target)
  for (let i = 0; i < 14; i++) {
    const mid = .5 * (lo + hi)
    if (variance(mid, pairs * 2) < target) lo = mid
    else hi = mid
  }
  return gaussian(hi, pairs)
}
