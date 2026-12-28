import { clearSavedMeetings, savePreference } from './saved-meetings.js'
import { clearRenderers } from './longpipe-selection.js'
import { recentHealth } from './call-health.js'
import { replaceLocalizedField } from './i18n.js'

// Only Room to Meet's preferences are in scope on this shared origin.
const preferences = [
  'ps-web-tools-meeting-display-name',
  'ps-web-tools-meeting-language',
  'ps-web-tools-meeting-camera-background',
  'ps-web-tools-meeting-devices',
  'ps-web-tools-meeting-auto-pin-screen-shares',
  'ps-web-tools-meeting-keep-awake',
  'ps-web-tools-meeting-keep-people-in-frame',
  'ps-web-tools-meeting-hardware-encoding',
  'ps-web-tools-meeting-hide-self',
  'ps-web-tools-meeting-data-saver',
  'ps-web-tools-meeting-video-metrics',
  'ps-web-tools-meeting-keyboard-shortcuts',
  'ps-web-tools-meeting-compact-toolbar',
  'ps-web-tools-meeting-ai-openai',
  'ps-web-tools-meeting-ai-openrouter',
  'ps-web-tools-meeting-ai-provider',
  savePreference,
]
const storageTimeout = 3000

// Reset only between uses. Setting the value alone leaves an editor undo
// stack in some browsers. WebKit can restore text even after a detach.
// Bind events on the containing form or rebind them to the new control.
export function clearPrivateField(field) {
  field.value = ''
  const fresh = field.cloneNode(false)
  field.replaceWith(fresh)
  replaceLocalizedField(field, fresh)
  return fresh
}

function clearRejoinData() {
  const store = globalThis.sessionStorage
  const keys = []
  for (let i = 0; i < store.length; i++) {
    const key = store.key(i)
    if (key?.startsWith('ps-meeting-identity-v1:') || key?.startsWith('meeting-grants/')) keys.push(key)
  }
  for (const key of keys) store.removeItem(key)
}

function clearBackground() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase('ps-web-tools-meeting-background')
    request.onsuccess = resolve
    request.onerror = request.onblocked = reject
  })
}

// A denied storage API, a stalled WebKit database or an open tab must not
// prevent the other stores from being cleared or leave the dialog stuck.
async function tryClear(operation) {
  let timer
  try {
    return await Promise.race([
      Promise.resolve(operation()).then(() => true),
      new Promise(resolve => { timer = setTimeout(() => resolve(false), storageTimeout) }),
    ])
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

export async function clearMeetingData(pendingImageSave) {
  // Preserve the offline shell and model assets. They contain no user settings.
  const results = await Promise.all([
    tryClear(clearRenderers),
    tryClear(() => { for (const key of preferences) localStorage.removeItem(key) }),
    tryClear(clearRejoinData),
    tryClear(() => globalThis.caches?.delete('ps-web-tools-locales-meeting-1')),
    tryClear(clearSavedMeetings),
    tryClear(() => pendingImageSave),
  ])
  // Keep a queued image write from restoring the background after deletion.
  results.push(await tryClear(clearBackground))
  return results.every(Boolean)
}

const stages = [
  'lobbyStart', 'relayReady', 'lobbyNegotiation', 'lobbyConstructed', 'lobbyIce', 'lobbyVerified',
  'callStart', 'callNegotiation', 'callConstructed', 'callIce', 'callVerified', 'admitted', 'mediaPlaying',
  'audioPlaying', 'cameraAttached', 'cameraPlaying', 'screenPlaying',
  'cameraCaptured', 'cameraPublished', 'cameraEncoded', 'cameraSent',
  'cameraReceived', 'cameraDecoded', 'cameraPresented',
]
const count = value => Number.isSafeInteger(value) && value >= 0 && value <= 100_000 ? value : null
const inRange = (value, max) => Number.isFinite(value) && value >= 0 && value <= max

function browserFamily() {
  const ua = globalThis.navigator?.userAgent ?? ''
  if (/Edg(?:e|A|iOS)?\//.test(ua)) return 'Edge'
  if (/Firefox\/|FxiOS\//.test(ua)) return 'Firefox'
  if (/Chrome\/|Chromium\/|CriOS\//.test(ua)) return 'Chromium'
  if (/Safari\//.test(ua)) return 'Safari'
  return 'Other'
}

// Construct a new, bounded report from a fixed list of fields. Never copy
// peer keys, raw stats, exception strings or application state into the file.
export function createDiagnostics({
  version, timing, connections, relays, failures, discoveryFailed, callFailed, history,
} = {}) {
  const recent = recentHealth(history)
  const startupMs = {}
  for (const stage of stages) {
    const value = timing?.[stage]
    if (inRange(value, 3_600_000)) startupMs[stage] = Math.round(value / 10) * 10
  }
  const states = { new: 0, connecting: 0, connected: 0, disconnected: 0, failed: 0, closed: 0, unknown: 0 }
  const routes = { direct: 0, relay: 0, unknown: 0 }
  const peak = { rttMs: null, audioJitterMs: null, audioLossPct: null }
  for (const stats of connections?.values() ?? []) {
    const { state, route } = stats ?? {}
    states[typeof state === 'string' && Object.hasOwn(states, state) ? state : 'unknown']++
    routes[typeof route === 'string' && Object.hasOwn(routes, route) ? route : 'unknown']++
    for (const key of Object.keys(peak)) {
      const value = stats?.[key]
      if (inRange(value, key === 'audioLossPct' ? 100 : 60_000)) {
        peak[key] = Math.max(peak[key] ?? 0, Math.round(value))
      }
    }
  }
  return {
    schemaVersion: recent ? 2 : 1,
    ...(recent && { recent }),
    appVersion: typeof version === 'string' && /^v?\d{1,3}\.\d{1,3}\.\d{1,3}(?:[- ](?:alpha|beta|rc)(?:[.-]?\d{1,3})?)?$/i.test(version) ? version : null,
    browser: browserFamily(),
    startupMs,
    relays: { ready: count(relays?.ready), total: count(relays?.total) },
    failures: { discovery: discoveryFailed === true, call: callFailed === true, peers: count(failures) },
    connections: { states, routes, peak },
  }
}

export function downloadDiagnostics(options) {
  const link = document.createElement('a')
  if (!('download' in link)) throw new Error('Downloads unavailable')
  const json = JSON.stringify(createDiagnostics(options), null, 2)
  const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }))
  try {
    link.download = 'meeting-diagnostics.json'
    link.href = url
    document.body.append(link)
    link.click()
  } finally {
    link.remove()
    setTimeout(() => URL.revokeObjectURL(url), 10_000)
  }
}
