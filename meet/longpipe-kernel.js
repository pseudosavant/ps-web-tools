// Pair adjacent Gaussian taps using the texture sampler's interpolation.
export function gaussian(sigma) {
  const taps = new Float32Array(13 * 4)
  const weight = x => Math.exp(-0.5 * (x / sigma) ** 2)
  const n = Math.min(12, Math.ceil(sigma * 1.5))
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
