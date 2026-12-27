// Only same-origin assets are fetched. Frames and landmarks stay local.
// The player receives a horizontal crop and its timing.
import { readAsset } from './resources.js'
import { detector } from './framing-network.js'
import { schedule } from './framing-motion.js'

async function asset(extension, integrity) {
  const response = await readAsset('vendor/framing/yunet.' + extension, {
    mode: 'same-origin', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer', integrity,
  })
  if (!response.ok) throw Error('Unavailable framing model')
  return response.arrayBuffer()
}

function detect(cpu, ctx) {
  const { width, height } = ctx.canvas
  const pixels = ctx.getImageData(0, 0, width, height).data
  try {
    return cpu.detect(pixels, width, height)
  } finally {
    pixels.fill(0)
  }
}

// A change hint can wake the detector early. Read eight thin strips directly
// from video planes. Drawing a second canvas can convert a whole HD frame.
// Keep only 32 block averages between probes. Never move on this hint alone.
function motionProbe(reference) {
  const sums = new Uint16Array(32)
  let bytes, slow = false
  return async (frame, remember) => {
    const rect = frame.visibleRect
    if (slow || !rect || !frame.copyTo || rect.width < 128 || rect.width > 4096 || rect.height < 32) return
    const rgb = ['RGBA', 'RGBX', 'BGRA', 'BGRX'].includes(frame.format)
    if (!rgb && !['I420', 'I420A', 'NV12'].includes(frame.format)) return
    const width = rect.width & ~1
    const started = performance.now()
    const size = 2 * width * (rgb ? 4 : 3)
    if (bytes?.length !== size) bytes = new Uint8Array(size)
    try {
      // Two scanlines per band and 16 samples per column in each strip.
      for (let i = 0; i < 8; i++) {
        const y = (rect.y + (i + .5) * rect.height / 8) & ~1
        const [plane] = await frame.copyTo(bytes, { rect: { x: rect.x, y, width, height: 2 } })
        for (let j = 0; j < 128; j++) {
          const x = Math.floor((j + .5) * width / 128)
          const p = plane.offset + (rgb ? 4 * x : x)
          sums[(i >> 1) * 8 + (j >> 4)] += rgb ?
            (bytes[p] + 2 * bytes[p + 1] + bytes[p + 2]) >> 2 : bytes[p]
        }
        // Some browsers back each tiny copy with an expensive GPU readback.
        // Stop probing there and just run detection at the normal cadence.
        if (performance.now() - started > 4) { slow = true; return }
      }
      let changes = 0
      for (let i = 0; i < sums.length; i++) {
        const level = sums[i] >> 5
        if (remember) reference[i] = level
        else if (Math.abs(level - reference[i]) > 18) changes++
      }
      return changes >= 2
    } catch (error) {
      if (error.name === 'SecurityError') throw error
      slow = true
    } finally {
      bytes.fill(0)
      sums.fill(0)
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
  // The staged image already has the verifier's exact dimensions. Read
  // it directly instead of copying it to a second 320 pixel canvas.
  const height = Math.round(320 * ratio)
  const stage = new OffscreenCanvas(320, height).getContext('2d', { alpha: false })
  const smallHeight = Math.round(160 * ratio)
  const small = new OffscreenCanvas(160, smallHeight).getContext('2d', { alpha: false, willReadFrequently: true })
  function probe() {
    try {
      small.drawImage(stage.canvas, 0, 0, 160, smallHeight)
      return detect(cpu, small)
    } finally {
      small.clearRect(0, 0, 160, smallHeight)
    }
  }
  const verify = () => detect(cpu, stage)
  const reference = new Uint8Array(32)
  const changed = motionProbe(reference)
  let resting, due
  return async (frame, at, reset) => {
    if (reset !== undefined) {
      advance = schedule(width, reset)
      resting = null
    }
    if (resting && at < due - .05 && (await changed(frame, false)) === false) {
      return { ...resting, at, next: Math.min(.4, due - at) }
    }
    reference.fill(0)
    try {
      stage.drawImage(frame, 0, 0, 320, height)
      const view = advance(at, probe, verify)
      resting = view.next >= .8 ? view : null
      if (!resting) return view
      if (await changed(frame, true) === undefined) {
        resting = null
        return { ...view, next: .8 }
      }
      due = at + view.next
      return { ...view, next: .4 }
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
      postMessage({ type: 'view', view: await sample(data.frame, data.at, data.reset) })
    } else throw Error()
  } catch {
    postMessage({ type: 'stop' })
    self.close()
  } finally {
    data.frame?.close()
  }
}
