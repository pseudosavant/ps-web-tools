import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fullscreenAPI } from '../controls.js'

function mockDocument() {
  const doc = {
    documentElement: {
      requestFullscreen() { doc.fullscreenElement = this },
      webkitRequestFullscreen() { doc.webkitFullscreenElement = this }
    },
    fullscreenEnabled: true,
    webkitFullscreenEnabled: true,
    exitFullscreen() { this.fullscreenElement = null },
    webkitExitFullscreen() { this.webkitFullscreenElement = null }
  }
  return doc
}

test('full screen prefers the standard API and tracks the current element', async () => {
  const doc = mockDocument()
  const api = fullscreenAPI(doc)
  assert.equal(api.active, false)
  await api.toggle()
  assert.equal(doc.fullscreenElement, doc.documentElement)
  assert.equal(api.active, true)
  await api.toggle()
  assert.equal(api.active, false)
})

test('a complete WebKit API works when the standard API is unavailable', async () => {
  const doc = mockDocument()
  delete doc.documentElement.requestFullscreen
  const api = fullscreenAPI(doc)
  await api.toggle()
  assert.equal(doc.webkitFullscreenElement, doc.documentElement)
  assert.equal(api.active, true)
  await api.toggle()
  assert.equal(api.active, false)
})

test('video-only browsers, denied permissions and incomplete methods offer no button', () => {
  const doc = mockDocument()
  assert.equal(fullscreenAPI({ documentElement: {}, video: { webkitEnterFullscreen() {} } }), null)
  assert.equal(fullscreenAPI({ ...doc, fullscreenEnabled: false, webkitFullscreenEnabled: false }), null)
  assert.equal(fullscreenAPI({ ...doc, fullscreenEnabled: undefined, webkitFullscreenEnabled: undefined }), null)
  assert.equal(fullscreenAPI({ ...doc, documentElement: {} }), null)
  assert.equal(fullscreenAPI({ ...doc, exitFullscreen: undefined, webkitExitFullscreen: undefined }), null)
  delete doc.documentElement.webkitRequestFullscreen
  delete doc.exitFullscreen
  assert.equal(fullscreenAPI(doc), null)
})
