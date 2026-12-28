// Substituted for resources.js in the self-contained build only.
export const embedded = true

export function entryUrl(page) {
  const url = new URL(page)
  url.username = url.password = url.hash = url.search = ''
  return url
}

function block(name) {
  const tag = document.getElementById('meet-asset-' + name)
  if (tag?.type !== 'application/octet-stream') throw Error('Missing embedded resource')
  return tag.textContent
}

function decode(data) {
  if (Uint8Array.fromBase64) return Uint8Array.fromBase64(data)
  const text = atob(data)
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < bytes.length; i++) bytes[i] = text.charCodeAt(i)
  return bytes
}

// Each worker bundle has no imports left. Release its bootstrap URL on
// first contact, failure or early cancellation. Request weights only when
// needed, so a color adjustment does not unpack any segmentation networks.
export function createWorker(name) {
  const url = URL.createObjectURL(new Blob([decode(block(name))], { type: 'text/javascript' }))
  const release = () => URL.revokeObjectURL(url)
  try {
    const worker = new Worker(url, { type: 'module' })
    const stop = worker.terminate.bind(worker)
    worker.terminate = () => { release(); stop() }
    worker.addEventListener('error', release, { once: true })
    worker.addEventListener('message', release, { once: true })
    worker.addEventListener('message', event => {
      const port = event.ports[0]
      if (!port || typeof event.data?.asset !== 'string') return
      event.stopImmediatePropagation()
      try { port.postMessage(block(event.data.asset)) }
      catch { port.postMessage(null) }
      finally { port.close() }
    })
    return worker
  } catch (error) {
    release()
    throw error
  }
}

function fromPage(name) {
  return new Promise((resolve, reject) => {
    const { port1, port2 } = new MessageChannel()
    port1.onmessage = ({ data }) => {
      port1.close()
      if (data) resolve(data)
      else reject(Error('Missing worker resource'))
    }
    self.postMessage({ asset: name }, [port2])
  })
}

// The decoded bytes already own a complete buffer. Skip copying large
// weights into and back out of a synthetic Response in the workers.
export async function readBinary(name, { integrity, signal } = {}) {
  signal?.throwIfAborted()
  const bytes = decode(typeof document === 'undefined' ? await fromPage(name) : block(name))
  if (integrity) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    if (integrity !== 'sha256-' + btoa(String.fromCharCode(...digest))) throw Error('Framing model mismatch')
  }
  signal?.throwIfAborted()
  return bytes.buffer
}

export async function readAsset(name, options) {
  const bytes = await readBinary(name, options)
  const type = name.endsWith('.webp') ? 'image/webp' : 'application/octet-stream'
  return new Response(bytes, { headers: { 'Content-Type': type } })
}
