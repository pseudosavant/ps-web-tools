// Measure the filters independently of segmentation, compression and playback.
// Both halves contain the same test chart. Their known foreground opacities
// are zero and one half. The latter samples the transition near a subject.
import { WebGLBackend } from '../../vendor/background-effects/longpipe/model.js'
import { createTemporalMatte } from '../../background-models.js'
import { blurStrength } from '../../background-settings.js'
import { createGpuEffect } from './renderer.js'

const width = 1280, height = 720, line = 1024
const round = n => Number(n.toFixed(4))
const linear = c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4

// Replace only the model. Exercise the same textures, filters, sampling,
// compositing and output conversion as the video benchmark.
class ChartMask {
  constructor(gpu, { w, h }) {
    const { gl } = gpu
    const data = new Float32Array(w * h * 4)
    for (let i = w * h / 2; i < w * h; i++) data[4 * i] = .5
    this.output = gpu.tensor(h, w, 4)
    gl.bindTexture(gl.TEXTURE_2D, this.output.texture)
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.FLOAT, data)
  }
  run() {}
}

function chart() {
  const ctx = new OffscreenCanvas(width, height).getContext('2d')
  ctx.fillStyle = 'black'
  ctx.fillRect(0, 0, width, height)
  ctx.fillStyle = 'white'
  for (let x = 0; x < 384; x += 8) ctx.fillRect(x, 0, 4, height)
  for (let x = 448; x < 832; x += 2) ctx.fillRect(x, 0, 1, height)
  ctx.fillRect(line, 0, 4, height)
  return ctx.canvas
}

function profile(ctx, y) {
  const bytes = ctx.getImageData(0, y, width, 1).data
  return Float64Array.from({ length: width }, (_, i) => bytes[4 * i] / 255)
}

// An ideal, energy-preserving filter averages 50% linear light on either
// alternating stripe pattern. Exclude margins beyond the maximum kernel.
function brightness(row, start) {
  let sum = 0
  for (const c of row.subarray(start, start + 128)) sum += linear(c)
  return round(sum / 128)
}

// Measure the standard deviation of the line spread in the filter's working
// domain, subtracting the known sharp foreground contribution first.
function spread(row, lens, opacity) {
  let mass = 0, moment = 0
  for (let x = line - 128; x < line + 132; x++) {
    const energy = lens ? linear(row[x]) : row[x]
    const sharp = x >= line && x < line + 4 ? opacity : 0
    const weight = Math.max(0, energy - sharp)
    mass += weight
    moment += (x - line - 1.5) ** 2 * weight
  }
  if (mass < .1) throw Error('No line in filtered frame')
  return round(Math.sqrt(moment / mass))
}

export async function measure({ config }) {
  if (Object.keys(config).some(k => !['lens','lensFine','sparseLight'].includes(k))) throw Error('Unknown optics configuration')
  const lens = config.lens || config.lensFine
  const src = chart()
  const ctx = new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true })
  const effect = createGpuEffect({ mode: 'blur', width: 448, height: 256, weights: {}, config: {},
    lib: { WebGLBackend, TierModel: ChartMask }, createTemporalMatte, options: config })
  const scores = {}
  try {
    for (const level of ['low', 'medium']) {
      effect.reset()
      const output = effect.render(src, blurStrength[level])
      try { ctx.drawImage(output, 0, 0) } finally { output.close() }
      const clear = profile(ctx, height / 4)
      const mixed = profile(ctx, 3 * height / 4)
      scores[level] = {
        stripe4Linear: brightness(clear, 128), stripe1Linear: brightness(clear, 576),
        backgroundSigmaPx: spread(clear, lens, 0), mixedSigmaPx: spread(mixed, lens, .5)
      }
    }
    return { targetLinear: .5, ...scores }
  } finally { effect.close() }
}
