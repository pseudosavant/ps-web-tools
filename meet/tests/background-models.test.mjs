import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { runInNewContext } from 'node:vm'

// Run both sides of the model/worker boundary with a tiny fake WebGL backend.
const source = await readFile(new URL('../background-models.js', import.meta.url), 'utf8')
const worker = await readFile(new URL('../background-effects-worker.js', import.meta.url), 'utf8')
const fixture = source.replace('import.meta.url', JSON.stringify(import.meta.url))
  .replace("import(asset('model.js'))", 'library').replaceAll('export ', '') +
  worker.replace("import('./background-models.js')", 'globalThis')

async function start({ bitmapMasks = true, alpha = true, rejectBitmap, invalidSize, loseContext = false, busy = false } = {}) {
  const counters = { shaders: 0, draws: 0, reads: 0, closedMasks: 0, closedFrames: 0 }
  let receive, result, lost = false
  class ImageBitmap {
    width = 2
    height = 1
    close() { counters.closedFrames++ }
  }
  class OffscreenCanvas {
    transferToImageBitmap() {
      lost = loseContext
      return { width: invalidSize ? 0 : 2, height: 1, close() { counters.closedMasks++ } }
    }
  }
  const library = {
    TIER_CONFIG: { small: { canvasRes: { w: 2, h: 1 } } },
    loadWeightsFromBinary: () => ({}),
    TierModel: class {
      output = {}
      run() {}
    },
    WebGLBackend: {
      create: ({ canvas }) => ({
        canvas,
        gl: {
          isContextLost: () => lost, getContextAttributes: () => ({ alpha }),
          TIMEOUT_EXPIRED: 1, WAIT_FAILED: 2,
          fenceSync: () => ({}), deleteSync() {}, clientWaitSync: () => busy ? 1 : 0
        },
        async sync() { counters.waits = (counters.waits || 0) + 1 },
        ops: { Input: () => ({ setSource() {}, run() {} }) },
        presenters: {
          CompositeMatte() {
            counters.shaders++
            return { run() { counters.draws++ } }
          }
        },
        readback() {
          counters.reads++
          return [0.25, 0, 0, 0, 0.75, 0, 0, 0]
        }
      })
    }
  }
  const self = {
    addEventListener(name, listener) { receive = listener },
    postMessage({ mask, error }, transfer) {
      if (mask?.bitmap && rejectBitmap) throw new Error('Cannot transfer bitmap')
      result = { mask, error, transfer }
    }
  }
  const fetch = async () => ({ ok: true, arrayBuffer() {} })
  runInNewContext(fixture, { URL, ImageBitmap, OffscreenCanvas, fetch, library, self })
  await receive({ data: { backend: 'longpipe-webgl', bitmapMasks } })
  assert.equal(result.error, undefined)
  return {
    counters,
    async run() {
      await receive({ data: { frame: new ImageBitmap() } })
      return result
    }
  }
}

test('the matte presenter is reused and transfers only the mask without a float readback', async () => {
  const { run, counters } = await start()
  for (let i = 0; i < 2; i++) {
    const { mask, transfer } = await run()
    assert.equal(mask.bitmap.width, 2)
    assert.equal(transfer[0], mask.bitmap)
    assert.equal(mask.alpha, undefined)
  }
  assert.deepEqual(counters, { shaders: 1, draws: 2, reads: 0, closedMasks: 0, closedFrames: 2 })
})

test('legacy consumers and unusable bitmaps fall back to the original soft alpha', async () => {
  for (const options of [{ bitmapMasks: false }, { alpha: false }, { rejectBitmap: true }, { invalidSize: true }]) {
    const { run, counters } = await start(options)
    for (let i = 0; i < 2; i++) {
      const { mask, transfer } = await run()
      assert.equal(mask.soft, true)
      assert.deepEqual([...mask.alpha], [0.25, 0.75])
      assert.equal(transfer[0], mask.alpha.buffer)
    }
    assert.equal(counters.reads, 2)
    assert.equal(counters.draws, options.rejectBitmap || options.invalidSize ? 1 : 0)
    assert.equal(counters.closedMasks, counters.draws)
    assert.equal(counters.closedFrames, 2)
  }
})

test('a busy GPU must finish the previous matte before starting another', async () => {
  const { run, counters } = await start({ busy: true })
  await run()
  assert.equal(counters.waits, undefined)
  await run()
  assert.equal(counters.waits, 1)
  assert.equal(counters.draws, 2)
  assert.equal(counters.reads, 0)
})

test('a lost graphics context drops the mask and releases both bitmaps', async () => {
  const { run, counters } = await start({ loseContext: true })
  const { mask, error } = await run()
  assert.equal(mask, undefined)
  assert.match(error, /context was lost/)
  assert.equal(counters.closedMasks, 1)
  assert.equal(counters.closedFrames, 1)
})
