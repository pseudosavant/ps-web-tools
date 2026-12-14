import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readBackgroundImage, readBackgroundPreference, rememberBackgroundImage, rememberBackgroundPreference } from '../background-settings.js'

const image = { name: 'mountain.png', blob: new Blob(['processed pixels'], { type: 'image/jpeg' }) }

test('blur strength defaults to medium, retains existing blur and persists independently of effect mode', t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const items = new Map()
  const storage = { getItem: key => items.get(key) ?? null, setItem: (key, value) => items.set(key, value) }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original)
    else delete globalThis.localStorage
  })
  assert.deepEqual(readBackgroundPreference(), { mode: 'off', gpu: false, blurLevel: 'medium' })
  const key = 'ps-web-tools-meeting-camera-background'
  storage.setItem(key, JSON.stringify({ mode: 'blur', gpu: true }))
  assert.deepEqual(readBackgroundPreference(), { mode: 'blur', gpu: true, blurLevel: 'high' })
  storage.setItem(key, JSON.stringify({ mode: 'replace', gpu: true }))
  assert.equal(readBackgroundPreference().blurLevel, 'medium')
  for (const mode of ['blur', 'off', 'replace']) {
    rememberBackgroundPreference({ mode, gpu: false, blurLevel: 'low' })
    assert.deepEqual(readBackgroundPreference(), { mode, gpu: false, blurLevel: 'low' })
  }
  storage.setItem(key, JSON.stringify({ mode: 'blur', gpu: false, blurLevel: 'invalid' }))
  assert.equal(readBackgroundPreference().blurLevel, 'medium')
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
