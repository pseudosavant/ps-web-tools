// Offline only. Print coefficients for detail.js using the same fixtures,
// browser and Playwright paths as run.mjs. Never read the validation photos.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { resolve, sep } from 'node:path'
import { readFile } from 'node:fs/promises'
import { detailFeatures } from './detail.js'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const root = fileURLToPath(new URL('../../', import.meta.url))
const fixtures = resolve(process.env.FIXTURES_ROOT)
const pairs = JSON.parse(await readFile(resolve(fixtures, 'manifest.json'), 'utf8'))
const home = 'http://127.0.0.1:4173/meet/'
const files = new Map()
for (let i = 0; i < 6; i++) {
  assert.equal(pairs[i].sourceRow, i)
  for (const kind of ['image', 'alpha']) {
    const path = resolve(fixtures, pairs[i][kind])
    assert.ok(path.startsWith(fixtures + sep))
    files.set(kind + i, path)
  }
}

// Read the existing guided interpolation function so the fitted residual
// starts at the same alpha as the production renderer.
const renderer = await readFile(resolve(root, 'longpipe-webgl.js'), 'utf8')
const guided = renderer.match(/float guided\([^]*?return acc\.x \/ acc\.y;\s*}/)?.[0]
assert.ok(guided, 'Check the production guided filter before retraining')
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined })
let examples
try {
  const page = await browser.newPage({ serviceWorkers: 'block' })
  await page.route('**/*', route => {
    const url = route.request().url()
    if (!url.startsWith(home)) return route.abort()
    const item = url.slice(home.length)
    if (!item) return route.fulfill({ contentType: 'text/html', body: '<!doctype html>' })
    if (files.has(item)) return route.fulfill({ path: files.get(item) })
    const path = resolve(root, item)
    if (!path.startsWith(root) || !/\.(js|bin)$/.test(path)) return route.abort()
    return route.fulfill({ path })
  })
  await page.goto(home)
  examples = await page.evaluate(async shader => {
    const lib = await import('./vendor/background-effects/longpipe/model.js')
    const { createGpuEffect } = await import('./longpipe-webgl.js')
    const { outputSize } = await import('./background-effects.js')
    const { createTemporalMatte } = await import('./background-models.js')
    const weights = lib.loadWeightsFromBinary(await (await fetch('./vendor/background-effects/longpipe/model_small.f16.bin')).arrayBuffer())
    const rows = []
    for (let i = 0; i < 6; i++) {
      const photo = new Image(), label = new Image()
      photo.src = 'image' + i
      label.src = 'alpha' + i
      await Promise.all([photo.decode(), label.decode()])
      const { width: w, height: h } = outputSize(photo.width, photo.height, 720)
      const canvas = new OffscreenCanvas(w, h)
      const ctx = canvas.getContext('2d')
      ctx.drawImage(label, 0, 0, w, h)
      const truth = ctx.getImageData(0, 0, w, h).data
      ctx.drawImage(photo, 0, 0, w, h)
      let gl, mask
      const renderer = createGpuEffect({
        mode: 'replace', width: w < h ? 256 : 448, height: w < h ? 448 : 256,
        background: new OffscreenCanvas(1, 1), lib, weights, config: lib.TIER_CONFIG.small,
        createTemporalMatte(gpu, rgb, alpha) {
          gl = gpu.gl
          const history = createTemporalMatte(gpu, rgb, alpha)
          return { run() { return mask = history.run() } }
        }
      })
      const image = await createImageBitmap(canvas)
      try {
        renderer.render(image, 1).close()
        // The final pass leaves the full-resolution camera on texture unit 0.
        gl.activeTexture(gl.TEXTURE0)
        const source = gl.getParameter(gl.TEXTURE_BINDING_2D)
        if (!source || !mask || source === mask) throw new Error('Missing camera or matte texture')
        const program = gl.createProgram()
        function attach(type, code) {
          const shader = gl.createShader(type)
          gl.shaderSource(shader, '#version 300 es\nprecision highp float;\n' + code)
          gl.compileShader(shader)
          if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader))
          gl.attachShader(program, shader)
          gl.deleteShader(shader)
        }
        attach(gl.VERTEX_SHADER, `
          void main() {
            gl_Position = vec4(gl_VertexID == 1 ? 3. : -1., gl_VertexID == 2 ? 3. : -1., 0., 1.);
          }`)
        attach(gl.FRAGMENT_SHADER, `
          uniform highp sampler2D source, matte;
          layout(location=0) out vec4 x;
          layout(location=1) out vec4 y;
          ${shader}
          void main() {
            vec2 p = gl_FragCoord.xy / vec2(textureSize(source, 0));
            vec3 rgb = texture(source, p).rgb;
            float a = clamp(guided(p, rgb), 0., 1.);
            detailInputs(p, rgb, a, x, y);
          }`)
        gl.linkProgram(program)
        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program))
        gl.useProgram(program)
        gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer())
        const buffers = [gl.COLOR_ATTACHMENT0, gl.COLOR_ATTACHMENT1]
        for (const attachment of buffers) {
          const texture = gl.createTexture()
          gl.bindTexture(gl.TEXTURE_2D, texture)
          gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, w, h)
          gl.framebufferTexture2D(gl.FRAMEBUFFER, attachment, gl.TEXTURE_2D, texture, 0)
        }
        gl.drawBuffers(buffers)
        for (const [index, texture] of [source, mask].entries()) {
          gl.activeTexture(gl.TEXTURE0 + index)
          gl.bindTexture(gl.TEXTURE_2D, texture)
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
          gl.uniform1i(gl.getUniformLocation(program, index ? 'matte' : 'source'), index)
        }
        gl.drawArrays(gl.TRIANGLES, 0, 3)
        const [x, y] = buffers.map(buffer => {
          gl.readBuffer(buffer)
          const data = new Float32Array(w * h * 4)
          gl.readPixels(0, 0, w, h, gl.RGBA, gl.FLOAT, data)
          return data
        })
        if (gl.getError() !== gl.NO_ERROR) throw new Error('Feature capture failed')
        // Every fifth active pixel. No label-dependent selection.
        let seen = 0
        for (let p = 0; p < x.length; p += 4) {
          if (Math.abs(x[p]) < .96 && ++seen % 5 === 0) {
            rows.push([...x.subarray(p, p + 4), ...y.subarray(p, p + 4), truth[p] / 255])
          }
        }
      } finally {
        image.close()
        renderer.close()
      }
    }
    return rows
  }, guided + '\n' + detailFeatures)
} finally {
  await browser.close()
}

// One eight-unit hidden layer. Fit the bounded correction with Adam on
// smooth absolute error. Keep the model small enough for a fragment pass.
assert.ok(examples.length > 1000)
assert.ok(examples.every(row => row.length === 9 && row.every(Number.isFinite)))
let seed = 139
function random() {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
  return seed / 4294967296
}
const params = Float64Array.from({ length: 80 }, () => random() * .8 - .4)
const grad = new Float64Array(80), m = new Float64Array(80), v = new Float64Array(80)
const hidden = new Float64Array(8)
let step = 0
for (let epoch = 0; epoch < 32; epoch++) {
  for (let i = examples.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1))
    const swap = examples[i]
    examples[i] = examples[j]
    examples[j] = swap
  }
  for (let batch = 0; batch < examples.length; batch += 128) {
    grad.fill(0)
    for (const row of examples.slice(batch, batch + 128)) {
      const a = .5 * (row[0] + 1)
      const bound = 1.2 * (a - .02) * (.98 - a)
      let correction = 0
      for (let j = 0; j < 8; j++) {
        const k = j * 10
        let z = params[k + 8]
        for (let t = 0; t < 8; t++) z += row[t] * params[k + t]
        hidden[j] = Math.max(0, z)
        correction += hidden[j] * params[k + 9]
      }
      const error = a + bound * correction - row[8]
      const slope = bound * error / Math.hypot(error, .025)
      for (let j = 0; j < 8; j++) {
        if (hidden[j] <= 0) continue
        const k = j * 10, g = slope * params[k + 9]
        for (let t = 0; t < 8; t++) grad[k + t] += g * row[t]
        grad[k + 8] += g
        grad[k + 9] += slope * hidden[j]
      }
    }
    step++
    const lr = .008 * (1 - .95 * epoch / 32) * Math.sqrt(1 - .999 ** step) / (1 - .9 ** step)
    for (let k = 0; k < params.length; k++) {
      m[k] = .9 * m[k] + .1 * grad[k]
      v[k] = .999 * v[k] + .001 * grad[k] ** 2
      params[k] -= lr * m[k] / (Math.sqrt(v[k]) + 1e-8)
    }
  }
}
assert.ok(params.every(Number.isFinite))
console.log(JSON.stringify({ rows: examples.length, weights: Array.from({ length: 8 }, (_, i) =>
  [...params.slice(i * 10, i * 10 + 10)].map(v => +v.toFixed(6))) }))
