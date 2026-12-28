import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setImmediate as flush } from 'node:timers/promises'
import { clearMeetingData, createDiagnostics, downloadDiagnostics } from '../privacy-tools.js'

function replace(t, target, name, descriptor) {
  const original = Object.getOwnPropertyDescriptor(target, name)
  Object.defineProperty(target, name, { configurable: true, ...descriptor })
  t.after(() => {
    if (original) Object.defineProperty(target, name, original)
    else delete target[name]
  })
}

test('diagnostics summarize only known counters, browser family and relative milestones', t => {
  replace(t, globalThis, 'navigator', { value: { userAgent: 'SecretDevice Chrome/133.511 Safari/535.1 Edg/145' } })
  const raw = {
    version: '0.1.0-beta.1', invite: '#meeting=secret', title: 'Private title',
    timing: { lobbyStart: 0, lobbyConstructed: 142, callConstructed: 991, callIce: 1137, mediaPlaying: 2314,
      audioPlaying: 2314, cameraAttached: 2482, cameraPlaying: 6546, screenPlaying: 7834, unlisted: 490, admitted: Date.now(),
      cameraPublished: 234, cameraEncoded: 382, cameraSent: 386, cameraCaptured: 0,
      cameraReceived: 6572, cameraDecoded: 6543, cameraPresented: 6594 },
    relays: { ready: 3, total: 7, urls: ['wss://private.invalid'] },
    connections: new Map([
      ['secret-peer', { name: 'Marie', state: 'connected', route: 'direct', rttMs: 18, audioLossPct: 0, address: '192.0.2.1',
        sending: { codec: 'H264', rates: [184, 2250], efficient: true }, receiving: { ms: 32, fps: 28 } }],
      ['secret-peer-2', { state: 'connected', route: 'relay', rttMs: 47.7, audioJitterMs: 10.1, audioLossPct: 5.2 }],
      ['secret-peer-3', { state: 'failed', error: 'Private error', audioJitterMs: 34 }],
    ]),
    discoveryFailed: true, failures: 1, callFailed: false,
    messages: ['Private chat'], files: [{ name: 'private.pdf' }],
  }
  const expected = {
    schemaVersion: 1, appVersion: '0.1.0-beta.1', browser: 'Edge',
    startupMs: { lobbyStart: 0, lobbyConstructed: 140, callConstructed: 990, callIce: 1140, mediaPlaying: 2310,
      audioPlaying: 2310, cameraAttached: 2480, cameraPlaying: 6550, screenPlaying: 7830,
      cameraPublished: 230, cameraEncoded: 380, cameraSent: 390, cameraCaptured: 0,
      cameraReceived: 6570, cameraDecoded: 6540, cameraPresented: 6590 },
    relays: { ready: 3, total: 7 },
    failures: { discovery: true, peers: 1, call: false },
    connections: {
      states: { new: 0, connecting: 0, connected: 2, disconnected: 0, failed: 1, closed: 0, unknown: 0 },
      routes: { direct: 1, relay: 1, unknown: 1 },
      peak: { rttMs: 48, audioJitterMs: 34, audioLossPct: 5 },
    },
  }
  assert.deepEqual(createDiagnostics(raw), expected)
  assert.deepEqual(JSON.parse(JSON.stringify(createDiagnostics(raw))), expected)
})

test('unknown fields, nonnumeric metrics and private error details cannot enter the report', t => {
  replace(t, globalThis, 'navigator', { value: { userAgent: 'SecretDevice CriOS/133.511 Safari/535.1' } })
  const safe = createDiagnostics({
    version: '0.1.0-beta.secret', timing: { admitted: -1, callStart: '123', callVerified: NaN },
    relays: { total: Infinity, ready: 'ready' }, failures: Date.now(), callFailed: 'Secret',
    connections: new Map([
      ['secret', { state: '__proto__', route: 'constructor', rttMs: '123', audioLossPct: 112 }],
      ['other', { state: ['connected'], route: 'Secret', audioJitterMs: Date.now() }],
      ['missing', null],
    ]),
  })
  assert.equal(safe.appVersion, null)
  assert.equal(safe.browser, 'Chromium')
  assert.deepEqual(safe.startupMs, {})
  assert.deepEqual(safe.relays, { total: null, ready: null })
  assert.deepEqual(safe.failures, { discovery: false, call: false, peers: null })
  assert.equal(safe.connections.states.unknown, 3)
  assert.equal(safe.connections.routes.unknown, 3)
  assert.deepEqual(safe.connections.peak, { rttMs: null, audioJitterMs: null, audioLossPct: null })
  assert.doesNotMatch(JSON.stringify(safe), /secret/i)
})

test('an explicit download uses a fixed filename and revokes its local object URL', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let data, href, filename, revoked, attached
  const link = {
    download: '',
    click() {
      assert.ok(attached)
      href = this.href
      filename = this.download
    },
    remove() { attached = false },
  }
  replace(t, globalThis, 'document', { value: {
    body: { append(node) { attached = node === link } },
    createElement: tag => tag === 'a' ? link : null,
  } })
  replace(t, URL, 'createObjectURL', { value(blob) {
    data = blob
    return 'blob:temporary-local-url'
  } })
  replace(t, URL, 'revokeObjectURL', { value(url) { revoked = url } })
  const options = { version: '1.0.0', title: 'Secret room', invite: '#meeting=secret' }
  downloadDiagnostics(options)
  assert.equal(filename, 'meeting-diagnostics.json')
  assert.equal(href, 'blob:temporary-local-url')
  assert.equal(data.type, 'application/json')
  assert.deepEqual(JSON.parse(await data.text()), createDiagnostics(options))
  assert.equal(attached, false)
  assert.equal(revoked, undefined)
  t.mock.timers.tick(10_000)
  assert.equal(revoked, href)
})

function storage(...names) {
  const keys = new Set(names)
  return {
    keys,
    get length() { return keys.size },
    key(index) { return [...keys][index] },
    removeItem(key) { keys.delete(key) },
  }
}

function setupStores(t, databaseOutcome = 'onsuccess') {
  const local = storage(...[
    'display-name', 'language', 'camera-background', 'devices', 'auto-pin-screen-shares', 'video-metrics', 'keyboard-shortcuts',
    'keep-awake', 'hide-self', 'save-meetings', 'compact-toolbar', 'renderer-blur', 'renderer-replace', 'data-saver',
    'keep-people-in-frame', 'hardware-encoding', 'ai-openai', 'ai-openrouter', 'ai-provider',
  ].map(key => 'ps-web-tools-meeting-' + key), 'ps-web-tools-other-language', 'ps-web-tools-meeting-unrelated')
  const session = storage('ps-meeting-identity-v1:one', 'meeting-grants/one/user',
    'ps-meeting-identity-v1:two', 'meeting-grants/two/user', 'other:one', 'another-meeting-grants/three')
  const cache = new Set(['ps-web-tools-locales-meeting-1', 'ps-web-tools-meeting-19', 'other-tool'])
  const deletions = []
  replace(t, globalThis, 'localStorage', { value: local })
  replace(t, globalThis, 'sessionStorage', { value: session })
  replace(t, globalThis, 'caches', { value: { delete: async key => cache.delete(key) } })
  replace(t, globalThis, 'indexedDB', { value: {
    deleteDatabase(name) {
      deletions.push(name)
      const request = {}
      if (databaseOutcome) queueMicrotask(() => request[databaseOutcome]())
      return request
    },
  } })
  return { local, session, cache, deletions }
}

test('clear waits for pending image saves and preserves other tools and the offline app cache', async t => {
  const { local, session, cache, deletions } = setupStores(t)
  let finish
  const pending = new Promise(resolve => { finish = resolve })
  const clearing = clearMeetingData(pending)
  await flush()
  assert.deepEqual(deletions, ['ps-web-tools-meeting-saved'])
  finish()
  assert.equal(await clearing, true)
  assert.deepEqual([...local.keys], ['ps-web-tools-other-language', 'ps-web-tools-meeting-unrelated'])
  assert.deepEqual([...session.keys], ['other:one', 'another-meeting-grants/three'])
  assert.deepEqual([...cache], ['ps-web-tools-meeting-19', 'other-tool'])
  assert.deepEqual(deletions, ['ps-web-tools-meeting-saved', 'ps-web-tools-meeting-background'])
  assert.equal(await clearMeetingData(), true)
})

test('disabled browser storage is reported without preventing the other removals', async t => {
  const { session, deletions } = setupStores(t)
  // Simulate a browser that exposes the API but denies access to storage.
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('Blocked') } })
  assert.equal(await clearMeetingData(), false)
  assert.deepEqual([...session.keys], ['other:one', 'another-meeting-grants/three'])
  assert.deepEqual(deletions, ['ps-web-tools-meeting-saved', 'ps-web-tools-meeting-background'])
})

test('blocked and stalled databases do not report success or leave the caller waiting', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const { local } = setupStores(t, 'onblocked')
  assert.equal(await clearMeetingData(), false)
  assert.equal(local.keys.has('ps-web-tools-meeting-display-name'), false)
  globalThis.indexedDB.deleteDatabase = () => ({})
  globalThis.caches.delete = () => new Promise(() => {})
  const clearing = clearMeetingData(new Promise(() => {}))
  t.mock.timers.tick(3000)
  await flush()
  t.mock.timers.tick(3000)
  assert.equal(await clearing, false)
})
