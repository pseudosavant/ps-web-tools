import { createWorker } from './resources.js'

import { isMobileDevice } from './mobile.js'

let support, capabilities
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
      capabilities = packedXL && webgpu ? { webgl, webgpu, packedXL } : { webgl, webgpu }
      resolve(capabilities)
    }
    const timer = setTimeout(() => finish(), 4000)
    try {
      worker = createWorker('longpipe-support.js')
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

export function preferredRenderer(mode, available = capabilities, mobile = isMobileDevice()) {
  // Standalone adjustments have no mask. Use the direct video path on
  // capable desktops, independent of any saved blur renderer.
  if (mode === 'off') return available?.webgpu && (!available.webgl || (!mobile && available.packedXL)) ? 'webgpu' : 'webgl'
  if (mode !== 'blur' && mode !== 'replace') return 'webgl'
  if (temporary.has(mode)) return temporary.get(mode)
  try {
    const saved = localStorage.getItem(key(mode))
    if (saved === 'webgpu' || saved === 'webgl') return saved
  } catch { /* Storage may be disabled. */ }
  // Choose after the worker probe. Never compete with a live camera by
  // compiling two networks for a benchmark. Mobile keeps its lighter path.
  return available?.webgpu && (!available.webgl || (!mobile && available.packedXL)) ? 'webgpu' : 'webgl'
}

export function rememberRenderer(mode, backend) {
  if (mode !== 'blur' && mode !== 'replace') return
  try {
    localStorage.setItem(key(mode), backend === 'webgpu' ? 'webgpu' : 'webgl')
    temporary.delete(mode)
  } catch { temporary.set(mode, backend) }
}

export function clearRenderers() {
  temporary.clear()
  for (const mode of ['blur', 'replace']) localStorage.removeItem(key(mode))
}
