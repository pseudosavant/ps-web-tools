import { test } from 'node:test'
import assert from 'node:assert/strict'
import { estimateColor, createColorMeter } from '../camera-color.js'

function chart(low, high, cast = [1, 1, 1]) {
  const data = new Uint8ClampedArray(64 * 36 * 4)
  for (let i = 0; i < data.length; i += 4) {
    const y = low + (high - low) * (i / 4 % 64) / 63
    for (let c = 0; c < 3; c++) data[i + c] = y * cast[c]
    data[i + 3] = 255
  }
  return data
}

test('contrast expands the 35 to 158 range while protecting the ends and ignoring outliers', () => {
  const data = chart(35, 158)
  data.fill(0, 0, 16)
  data.fill(255, 16, 32)
  const [r, g, b, bias] = estimateColor(data, { autoContrast: true })
  assert.equal(r, g)
  assert.equal(g, b)
  const apply = code => r * code + bias * 255
  assert.ok(apply(35) > 5 && apply(35) < 15)
  assert.ok(apply(158) > 240 && apply(158) < 250)
  for (const sample of [chart(0, 255), chart(2, 19), chart(110, 110), chart(250, 255)]) {
    assert.deepEqual([...estimateColor(sample, { autoContrast: true, whiteBalance: true })], [1, 1, 1, 0])
  }
})

test('white balance is independent, conservative, and ignores highly saturated surfaces', () => {
  const data = chart(70, 190, [1.1, 1, .9])
  const [r, g, b, bias] = estimateColor(data, { whiteBalance: true })
  assert.equal(bias, 0)
  assert.ok(r < g && g < b && r > .89 && b < 1.11)
  assert.ok(Math.abs(1.1 * r - .9 * b) < .06)
  assert.deepEqual([...estimateColor(chart(60, 170, [1, .4, .3]), { whiteBalance: true })], [1, 1, 1, 0])
  assert.deepEqual([...estimateColor(data, {})], [1, 1, 1, 0])
})

test('one tiny reading every half second, followed by a smooth transition on real frames', t => {
  let draws = 0
  const original = globalThis.OffscreenCanvas
  globalThis.OffscreenCanvas = class {
    constructor(w, h) { assert.deepEqual([w, h], [64, 36]) }
    getContext() {
      return {
        drawImage() { draws++ }, clearRect() {},
        getImageData: () => ({ data: chart(35, 158) })
      }
    }
  }
  t.after(() => {
    if (original) globalThis.OffscreenCanvas = original
    else delete globalThis.OffscreenCanvas
  })
  assert.equal(createColorMeter({}), undefined)
  const meter = createColorMeter({ autoContrast: true })
  const start = meter.read(null, true, 0)[0]
  assert.ok(start > 1.8)
  assert.equal(meter.due(490), false)
  assert.equal(meter.due(500), true)
  assert.equal(meter.due(501), false)
  meter.accept(chart(0, 255))
  let last = start
  for (let i = 0; i < 100; i++) {
    const gain = meter.read(null, true, 501 + 33 * i)[0]
    assert.ok(gain <= last && last - gain < .1)
    last = gain
  }
  assert.ok(last < 1.03)
  assert.equal(draws, 1)
  meter.read(null, false, 4100)
  assert.equal(draws, 2)
})
