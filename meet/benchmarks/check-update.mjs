// Rehearse two upgrades on a private origin with long HTTP freshness.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const version = JSON.parse(readFileSync('package.json')).version
const next = '9.9.9'
const requests = []
let release, snapshots
const versions = { '0.7.0': 'a26d427', '0.8.0': 'd8b8004', '0.9.0': 'c2ab79c', '0.10.0': '6c5ac0d', '0.11.0': 'ed230ad', '0.12.0': '172c3c5', '0.13.0': '7b9121f', '0.14.0': 'f6e5c66' }
function previous(tag) {
  const id = versions[tag]
  const names = execFileSync('git', ['-c','core.safecrlf=false','diff','--diff-filter=M','--name-only','--relative',id, '--', '.'], { encoding:'utf8' })
  const files = names.trim().split('\n').filter(name => /^[\w.-]+\.(?:html|js|css)$/.test(name))
  return new Map(files.map(file => [file, execFileSync('git', ['show', id+':meet/'+file])]))
}
const mime = { js: 'text/javascript', html: 'text/html', webmanifest: 'application/manifest+json',
  css: 'text/css', png: 'image/png', svg: 'image/svg+xml', json: 'application/json' }
const server = createServer((req, res) => {
  const path = req.url.split('?')[0].replace(/^\/meet\//, '') || 'index.html'
  if (!/^[\w./-]+$/.test(path) || path.includes('..') || path.startsWith('/')) return res.writeHead(404).end()
  requests.push(req.url)
  try {
    let body = readFileSync(path)
    if (snapshots.has(path)) {
      if (release in versions) body = snapshots.get(path)
      else if (release === next) body = body.toString().replaceAll(version, next)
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
  browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || undefined })
  const url = 'http://127.0.0.1:' + server.address().port + '/meet/'
  for (const start of Object.keys(versions)) await rehearse(start)
  async function rehearse(start) {
    release = start
    snapshots = previous(start)
    const context = await browser.newContext()
    const errors = []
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
    const tab = await context.newPage()
    await tab.goto(url)
    await check(tab, release)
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
          keys.includes('ps-web-tools-meet-' + v) && !keys.includes('ps-web-tools-meet-50') && !keys.includes('ps-web-tools-meet-0.8.0') &&
          !keys.includes('ps-web-tools-meet-0.9.0') && !keys.includes('ps-web-tools-meet-0.10.0') && !keys.includes('ps-web-tools-meet-0.11.0') && !keys.includes('ps-web-tools-meet-0.12.0') && !keys.includes('ps-web-tools-meet-0.13.0') && !keys.includes('ps-web-tools-meet-0.14.0')
      }, value)) {
        assert.ok(Date.now() < timeout, 'The new worker did not activate')
        await new Promise(resolve => setTimeout(resolve, 100))
      }
    }
    await active(version)
    await tab.reload()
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
  server.close()
}
