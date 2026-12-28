import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fitZoom, fittedImage } from '../share-zoom.js'

test('a fitted image cannot pan beyond its edges or into letterboxing', () => {
  const box = fittedImage(800, 600, 1920, 1080)
  assert.deepEqual(box, { width: 800, height: 600, imageWidth: 800, imageHeight: 450 })
  assert.deepEqual(fitZoom(box, 0, -800, 600), { scale: 1, x: 0, y: 0 })
  assert.deepEqual(fitZoom(box, 1.25, -800, 600), { scale: 1.25, x: -100, y: 0 })
  assert.deepEqual(fitZoom(box, 2, 800, -600), { scale: 2, x: 400, y: -150 })
  assert.deepEqual(fitZoom(box, 100, 8000, -6000), { scale: 5, x: 1600, y: -825 })
})

test('portrait screen shares remain centered in a landscape viewport until the image fills the width', () => {
  const box = fittedImage(1600, 900, 720, 1280)
  assert.deepEqual(fitZoom(box, 3, 1000, -1000), { scale: 3, x: 0, y: -900 })
  assert.deepEqual(fitZoom(box, 4, 1000, 400), { scale: 4, x: 212.5, y: 400 })
})

test('fitting the entire picture remains stable through fractional layout and unavailable dimensions', () => {
  for (const w of [130, 360, 844, 1280]) {
    for (const h of [99, 289, 768, 897]) {
      for (const ratio of [0, .55, 1.6, 2.3]) {
        const box = fittedImage(w, h, ratio * 100, 100)
        assert.deepEqual(fitZoom(box, 1, 5, 5), { scale: 1, x: 0, y: 0 })
      }
    }
  }
})
