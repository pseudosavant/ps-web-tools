// Report the cadence the browser offers this page. A graphics extension
// could time the GPU, but it cannot measure presentation on the TV.
export class FrameTest {
  constructor() {
    this.running = false
    this.message = 'Measure this view for 30 seconds. You can close settings while it runs.'
  }

  start() {
    this.samples = new Float32Array(8192)
    this.count = this.slow = this.elapsed = 0
    this.warmup = 2
    this.minPixels = Infinity
    this.maxPixels = 0
    this.message = 'Warming up…'
    this.running = true
  }

  stop(message) {
    this.message = message
    this.running = false
    this.samples = null
  }

  sample(seconds,width,height) {
    if (!this.running || !(seconds > 0)) return false
    if (this.warmup > 0) {
      this.warmup -= seconds
      return false
    }
    if (this.count === this.samples.length) {
      const larger = new Float32Array(this.count * 2)
      larger.set(this.samples)
      this.samples = larger
    }
    this.samples[this.count++] = seconds * 1000
    this.elapsed += seconds
    // Tolerate the browser's rounding of a 30 Hz interval to 33.4 ms.
    if (seconds > .0335) this.slow++
    const pixels = width * height
    if (pixels < this.minPixels) {
      this.minPixels = pixels
      this.smallest = width + ' × ' + height
    }
    if (pixels > this.maxPixels) {
      this.maxPixels = pixels
      this.largest = width + ' × ' + height
    }
    if (this.elapsed < 30 - 1e-7) {
      this.message = 'Measuring this view. ' + Math.ceil(30-this.elapsed) + ' s left.'
      return false
    }
    const sorted = this.samples.subarray(0,this.count).sort()
    const size = this.smallest + (this.minPixels !== this.maxPixels ? ' to ' + this.largest : '')
    const p95 = sorted[Math.ceil(.95*this.count) - 1].toFixed(1)
    const fps = (this.count / this.elapsed).toFixed(1)
    const text = `${fps} fps average · ${p95} ms p95 · ${size}. ` +
      `${this.slow} of ${this.count} frames over 33.5 ms.`
    this.stop(text)
    return true
  }
}
