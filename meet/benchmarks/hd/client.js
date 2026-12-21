import { blurStrength } from '../../background-settings.js'

// Exactly one request at a time. One in-flight frame plus a latest-only reader
// keeps a slow model from building an ever-growing backlog of camera frames.
export function createLabWorker() {
  const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })
  let busy, error
  function close(reason = 'Worker closed') {
    worker.terminate()
    error = new Error(reason)
    busy?.reject(error)
    busy = null
  }
  worker.onerror = event => close(event.message || 'Failed to start lab worker')
  worker.onmessageerror = () => close('Invalid worker response')
  worker.onmessage = ({ data }) => {
    if (data.error) return close(data.error)
    if (busy) busy.resolve(data)
    else data.output?.close()
    busy = null
  }
  function send(data) {
    if (error) return Promise.reject(error)
    if (busy) throw new Error('Overlapping frames')
    const timer = setTimeout(() => close('Timed out waiting for effect'), 30000)
    return new Promise((resolve,reject) => {
      busy = { resolve, reject }
      worker.postMessage(data, [data.frame, data.config?.surface].filter(Boolean))
    }).finally(() => clearTimeout(timer))
  }
  return {
    init: (config, portrait = false) => send({ config, portrait }),
    render: (frame, now, { reset = false, size, strength = blurStrength.low } = {}) =>
      send({ frame, now, reset, size, strength }),
    close
  }
}
