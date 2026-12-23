const preferenceKey = 'ps-web-tools-meeting-camera-background'
const databaseName = 'ps-web-tools-meeting-background'
const imageStore = 'images'
const imageKey = 'current'
const acceptedImageTypes = new Set(['image/jpeg', 'image/png', 'image/webp'])
const maxImageBytes = 20 * 1024 * 1024
const maxImageSide = 1600

export const blurStrength = Object.freeze({ 'very-low': 0.075, low: 0.15, medium: 0.35, high: 0.55, 'very-high': 1 })
const blurScale = 2

export function normalizeBlurLevel(level) {
  return typeof level === 'string' && Object.hasOwn(blurStrength, level) ? level : 'low'
}

export function normalizeOutputHeight(height) {
  return height === 1080 ? 1080 : 720
}

export function isXL(detail) {
  return detail === 'xl' || detail === 'xl-webgpu'
}

export function normalizeDetail(value) {
  return value === 'light' || isXL(value) ? value : 'auto'
}

// An XL preference can outlive the driver or move to a different browser.
// Keep the choice while probing, then fall back without changing storage.
export function availableDetail(value, support, mobile) {
  const detail = normalizeDetail(value)
  if (!isXL(detail)) return detail
  const supported = detail === 'xl' ? support?.webgl : support?.packedXL
  return mobile || (support && !supported) ? 'auto' : detail
}

// No override means adaptive detail, including for existing preferences.
function detailPreference(value) {
  const detail = normalizeDetail(value)
  return detail === 'auto' ? {} : { detail }
}

function savedBlurLevel({ mode, blurLevel, blurScale: scale }) {
  // Keep an enabled blur at its original strength across both older scales.
  // The old default Medium was also saved by unrelated changes while blur was off.
  if (scale === undefined) {
    if (blurLevel === 'high' || (blurLevel === undefined && mode === 'blur')) return 'very-high'
    if (blurLevel === 'medium') return mode === 'blur' ? 'high' : 'low'
  }
  return normalizeBlurLevel(blurLevel)
}

function imagePreferences(settings) {
  // Earlier releases omitted unchecked options. Preserve explicit opt-outs
  // from now on. Keep the more expensive grain filter strictly opt-in.
  return {
    autoContrast: settings.autoContrast !== false,
    whiteBalance: settings.whiteBalance !== false,
    ...(settings.denoise === true ? { denoise: true } : {}),
    ...([720, 1080].includes(settings.adjustmentHeight) ? { adjustmentHeight: settings.adjustmentHeight } : {})
  }
}

export function readBackgroundPreference() {
  try {
    const saved = JSON.parse(localStorage.getItem(preferenceKey))
    if (saved && ['off', 'blur', 'replace'].includes(saved.mode)) {
      return { mode: saved.mode, blurLevel: savedBlurLevel(saved), outputHeight: normalizeOutputHeight(saved.outputHeight),
        ...detailPreference(saved.detail), ...imagePreferences(saved) }
    }
  } catch { /* The default also works without storage. */ }
  return { mode: 'off', blurLevel: 'low', outputHeight: 720, ...imagePreferences({}) }
}

export function rememberBackgroundPreference({ mode, blurLevel, outputHeight, detail, ...options }) {
  try {
    localStorage.setItem(preferenceKey, JSON.stringify({
      mode, blurScale, blurLevel: normalizeBlurLevel(blurLevel), outputHeight: normalizeOutputHeight(outputHeight),
      ...detailPreference(detail), ...imagePreferences(options)
    }))
  } catch { /* This call still uses the preference. */ }
}

function openImageStore() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(databaseName, 1)
    request.onupgradeneeded = () => request.result.createObjectStore(imageStore)
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export async function readBackgroundImage() {
  const database = await openImageStore()
  try {
    const saved = await new Promise((resolve, reject) => {
      const request = database.transaction(imageStore).objectStore(imageStore).get(imageKey)
      request.onsuccess = () => resolve(request.result)
      request.onerror = () => reject(request.error)
    })
    if (typeof saved?.name !== 'string') return null
    if (saved.blob instanceof Blob) return saved
    if (!(saved.bytes instanceof ArrayBuffer) || !saved.bytes.byteLength ||
        saved.bytes.byteLength > maxImageBytes || !acceptedImageTypes.has(saved.type)) return null
    return { name: saved.name, blob: new Blob([saved.bytes], { type: saved.type }) }
  } finally { database.close() }
}

function writeBackgroundImage(database, image) {
  return new Promise((resolve, reject) => {
    const transaction = database.transaction(imageStore, 'readwrite')
    transaction.oncomplete = resolve
    transaction.onabort = () => reject(transaction.error)
    const store = transaction.objectStore(imageStore)
    if (image) store.put(image, imageKey)
    else store.delete(imageKey)
  })
}

export async function rememberBackgroundImage(image) {
  const database = await openImageStore()
  try {
    try {
      await writeBackgroundImage(database, image)
    } catch (error) {
      // Some WebKit storage modes can store bytes but reject Blob records.
      if (!image || !['UnknownError', 'DataCloneError', 'AbortError'].includes(error?.name)) throw error
      const { blob, name } = image
      await writeBackgroundImage(database, { name, bytes: await blob.arrayBuffer(), type: blob.type })
    }
  } finally { database.close() }
}

export async function prepareBackgroundImage(file) {
  if (!file.size || file.size > maxImageBytes ||
      !(file.type ? acceptedImageTypes.has(file.type) : /\.(?:jpe?g|png|webp)$/i.test(file.name))) {
    throw new Error('Unsupported background image')
  }
  const url = URL.createObjectURL(file)
  const source = new Image()
  try {
    source.src = url
    await source.decode()
    if (!source.naturalWidth || !source.naturalHeight) throw new Error('Empty background image')
    const scale = Math.min(1, maxImageSide / Math.max(source.naturalWidth, source.naturalHeight))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(source.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(source.naturalHeight * scale))
    const context = canvas.getContext('2d', { alpha: false })
    if (!context) throw new Error('Background image could not be prepared')
    context.fillStyle = '#162b42'
    context.fillRect(0, 0, canvas.width, canvas.height)
    context.drawImage(source, 0, 0, canvas.width, canvas.height)
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.9))
    if (!blob) throw new Error('Background image could not be prepared')
    return { blob, name: file.name }
  } finally { URL.revokeObjectURL(url) }
}
