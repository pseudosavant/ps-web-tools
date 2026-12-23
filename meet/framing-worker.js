// Only same-origin assets are fetched. Frames and landmarks stay local.
// The player receives a horizontal crop and its timing.
import { detector } from './framing-network.js'
import { schedule } from './framing-motion.js'

async function asset(extension, integrity) {
  const url = new URL('./vendor/framing/yunet.' + extension, import.meta.url)
  const response = await fetch(url, {
    mode: 'same-origin', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', integrity,
  })
  if (!response.ok) throw Error('Unavailable framing model')
  return response.arrayBuffer()
}

function reader(cpu, width, ratio) {
  const height = Math.round(width * ratio)
  const ctx = new OffscreenCanvas(width, height).getContext('2d', { alpha: false, willReadFrequently: true })
  return source => {
    let pixels
    try {
      ctx.drawImage(source, 0, 0, width, height)
      pixels = ctx.getImageData(0, 0, width, height).data
      return cpu.detect(pixels, width, height)
    } finally {
      pixels?.fill(0)
      ctx.clearRect(0, 0, width, height)
    }
  }
}

async function setup({ width, ratio, initial }) {
  if (!(ratio >= .4 && ratio <= 1)) throw Error()
  let advance = schedule(width, initial)
  const [binary, weights] = await Promise.all([
    asset('wasm', 'sha256-TBMK/4VgDYOAPgvRMUGnOKx7hLKKSUAocIqYsco/Lzs='),
    asset('bin', 'sha256-J+OvopKoZ8N56clbS+frVtfUjuP1V4RA2dyUp+hmiK0='),
  ])
  const cpu = await detector(binary, weights)
  const probe = reader(cpu, 160, ratio)
  const verify = reader(cpu, 320, ratio)
  // Scale once before reading pixels, including when a sample needs two checks.
  const height = Math.round(320 * ratio)
  const stage = new OffscreenCanvas(320, height).getContext('2d', { alpha: false })
  return (frame, at, reset) => {
    try {
      if (reset !== undefined) advance = schedule(width, reset)
      stage.drawImage(frame, 0, 0, 320, height)
      return advance(at, () => probe(stage.canvas), () => verify(stage.canvas))
    } finally {
      stage.clearRect(0, 0, 320, height)
      cpu.clear()
    }
  }
}

let sample
self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'setup' && !sample) {
      sample = await setup(data)
      postMessage({ type: 'ready' })
    } else if (data.type === 'sample' && sample) {
      postMessage({ type: 'view', view: sample(data.frame, data.at, data.reset) })
    } else throw Error()
  } catch {
    postMessage({ type: 'stop' })
    self.close()
  } finally {
    data.frame?.close()
  }
}
