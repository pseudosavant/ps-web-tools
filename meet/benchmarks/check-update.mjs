// Rehearse two upgrades on a private origin with long HTTP freshness.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
const playwright = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const engine = process.env.UPDATE_BROWSER || 'chromium'
assert.ok(['chromium', 'firefox', 'webkit'].includes(engine))
const version = JSON.parse(readFileSync('package.json')).version
const next = '9.9.9'
const requests = []
let release, snapshots
const holdRequest = process.env.UPDATE_PENDING === '1'
const probe = 'vendor/background-effects/longpipe/update-test.bin'
let pendingResponse
const versions = { '0.7.0': 'a26d427', '0.8.0': 'd8b8004', '0.9.0': 'c2ab79c', '0.10.0': '6c5ac0d', '0.11.0': 'ed230ad', '0.12.0': '172c3c5', '0.13.0': '7b9121f', '0.14.0': 'f6e5c66', '0.15.0': '7645122', '0.16.0': '66990b2', '0.17.0': '13972bf', '0.18.0': '2efeb0a', '0.19.0': '10a1d97', '0.19.1': '50c7c21', '0.20.0': 'f8f392a', '0.21.0': 'a6496f2', '0.22.0': '48a5ab6', '0.23.0': 'fa508da', '0.24.0': '2cb8074', '0.24.1': '861772e', '0.25.0': '4751980', '0.26.0': '0604e78', '0.27.0': '128c650', '0.28.0': 'c58077f', '0.29.0': '19958ec' }
const archives = new Map()
function previous(tag) {
  if (archives.has(tag)) return archives.get(tag)
  const id = versions[tag]
  const names = execFileSync('git', ['-c','core.safecrlf=false','diff','--diff-filter=M','--name-only','--relative',id, '--', '.'], { encoding:'utf8' })
  const files = names.trim().split('\n').filter(name => /^(?:vendor\/)?[\w.-]+\.(?:html|js|css)$/.test(name))
  const archive = new Map(files.map(file => [file, execFileSync('git', ['show', id+':meet/'+file])]))
  archives.set(tag, archive)
  return archive
}
const mime = { js: 'text/javascript', html: 'text/html', webmanifest: 'application/manifest+json',
  css: 'text/css', png: 'image/png', svg: 'image/svg+xml', json: 'application/json' }
const server = createServer((req, res) => {
  const path = req.url.split('?')[0].replace(/^\/meet\//, '') || 'index.html'
  if (!/^[\w./-]+$/.test(path) || path.includes('..') || path.startsWith('/')) return res.writeHead(404).end()
  requests.push(req.url)
  if (holdRequest && path === probe) {
    pendingResponse = res
    return
  }
  try {
    let body = readFileSync(path)
    if (snapshots.has(path)) {
      if (release in versions) body = snapshots.get(path)
      // A bundled library can have the same version as the app.
      else if (release === next) body = body.toString()
        .replace("const version = '" + version + "'", "const version = '" + next + "'")
        .replace('name="room-to-meet-version" content="' + version + '"', 'name="room-to-meet-version" content="' + next + '"')
    }
    if (path === 'invite.js') body += '\nwindow.loadedInvite = ' + JSON.stringify(release)
    if (path === 'styles.css') body += '\n:root {--loaded-style: "' + release + '"}'
    res.writeHead(200, { 'content-type': mime[path.split('.').pop()] || 'application/octet-stream',
      'cache-control': 'public,max-age=3600' }).end(body)
  } catch { res.writeHead(404).end() }
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
let browser
try {
  browser = await playwright[engine].launch(engine === 'chromium' ? { executablePath: process.env.CHROME_PATH || undefined } : {})
  const url = 'http://127.0.0.1:' + server.address().port + '/meet/'
  const rounds = Number(process.env.UPDATE_ROUNDS || 1)
  const from = process.env.UPDATE_FROM?.split(',') || Object.keys(versions)
  assert.ok(Number.isInteger(rounds) && rounds > 0 && from.every(v => versions[v]))
  for (let round = 0; round < rounds; round++) {
    for (const start of from) await rehearse(start)
  }
  async function rehearse(start) {
    release = start
    snapshots = previous(start)
    const context = await browser.newContext()
    const errors = []
    const pending = new Set()
    context.on('request', request => pending.add(request))
    for (const event of ['requestfinished', 'requestfailed']) context.on(event, request => pending.delete(request))
    context.on('page', page => page.on('pageerror', e => errors.push(e.message)))
    const original = await context.newPage()
    const check = async (page, v) => {
      await page.waitForFunction(() => document.querySelector('[data-version]')?.textContent.startsWith('v'))
      const result = await page.evaluate(() => [
        document.querySelector('[data-version]').textContent, window.loadedInvite,
        getComputedStyle(document.documentElement).getPropertyValue('--loaded-style').trim()
      ])
      assert.deepEqual(result, ['v' + v, v, '"' + v + '"'])
    }
    await original.goto(url)
    await check(original, release)
    await original.waitForFunction(() => navigator.serviceWorker.controller)
    await original.evaluate(async () => { await caches.open('ps-web-tools-meet-unrelated') })
    await original.evaluate(() => { window.running = true })
    let tab = await context.newPage()
    await tab.goto(url)
    await check(tab, release)
    if (holdRequest) {
      // Keep one same-origin model fetch open while another tab updates.
      // A previous worker may remain active until the transfer completes.
      await original.evaluate(file => {
        window.modelRequest = fetch(file).then(r => r.text())
      }, probe)
      const until = Date.now() + 5000
      while (!pendingResponse) {
        assert.ok(Date.now() < until, 'Missing model request')
        await new Promise(resolve => setTimeout(resolve, 10))
      }
    }
    release = version
    // Workers from 0.8 onward must serve a consistent release on the first ordinary reload.
    await tab.reload()
    if (start !== '0.7.0') await check(tab, version)
    const active = async value => {
      const timeout = Date.now() + 20000
      while (!await tab.evaluate(async v => {
        const reg = await navigator.serviceWorker.getRegistration()
        const keys = await caches.keys()
        return reg?.active?.state === 'activated' && !reg.waiting && !reg.installing &&
          keys.includes('ps-web-tools-meet-' + v) &&
          keys.every(key => !/^ps-web-tools-meet-\d/.test(key) || key === 'ps-web-tools-meet-' + v)
      }, value)) {
        if (Date.now() >= timeout) {
          const state = await tab.evaluate(async () => {
            const reg = await navigator.serviceWorker.getRegistration()
            const keys = await caches.keys()
            const cachesByVersion = {}
            for (const key of keys) cachesByVersion[key] = (await (await caches.open(key)).keys()).length
            return { active: reg?.active?.state, installing: reg?.installing?.state, waiting: reg?.waiting?.state, cachesByVersion }
          })
          console.log(JSON.stringify({ start, expected: value, ...state, errors,
            pending: [...pending].map(r => new URL(r.url()).pathname),
            workerRequests: requests.filter(url => url === '/meet/sw.js').length }))
          assert.fail('The new worker did not activate')
        }
        await new Promise(resolve => setTimeout(resolve, 100))
      }
    }
    if (holdRequest) {
      await tab.waitForFunction(async v => (await caches.keys()).includes('ps-web-tools-meet-' + v), version)
      await tab.reload()
      await check(tab, version)
      pendingResponse.writeHead(200, { 'content-type': 'application/octet-stream' }).end('ok')
      pendingResponse = null
      assert.equal(await original.evaluate(() => window.modelRequest), 'ok')
    }
    await active(version)
    if (process.env.UPDATE_REOPEN === '1') {
      // Test the new-tab workaround separately from ordinary reloads.
      await tab.close()
      tab = await context.newPage()
      await tab.goto(url)
      console.log('Opened a new tab after worker activation')
    } else await tab.reload()
    await check(tab, version)
    console.log('Replaced', start, 'with', version, 'with original tab still open')
    requests.length = 0
    release = next
    await tab.goto(url + '?example=private#local')
    await check(tab, next)
    assert.ok(!requests.some(path => path.includes('private') || path.includes('#')))
    await active(next)
    assert.ok(await original.evaluate(() => window.running))
    await check(original, start)
    assert.ok(await tab.evaluate(async () => (await caches.keys()).includes('ps-web-tools-meet-unrelated')))
    requests.length = 0
    await tab.reload()
    await check(tab, next)
    assert.ok(requests.includes('/meet/index.html') && !requests.includes('/meet/app.js'))
    await context.setOffline(true)
    await tab.reload()
    await check(tab, next)
    assert.deepEqual(errors, [])
    console.log('A single navigation loaded the next release. Warm and offline reloads passed.')
    await context.close()
  }
} finally {
  await browser?.close()
  pendingResponse?.destroy()
  server.close()
}
