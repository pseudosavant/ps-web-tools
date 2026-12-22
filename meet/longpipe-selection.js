import { backgroundLimits } from './mobile.js'

let support
export function detectBackgroundSupport() {
  if (typeof Worker !== 'function' || typeof createImageBitmap !== 'function' ||
      typeof globalThis.HTMLCanvasElement?.prototype.captureStream !== 'function') {
    return Promise.resolve({ webgl: false, webgpu: false })
  }
  // Settings and camera startup share one short probe per page. A stalled
  // WebGPU adapter request must not take a working WebGL renderer with it.
  return support ??= new Promise(resolve => {
    let worker, webgl = false
    const finish = (webgpu = false, packedXL = false) => {
      clearTimeout(timer)
      worker?.terminate()
      resolve(packedXL && webgpu ? { webgl, webgpu, packedXL } : { webgl, webgpu })
    }
    const timer = setTimeout(() => finish(), 4000)
    try {
      worker = new Worker(new URL('./longpipe-support.js', import.meta.url), { type: 'module' })
      worker.addEventListener('message', ({ data }) => {
        webgl = data?.webgl === true
        if (!data?.pending) finish(data?.webgpu === true, data?.packedXL === true)
      })
      worker.addEventListener('error', event => { event.preventDefault(); finish() })
      worker.addEventListener('messageerror', () => finish())
    } catch { finish() }
  })
}

// Store only the preferred renderer, never a graphics identifier or timings.
const key = mode => 'ps-web-tools-meeting-renderer-' + mode
const temporary = new Map()

export function preferredRenderer(mode) {
  if (mode !== 'blur' && mode !== 'replace') return 'webgl'
  if (temporary.has(mode)) return temporary.get(mode)
  try {
    if (localStorage.getItem(key(mode)) === 'webgpu') return 'webgpu'
  } catch { /* Storage may be disabled. */ }
  return 'webgl'
}

export function rememberRenderer(mode, backend) {
  if (mode !== 'blur' && mode !== 'replace') return
  try {
    if (backend === 'webgpu') localStorage.setItem(key(mode), 'webgpu')
    else localStorage.removeItem(key(mode))
    temporary.delete(mode)
  } catch { temporary.set(mode, backend) }
}

export function clearRenderers() {
  temporary.clear()
  for (const mode of ['blur', 'replace']) localStorage.removeItem(key(mode))
}

// Favor the more widely supported WebGL path when the difference is small.
// Require a win on typical frames and guard against long pauses on WebGPU.
export function chooseRenderer(gl, gpu) {
  if (gl.length !== gpu.length || gl.length < 12 ||
      [...gl, ...gpu].some(value => !Number.isFinite(value) || value <= 0)) return 'webgl'
  const wins = gpu.filter((value, i) => value < gl[i]).length
  const sorted = samples => [...samples].sort((a, b) => a - b)
  const a = sorted(gl), b = sorted(gpu)
  const middle = Math.floor(a.length / 2)
  const tail = Math.floor(a.length * .9)
  return wins >= gl.length * .7 && b[middle] <= a[middle] * .85 &&
    a[middle] - b[middle] >= 1 && b[tail] <= a[tail] * 1.1 ? 'webgpu' : 'webgl'
}

// Run only on explicit request. The test never opens a camera, reads the
// preview or uses the chosen background. Alternate order to share GPU load.
export async function compareRenderers({ mode, signal, outputHeight, detail }) {
  signal.throwIfAborted()
  const { startCompositeWorker } = await import('./longpipe-effects.js')
  signal.throwIfAborted()
  const { mobile, height } = backgroundLimits(outputHeight)
  const source = document.createElement('canvas')
  source.height = height
  source.width = Math.floor(height * 8 / 9) * 2
  const ctx = source.getContext('2d')
  const pattern = ctx.createLinearGradient(0, 0, source.width, source.height)
  pattern.addColorStop(0, '#7a9cb6')
  pattern.addColorStop(1, '#32445f')
  const workers = []
  const samples = [[], []]
  const controller = new AbortController()
  const cancel = () => controller.abort(signal.reason)
  const timeout = setTimeout(() => controller.abort(), 20000)
  signal.addEventListener('abort', cancel, { once: true })
  try {
    for (const backend of ['webgl', 'webgpu']) {
      workers.push(await startCompositeWorker({
        mode, backend, signal: controller.signal, benchmark: true, learned: !mobile && detail !== 'light',
        width: mobile ? 384 : 448, height: mobile ? 224 : 256
      }))
    }
    // Four-frame bursts approximate the live pipeline's fence cadence.
    // Discard the first two bursts so shader compilation cannot pick a winner.
    const count = 4
    for (let frame = 0; frame < 14; frame++) {
      ctx.fillStyle = pattern
      ctx.fillRect(0, 0, source.width, height)
      ctx.fillStyle = '#f2d4ba'
      ctx.beginPath()
      ctx.arc(source.width / 2 + Math.sin(frame * .35) * 45, height * .48, height * .22, 0, 2 * Math.PI)
      ctx.fill()
      for (const index of frame % 2 ? [0, 1] : [1, 0]) {
        const worker = workers[index]
        const start = performance.now()
        for (let i = 0; i < count; i++) {
          const result = await worker.render(source, .15, 3000, i === count - 1)
          result.close()
        }
        // Include bitmap transfers and wait for the final frame's GPU work.
        if (!Number.isFinite(worker.gpuMs)) throw new Error('No GPU timing')
        if (frame >= 2) samples[index].push((performance.now() - start) / count)
      }
    }
    controller.signal.throwIfAborted()
    const selected = chooseRenderer(...samples)
    rememberRenderer(mode, selected)
    return selected
  } finally {
    clearTimeout(timeout)
    signal.removeEventListener('abort', cancel)
    controller.abort()
    for (const worker of workers) worker.close()
  }
}
