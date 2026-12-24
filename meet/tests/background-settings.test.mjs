import assert from 'node:assert/strict'
import { test } from 'node:test'
import { normalizeDetail, readBackgroundImage, readBackgroundPreference, rememberBackgroundImage, rememberBackgroundPreference } from '../background-settings.js'

const image = { name: 'mountain.png', blob: new Blob(['processed pixels'], { type: 'image/jpeg' }) }

function preferences(t) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const items = new Map()
  const storage = { getItem: key => items.get(key) ?? null, setItem: (key, value) => items.set(key, value) }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else delete globalThis.localStorage
  })
  const key = 'ps-web-tools-meeting-camera-background'
  return value => storage.setItem(key, JSON.stringify(value))
}

test('only bundled scene IDs survive a camera preference round trip', t => {
  const raw = preferences(t)
  for (const preset of ['default', 'studio', 'office', 'library', 'garden']) {
    rememberBackgroundPreference({ mode: 'replace', preset })
    assert.equal(readBackgroundPreference().preset, preset)
  }
  for (const preset of [undefined, 'https://example.org/image', '../file', ['garden'], 'unknown']) {
    raw({ mode: 'replace', preset })
    assert.equal(readBackgroundPreference().preset, undefined)
  }
})

test('camera grain reduction is opt-in and only accepts an explicit saved boolean', t => {
  const saveRaw = preferences(t)
  for (const mode of ['blur', 'replace', 'off']) {
    for (const denoise of [undefined, null, 1, false, 'true', 'false', [], {}]) {
      saveRaw({ mode, denoise })
      assert.equal(readBackgroundPreference().denoise, undefined)
    }
    rememberBackgroundPreference({ mode, denoise: true })
    assert.equal(readBackgroundPreference().denoise, true)
    rememberBackgroundPreference({ mode, denoise: false, autoContrast: true, whiteBalance: true })
    assert.equal(readBackgroundPreference().autoContrast, true)
    assert.equal(readBackgroundPreference().whiteBalance, true)
    rememberBackgroundPreference({ mode, autoContrast: 'true', whiteBalance: 1 })
    assert.equal(readBackgroundPreference().autoContrast, true)
    assert.equal(readBackgroundPreference().whiteBalance, true)
    assert.equal(readBackgroundPreference().denoise, undefined)
  }
})

const colors = { autoContrast: true, whiteBalance: true }

test('missing color preferences default on and independent opt-outs survive other changes', t => {
  const saveRaw = preferences(t)
  saveRaw({ mode: 'blur', denoise: true })
  assert.equal(readBackgroundPreference().autoContrast, true)
  assert.equal(readBackgroundPreference().whiteBalance, true)
  for (const key of Object.keys(colors)) {
    const saved = { ...colors, [key]: false, adjustmentHeight: 1080 }
    rememberBackgroundPreference({ ...saved, mode: 'off' })
    rememberBackgroundPreference({ ...readBackgroundPreference(), mode: 'replace', blurLevel: 'high' })
    assert.deepEqual(readBackgroundPreference(), { mode: 'replace', blurLevel: 'high', outputHeight: 720, ...saved })
  }
})

test('new users start with background off and low blur, and all five strengths persist independently of effect mode', t => {
  const saveRaw = preferences(t)
  assert.deepEqual(readBackgroundPreference(), { mode: 'off', blurLevel: 'low', outputHeight: 720, ...colors })
  for (const mode of ['blur', 'off', 'replace']) {
    for (const blurLevel of ['very-low', 'low', 'medium', 'high', 'very-high']) {
      rememberBackgroundPreference({ mode, blurLevel })
      assert.deepEqual(readBackgroundPreference(), { mode, blurLevel, outputHeight: 720, ...colors })
    }
  }
  for (const blurLevel of ['invalid', 'toString', ['high'], null]) {
    saveRaw({ mode: 'blur', blurLevel })
    assert.equal(readBackgroundPreference().blurLevel, 'low')
  }
})

test('retired detail overrides never pin a renderer or change saved background choices', t => {
  const saveRaw = preferences(t)
  for (const detail of ['light', 'xl', 'xl-webgpu']) {
    for (const mode of ['blur', 'replace', 'off']) {
      const expected = { mode, outputHeight: 1080, blurLevel: 'medium', ...colors }
      saveRaw({ ...expected, blurScale: 2, detail })
      assert.deepEqual(readBackgroundPreference(), expected)
      rememberBackgroundPreference({ ...expected, detail })
      assert.deepEqual(readBackgroundPreference(), expected)
    }
  }
  for (const detail of ['auto', undefined, 'XL', ['xl'], 'toString', null, 1]) {
    assert.equal(normalizeDetail(detail), 'auto')
    saveRaw({ mode: 'blur', detail })
    assert.equal(normalizeDetail(readBackgroundPreference().detail), 'auto')
    rememberBackgroundPreference({ mode: 'replace', detail })
    assert.equal(normalizeDetail(readBackgroundPreference().detail), 'auto')
  }
})

test('only an explicit 1080p choice raises the ceiling and survives toggling effects', t => {
  const saveRaw = preferences(t)
  for (const mode of ['blur', 'off', 'replace']) {
    rememberBackgroundPreference({ mode, outputHeight: 1080, blurLevel: 'medium' })
    assert.deepEqual(readBackgroundPreference(), { mode, outputHeight: 1080, blurLevel: 'medium', ...colors })
  }
  for (const outputHeight of [null, true, 9999, '1080', [1080], 0, undefined, 720]) {
    saveRaw({ mode: 'blur', blurScale: 2, outputHeight })
    assert.equal(readBackgroundPreference().outputHeight, 720)
  }
  rememberBackgroundPreference({ mode: 'replace', outputHeight: 2160 })
  assert.equal(JSON.parse(localStorage.getItem('ps-web-tools-meeting-camera-background')).outputHeight, 720)
})

test('old acceleration choices preserve the requested effect and disappear on the next save', t => {
  const saveRaw = preferences(t)
  for (const mode of ['off', 'blur', 'replace']) {
    for (const gpu of [undefined, true, false]) {
      saveRaw({ mode, gpu, blurLevel: 'medium', blurScale: 2 })
      const expected = { mode, blurLevel: 'medium', outputHeight: 720, ...colors }
      assert.deepEqual(readBackgroundPreference(), expected)
      rememberBackgroundPreference({ ...expected, gpu })
      const stored = JSON.parse(localStorage.getItem('ps-web-tools-meeting-camera-background'))
      assert.deepEqual(stored, { ...expected, blurScale: 2 })
      assert.deepEqual(readBackgroundPreference(), expected)
    }
  }
})

test('old enabled blur keeps its actual strength and an inactive former default becomes low', t => {
  const saveRaw = preferences(t)
  for (const [mode, blurLevel, expected] of [
    ['blur', undefined, 'very-high'], ['blur', 'low', 'low'], ['blur', 'medium', 'high'], ['blur', 'high', 'very-high'],
    ['replace', undefined, 'low'], ['replace', 'medium', 'low'], ['off', 'medium', 'low'], ['off', 'high', 'very-high']
  ]) {
    saveRaw({ mode, gpu: true, blurLevel })
    const value = readBackgroundPreference()
    assert.deepEqual(value, { mode, blurLevel: expected, outputHeight: 720, ...colors })
    rememberBackgroundPreference(value)
    assert.deepEqual(readBackgroundPreference(), value)
  }
})

// Exercise both failure paths. Some engines reject a Blob before cloning
// and others report an error later while committing the transaction.
function imageStore(t, blobError) {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB')
  const state = { writes: 0, closes: 0, record: null }
  const database = {
    close() { state.closes++ },
    transaction() {
      const transaction = {
        objectStore() {
          return {
            get() {
              const request = { result: state.record }
              queueMicrotask(() => request.onsuccess())
              return request
            },
            put(value) {
              state.writes++
              if (value.blob && blobError) {
                const error = new DOMException('Image write failed', blobError)
                if (blobError === 'DataCloneError') throw error
                transaction.error = error
                queueMicrotask(() => transaction.onabort())
                return
              }
              state.record = structuredClone(value)
              queueMicrotask(() => transaction.oncomplete())
            },
            delete() {
              state.record = null
              queueMicrotask(() => transaction.oncomplete())
            },
          }
        },
      }
      return transaction
    },
  }
  const indexedDB = {
    open() {
      const request = { result: database }
      queueMicrotask(() => request.onsuccess())
      return request
    },
  }
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: indexedDB })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'indexedDB', original)
    else delete globalThis.indexedDB
  })
  return state
}

for (const error of [null, 'UnknownError', 'DataCloneError']) {
  test('background image survives save, read and removal with ' + (error ?? 'native Blob storage'), async t => {
    const store = imageStore(t, error)
    await rememberBackgroundImage(image)
    assert.equal(store.writes, error ? 2 : 1)
    assert.ok(error ? store.record.bytes instanceof ArrayBuffer : store.record.blob instanceof Blob)
    const result = await readBackgroundImage()
    assert.equal(result.name, image.name)
    assert.equal(result.blob.type, 'image/jpeg')
    assert.equal(await result.blob.text(), 'processed pixels')
    await rememberBackgroundImage(null)
    assert.equal(await readBackgroundImage(), null)
    assert.equal(store.closes, 4)
  })
}

test('quota errors surface without retrying or overwriting the previous image', async t => {
  const store = imageStore(t, 'QuotaExceededError')
  store.record = image
  await assert.rejects(rememberBackgroundImage({ ...image, name: 'new.jpg' }), { name: 'QuotaExceededError' })
  assert.equal(store.writes, 1)
  assert.equal((await readBackgroundImage()).name, image.name)
  assert.equal(store.closes, 2)
})

test('invalid byte records cannot create an unsupported image', async t => {
  const store = imageStore(t)
  store.record = { name: 'bad.svg', bytes: new ArrayBuffer(16), type: 'image/svg+xml' }
  assert.equal(await readBackgroundImage(), null)
  store.record = { name: 'empty.jpg', bytes: new ArrayBuffer(0), type: 'image/jpeg' }
  assert.equal(await readBackgroundImage(), null)
})
