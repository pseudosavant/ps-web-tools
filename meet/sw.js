const cachePrefix = 'ps-web-tools-meet-'
const version = '0.30.0'
const cacheName = cachePrefix + version
let superseded = false
const shell = './index.html'
const assets = [
  './resources.js', './call-health.js',
  './share-zoom.js', './chat-history.js',
  './meeting-archive.js', './transcript-layout.js',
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
  './recordings.js', './recording-session.js', './recording-audio.js', './recording-recovery.js', './recording-files.js',
  './recording-library.js', './recording-import.js', './recording-player.js', './recording-worker.js',
  './recording-player.css', './recording-icons.js',
  './ai-services.js', './transcript.js', './recap.js', './transcript-view.js', './transcript-inputs.js', './speech-audio.js', './speech-timing.js',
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
  const cached = await cache.match(request).catch(() => undefined)
  if (cached) {
    if (cacheableModel(cached, pathname)) return cached
    await cache.delete(request).catch(() => {})
  }

  const response = await fetch(request, { cache: 'no-cache' })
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
  // Never wait for every meeting tab to close. Only switch after a complete
  // install. Taking control must not navigate or restart a running call.
  event.waitUntil(caches.open(cacheName).then(cacheShell).then(async () => {
    // Switching during the navigation's module fetches can leave Edge
    // waiting for minutes. Give that burst a chance to finish. The current
    // navigation already uses fresh files and does not await activation.
    if (self.registration.active) await new Promise(resolve => setTimeout(resolve, 1200))
    return self.skipWaiting()
  }))
})

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys()
    await Promise.all(keys.filter(key => key.startsWith(cachePrefix) && key !== cacheName &&
      /^\d+(?:\.\d+\.\d+)?$/.test(key.slice(cachePrefix.length))).map(key => caches.delete(key)))
    await self.clients.claim()
  })())
})

// Storage can become unavailable after a worker is installed. A failed
// local read must not prevent an online meeting from loading.
async function openCache() {
  try { return await caches.open(cacheName) } catch { return null }
}

async function navigate(event) {
  // Use a fixed URL even for invitations. One conditional request checks
  // the entire release without revalidating dozens of modules on every visit.
  const key = new Request(new URL(shell, self.registration.scope), { cache: 'no-cache', referrerPolicy: 'no-referrer' })
  const lookup = openCache().then(async cache => {
    if (!cache) return {}
    return { cache, installed: await cache.match(key) }
  }).catch(() => ({}))
  let page
  try {
    page = await fetch(key)
  } catch (error) {
    const { installed } = await lookup
    if (installed && !superseded) return installed
    throw error
  }
  if (!page.ok || page.redirected) return page
  const html = await page.clone().text()
  // A navigation can beat the browser's automatic worker update. Until
  // the new worker takes over, bypass this worker's old JS and styles.
  if (!html.includes(`<meta name="room-to-meet-version" content="${version}">`)) {
    // The new page registers sw.js with updateViaCache disabled. Let
    // that and the browser's navigation check update the registration.
    // Starting another update inside this fetch can race the page load.
    superseded = true
  } else {
    // The network already supplied this release. Don't hold up the HTML
    // for a local read that is only needed to repair an evicted shell.
    event.waitUntil(lookup.then(({ cache, installed }) => {
      if (cache && !installed && !superseded && !self.registration.installing && !self.registration.waiting) {
        return cacheShell(cache)
      }
    }).catch(() => {}))
  }
  return page
}

// A browser can reuse a previous page's in-memory module without asking
// this worker, even after a successful update. Keep the durable copy only
// in Cache Storage. Let each new document resolve its code here.
function scopedResponse(response) {
  if (!response.ok || response.redirected) return response
  const headers = new Headers(response.headers)
  headers.set('Cache-Control', 'no-store')
  headers.delete('Content-Encoding')
  headers.delete('Content-Length')
  return new Response(response.body, { headers, status: response.status })
}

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
    if (navigation) return navigate(event)
    const cache = superseded ? null : await openCache()
    const response = !cache || superseded ? await fetch(request, { cache: 'no-cache' }) :
      modelAsset ? await fetchModel(cache, request, url.pathname).catch(() => Response.error()) :
      await cache.match(request).catch(() => undefined) ?? await fetch(request, { cache: 'no-cache' })
    return /\.(?:js|css)$/.test(url.pathname) ? scopedResponse(response) : response
  })())
})
