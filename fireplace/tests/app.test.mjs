import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const asset = path => readFileSync(new URL('../' + path, import.meta.url))
const app = JSON.parse(asset('manifest.webmanifest'))

test('the installed app launches and stays scoped to Fireplace under a subpath', () => {
  const base = new URL('https://example.org/ps-web-tools/fireplace/')
  const start = new URL(app.start_url,base)
  // A specified manifest id resolves against the origin, unlike start_url.
  const id = app.id ? new URL(app.id,start.origin) : start
  assert.equal(start.href,base.href)
  assert.equal(id.href,base.href)
  assert.equal(new URL(app.scope,base).href,base.href)
  assert.equal(app.display,'standalone')
  assert.equal(app.short_name,'Fireplace')
})

test('launcher icons ship at their advertised dimensions', () => {
  assert.ok(app.icons.some(icon => icon.purpose === 'maskable'))
  const touch = { src: 'apple-touch-icon.png', sizes: '180x180' }
  for (const { src, sizes } of [...app.icons,touch]) {
    const png = asset(src)
    assert.equal(png.toString('hex',0,8),'89504e470d0a1a0a')
    assert.equal(png.readUInt32BE(16) + 'x' + png.readUInt32BE(20),sizes)
  }
})
