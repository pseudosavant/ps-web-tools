const cachePrefix = 'ps-web-tools-meet-'
const cacheName = `${cachePrefix}50`
const shell = './index.html'
const assets = [
  shell, './styles.css', './app.js', './call-view.js', './invite.js', './session.js', './transport.js', './media.js', './camera-encoding.js', './camera-health.js',
  './framing.js', './framing-motion.js', './camera-color.js',
  './transfers.js', './input-picker.js', './manifest.webmanifest', './controls.png', './icon-192.png', './icon-512.png',
  './stage.css', './chat-markdown.js', './i18n.js', './mobile.js', './video-quality.js', './privacy-tools.js', './conversation.svg',
  './lobby-privacy.js', './active-call.js', './call-discovery.js', './startup-timing.js',
  './background-settings.js', './background-effects.js', './background-models.js', './longpipe-support.js',
  './longpipe-selection.js', './longpipe-effects.js', './longpipe-worker.js',
  './longpipe-network.js', './longpipe-packed.js', './longpipe-history.js',
  './longpipe-integer.js', './longpipe-xl.js', './longpipe-history-wg.js',
  './longpipe-kernel.js', './longpipe-detail.js', './longpipe-noise.js', './longpipe-webgl.js', './longpipe-webgpu.js',
  './invite-qr.js', './invite-qr.css',
  './invitations.js', './meeting-entry.css', './calendar.js', './calendar.css',
  './saved-meetings.js', './saved-meetings.css', './in-call.js', './in-call.css', './camera-playback.js',
  './call-lifetime.js', './audio-check.js', './audio-check.css', './connection-quality.js', './connection-quality.css',
  './file-offers.js', './file-offers.css',
  './vendor/trystero-0.27.0.js', './vendor/qrcode-generator-2.0.4.js',
]
const assetPaths = new Set(assets.map(asset => new URL(asset, self.registration.scope).pathname))
const entryPaths = new Set(['./', shell].map(path => new URL(path, self.registration.scope).pathname))
const modelPath = new URL('./vendor/background-effects/longpipe/', self.registration.scope).pathname

const framingAssets = new Set(['framing-worker.js', 'framing-network.js', 'vendor/framing/yunet.bin', 'vendor/framing/yunet.wasm']
  .map(path => new URL(path, self.registration.scope).pathname))

function cacheableModel(response, pathname) {
  if (response.status !== 200 || response.redirected) return false
  const type = response.headers.get('Content-Type')?.split(';', 1)[0].trim().toLowerCase()
  if (/\.[cm]?js$/.test(pathname)) return /^(?:application|text)\/(?:x-)?(?:java|ecma)script$/.test(type)
  if (pathname.endsWith('.wasm') && type === 'application/wasm') return true
  return type === 'application/octet-stream' || type === 'binary/octet-stream'
}

async function fetchModel(cache, request, pathname) {
  const cached = await cache.match(request)
  if (cached) {
    if (cacheableModel(cached, pathname)) return cached
    await cache.delete(request).catch(() => {})
  }

  const response = await fetch(request)
  // Hosts and authentication gateways may respond with a 200 HTML page for a missing asset.
  if (cacheableModel(response, pathname)) {
    await cache.put(request, response.clone()).catch(() => {})
  }
  return response
}

function cacheShell(cache) {
  const requests = assets.map(path => new Request(new URL(path, self.registration.scope), { cache: 'reload' }))
  return cache.addAll(requests)
}

self.addEventListener('install', event => {
  // Install a complete release before it can serve a page. Let existing calls
  // finish on the previous worker instead of taking them over mid-session.
  event.waitUntil(caches.open(cacheName).then(cacheShell))
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys()
    await Promise.all(keys.filter(key => key.startsWith(cachePrefix) && key !== cacheName).map(key => caches.delete(key)))
    await self.clients.claim()
  })())
})

self.addEventListener('fetch', event => {
  const { request } = event
  const url = new URL(request.url)
  if (request.method !== 'GET' || url.origin !== self.location.origin) return
  const navigation = request.mode === 'navigate'
  if (navigation && !entryPaths.has(url.pathname)) return
  if (!navigation && (url.search || url.hash)) return
  const modelAsset = framingAssets.has(url.pathname) ||
    (url.pathname.startsWith(modelPath) && /\.(?:js|bin)$/.test(url.pathname))
  if (modelAsset && request.headers.has('Range')) return
  if (!navigation && !assetPaths.has(url.pathname) && !modelAsset) return

  event.respondWith((async () => {
    const cache = await caches.open(cacheName)
    if (modelAsset) return fetchModel(cache, request, url.pathname).catch(() => Response.error())
    // Never use a document URL with query data as a cache key or let a
    // different document under this scope overwrite the meeting shell.
    const key = navigation ? new Request(new URL(shell, self.registration.scope)) : request
    const cached = await cache.match(key)
    if (cached) return cached
    // Another app on this origin can evict the whole cache while this worker
    // stays registered. Repair it on the next visit without delaying the page.
    if (navigation && !self.registration.installing && !self.registration.waiting) {
      event.waitUntil(cacheShell(cache).catch(() => {}))
    }
    return fetch(key)
  })())
})
