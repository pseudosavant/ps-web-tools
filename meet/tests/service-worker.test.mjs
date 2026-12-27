import assert from 'node:assert/strict'
import { readFile, stat } from 'node:fs/promises'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

const source = await readFile(new URL('../sw.js', import.meta.url), 'utf8')
const scope = 'https://example.test/ps-web-tools/meet/'
const modelRoot = scope + 'vendor/background-effects/longpipe/'
const current = JSON.parse(await readFile(new URL('../package.json', import.meta.url))).version
const marker = `<meta name="room-to-meet-version" content="${current}">`

function worker({ active = null, waiting = null, storage = {} } = {}) {
  const listeners = new Map()
  const entries = new Map()
  const network = new Map()
  const pending = []
  const actions = []
  const requests = []
  const cache = {
    addAll: async requests => {
      for (const request of requests) {
        assert.equal(request.cache, 'reload')
        assert.ok(request.url.startsWith(scope))
        const path = request.url.slice(scope.length)
        assert.ok((await stat(new URL('../' + path, import.meta.url))).isFile(), path)
        entries.set(request.url, new Response(path))
      }
    },
    match: async request => {
      await storage.match?.()
      return entries.get(request.url)?.clone()
    },
    delete: async request => entries.delete(request.url),
    put: async (request, response) => entries.set(request.url, response)
  }
  runInNewContext(source, {
    URL,
    Request,
    Response,
    Headers,
    setTimeout(callback, ms) {
      actions.push(['settle', ms])
      queueMicrotask(callback)
    },
    caches: { open: async () => { await storage.open?.(); return cache } },
    self: {
      registration: { scope, active, waiting, update: async () => actions.push('update') },
      skipWaiting: async () => actions.push('skipWaiting'),
      location: { origin: new URL(scope).origin },
      addEventListener: (type, listener) => listeners.set(type, listener)
    },
    fetch: async (request, options) => {
      requests.push([request.url, options?.cache ?? request.cache])
      const response = network.get(request.url)
      if (!response) throw new Error('Offline')
      return response.clone()
    }
  })
  return {
    entries,
    network,
    actions,
    requests,
    pending,
    install() {
      let installation
      listeners.get('install')({ waitUntil: value => { installation = value } })
      return installation
    },
    request(url, options) {
      let response
      const request = new Request(url, options?.mode === 'navigate' ? undefined : options)
      if (options?.mode === 'navigate') Object.defineProperty(request, 'mode', { value: 'navigate' })
      listeners.get('fetch')({
        request,
        waitUntil: value => pending.push(value),
        respondWith: value => { response = value }
      })
      return response
    }
  }
}

test('a storage failure does not strand an online invite or send its parameters', async () => {
  for (const method of ['open', 'match']) {
    const app = worker({ storage: { [method]() { throw new Error('Storage disabled') } } })
    app.network.set(scope + 'index.html', new Response(marker))
    app.network.set(scope + 'app.js', new Response('online'))
    app.network.set(modelRoot + 'model.js', new Response('weights'))
    assert.equal(await (await app.request(scope + '?private#secret', { mode: 'navigate' })).text(), marker)
    const script = await app.request(scope + 'app.js')
    assert.equal(script.headers.get('cache-control'), 'no-store')
    assert.equal(await script.text(), 'online')
    assert.equal(await (await app.request(modelRoot + 'model.js')).text(), 'weights')
    await Promise.all(app.pending)
    assert.equal(app.entries.size, 0)
    assert.deepEqual(app.requests, ['index.html', 'app.js', 'vendor/background-effects/longpipe/model.js']
      .map(name => [scope + name, 'no-cache']))
  }
})

test('a slow cache read stays off the online navigation path and still repairs a missing shell', async () => {
  let release
  const held = new Promise(resolve => { release = resolve })
  const app = worker({ storage: { match: () => held } })
  app.network.set(scope + 'index.html', new Response(marker))
  const page = await app.request(scope, { mode: 'navigate' })
  assert.equal(await page.text(), marker)
  assert.equal(app.entries.size, 0)
  release()
  await Promise.all(app.pending)
  assert.ok(app.entries.has(scope + 'app.js'))
})

test('the nested Pages install has a separate app identity and a complete local shell', async () => {
  const app = worker()
  await app.install()
  const manifest = JSON.parse(await readFile(new URL('../manifest.webmanifest', import.meta.url), 'utf8'))
  const start = new URL(manifest.start_url, scope)
  assert.equal(start.href, scope)
  assert.equal(new URL(manifest.scope, scope).href, scope)
  assert.equal(manifest.id ? new URL(manifest.id, start.origin).href : start.href, scope)
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8')
  assert.ok(html.includes(marker))
  assert.ok(source.includes(`const version = '${current}'`))
  assert.ok((await readFile(new URL('../app.js', import.meta.url), 'utf8')).includes(`const version = '${current}'`))
  assert.deepEqual(app.actions, ['skipWaiting'])
  assert.equal(manifest.name, 'Room to Meet')
  assert.equal(manifest.short_name, manifest.name)
  assert.match(html, /<meta name="robots" content="noindex, nofollow">/)
  assert.match(html, /<meta name="referrer" content="no-referrer">/)
  assert.ok(html.includes(`<meta name="description" content="${manifest.description}">`))
  const paths = [...html.matchAll(/<(?:link|script|img)\b[^>]*(?:href|src)="([^"]+)"/g)].map(match => match[1])
  for (const path of [...paths, ...manifest.icons.map(icon => icon.src)]) {
    assert.ok(app.entries.has(new URL(path, scope).href), path)
  }
  for (const url of app.entries.keys()) {
    if (!url.endsWith('.js') || url.startsWith(scope + 'vendor/')) continue
    const code = await readFile(new URL('../' + url.slice(scope.length), import.meta.url), 'utf8')
    for (const [, path] of code.matchAll(/(?:\bfrom\s+|\bimport\s*\(?\s*)['"](\.\.?\/[^'"]+\.js)['"]/g)) {
      if (path.startsWith('./vendor/background-effects/')) continue
      assert.ok(app.entries.has(new URL(path, url).href), path)
    }
  }
  assert.equal(await (await app.request(scope, { mode: 'navigate' })).text(), 'index.html')
})

test('only a replacement worker gives outstanding page requests time to settle before taking control', async () => {
  const app = worker({ active: {} })
  await app.install()
  assert.ok(app.entries.has(scope + 'transcript-inputs.js'))
  assert.deepEqual(app.actions, [['settle', 1200], 'skipWaiting'])
})

test('a missing shell is restored on navigation without caching invite details or competing with an update', async () => {
  for (const waiting of [null, {}]) {
    const app = worker({ waiting })
    app.network.set(scope + 'index.html', new Response(marker))
    const response = await app.request(scope + '?source=private#meeting=secret', { mode: 'navigate' })
    assert.equal(await response.text(), marker)
    await Promise.all(app.pending)
    assert.equal(app.entries.has(scope + 'app.js'), !waiting)
    assert.ok([...app.entries.keys()].every(url => !url.includes('?') && !url.includes('#')))
  }
})

test('the current release checks one clean URL and reuses its installed modules', async () => {
  const app = worker()
  const navigation = { mode: 'navigate' }
  app.entries.set(scope + 'index.html', new Response('installed'))
  app.network.set(scope + 'index.html', new Response(marker))
  app.entries.set(scope + 'media.js', new Response('current media'))
  app.network.set(scope + 'media.js', new Response('next media'))
  assert.equal(await (await app.request(scope + '?temporary=1#meeting=secret', navigation)).text(), marker)
  const module = await app.request(scope + 'media.js')
  assert.equal(module.headers.get('Cache-Control'), 'no-store')
  assert.equal(await module.text(), 'current media')
  assert.deepEqual(app.requests, [[scope + 'index.html', 'no-cache']])
  assert.equal(app.request(scope + 'README.md', navigation), undefined)
  assert.equal(app.request(scope + 'media.js?secret=sensitive'), undefined)
  assert.equal(app.request(modelRoot + 'unrelated.html'), undefined)
  assert.equal(app.entries.size, 2)
})

test('new navigation cannot use stale scripts while an updated worker downloads', async () => {
  const app = worker()
  await app.install()
  const next = marker.replace(current, '9.9.9')
  app.network.set(scope + 'index.html', new Response(next))
  app.network.set(scope + 'app.js', new Response('updated'))
  assert.equal(await (await app.request(scope, { mode: 'navigate' })).text(), next)
  await Promise.all(app.pending)
  // The active worker bypasses its stale assets without starting a
  // competing registration update from the navigation event.
  assert.deepEqual(app.actions, ['skipWaiting'])
  assert.equal(app.pending.length, 0)
  assert.equal(await (await app.request(scope + 'app.js')).text(), 'updated')
  assert.deepEqual(app.requests.at(-1), [scope + 'app.js', 'no-cache'])
  app.network.clear()
  await assert.rejects(app.request(scope + 'app.js'), /Offline/)
})

test('model requests recover from invalid cached responses and keep the working module offline', async () => {
  const app = worker()
  const url = modelRoot + 'model.js'
  const code = 'export const TierModel = true'
  app.entries.set(url, new Response(code, { headers: { 'Content-Type': 'text/plain' } }))
  app.network.set(url, new Response('<h1>Missing</h1>', { headers: { 'Content-Type': 'text/html' } }))

  assert.equal((await app.request(url)).headers.get('Content-Type'), 'text/html')
  assert.equal(app.entries.has(url), false)

  app.network.set(url, new Response(code, { headers: { 'Content-Type': 'text/javascript; charset=utf-8' } }))
  assert.equal(await (await app.request(url)).text(), code)
  app.network.clear()
  assert.equal(await (await app.request(url)).text(), code)
})

test('only complete binary model downloads enter the offline cache', async () => {
  const app = worker()
  const url = modelRoot + 'model_small.f16.bin'
  const headers = { 'Content-Type': 'application/octet-stream' }
  app.network.set(url, new Response('partial', { headers, status: 206 }))
  await app.request(url)
  assert.equal(app.entries.has(url), false)

  app.network.set(url, new Response('complete', { headers }))
  await app.request(url)
  app.network.clear()
  assert.equal(await (await app.request(url)).text(), 'complete')
  assert.equal(app.request(url, { headers: { Range: 'bytes=0-10' } }), undefined)
})

test('framing downloads stay optional and reuse only complete local assets', async () => {
  const app = worker()
  await app.install()
  for (const [path, type] of [
    ['framing-worker.js', 'text/javascript'], ['framing-network.js', 'text/javascript'],
    ['vendor/framing/yunet.wasm', 'application/wasm'], ['vendor/framing/yunet.bin', 'application/octet-stream']
  ]) {
    const url = scope + path
    assert.equal(app.entries.has(url), false)
    app.network.set(url, new Response('test', { headers: { 'Content-Type': type } }))
    assert.equal(await (await app.request(url)).text(), 'test')
    app.network.clear()
    assert.equal(await (await app.request(url)).text(), 'test')
    assert.equal(app.request(url + '?test'), undefined)
  }
  assert.equal(app.request(scope + 'vendor/framing/unexpected.wasm'), undefined)
})
