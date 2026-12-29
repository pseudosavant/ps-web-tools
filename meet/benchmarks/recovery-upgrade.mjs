// Rebuild an older recovery store using an existing public test recording.
// Restart the browser before opening this build, then verify and delete it.
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { resolve, sep, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { mkdtemp, rm, realpath } from 'node:fs/promises'
import { createReadStream } from 'node:fs'
import { createHash } from 'node:crypto'

const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright')
const home = 'http://127.0.0.1:4173/meet/'
const zip = process.env.RECORDING_ARCHIVE
const previous = process.env.MEETING_ROOT
assert.ok(zip && previous, 'Set RECORDING_ARCHIVE to a test ZIP and MEETING_ROOT to the previous release folder.')
const before = resolve(previous)
const after = resolve(fileURLToPath(new URL('../', import.meta.url)))
assert.notEqual(before, after)
const scratch = await realpath(tmpdir())
const profile = await mkdtemp(resolve(scratch, 'meet-upgrade-'))
const interrupt = process.env.RECORDING_INTERRUPT_DELETE === '1'
const errors = []
let context

async function hash(path) {
  const digest = createHash('sha256')
  for await (const chunk of createReadStream(path)) digest.update(chunk)
  return digest.digest('hex')
}

async function boot(root) {
  context = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROME_PATH || undefined,
    serviceWorkers: 'block', locale: 'en', acceptDownloads: true,
  })
  await context.route('**/*', route => {
    const url = route.request().url()
    const path = resolve(root, url.slice(home.length).split('?')[0] || 'index.html')
    if (!url.startsWith(home) || !path.startsWith(root + sep)) {
      errors.push('Unexpected request')
      return route.abort()
    }
    return route.fulfill({ path })
  })
  const page = context.pages()[0]
  page.on('pageerror', error => errors.push(error.name))
  await page.goto(home)
  await page.waitForSelector('[data-version]:not(:empty)')
  return page
}

const deadline = setTimeout(() => {
  console.error('Recovery upgrade exceeded ten minutes')
  void context?.close()
}, 600000)
try {
  const writer = await boot(before)
  const version = page => page.locator('[data-version]').first().textContent()
  const from = await version(writer)
  await writer.evaluate(() => {
    const input = document.createElement('input')
    input.type = 'file'
    input.id = 'fixture'
    document.body.append(input)
  })
  await writer.setInputFiles('#fixture', zip)
  const source = await writer.evaluate(async () => {
    const { startRecovery, listRecoveries } = await import('./recording-recovery.js')
    const { openRecording } = await import('./recording-import.js')
    const { durationMs, mix, microphones, gaps, bytes } = await openRecording(document.querySelector('#fixture').files[0])
    const tracks = [mix, ...microphones]
    const rows = Math.max(1, Math.ceil(durationMs / 3000))
    let failed = false, chunks = 0
    const copy = startRecovery(() => { failed = true }, gaps)
    for (let row = 0; row < rows; row++) {
      for (const [i, track] of tracks.entries()) {
        const { blob, label, offsetMs } = track
        const part = blob.slice(Math.floor(blob.size * row / rows), Math.floor(blob.size * (row + 1) / rows))
        if (!part.size) continue
        chunks++
        copy.append(i, label, offsetMs, blob.type, durationMs, part)
      }
      if (row % 24 === 23) await new Promise(resolve => setTimeout(resolve, 100))
      if (failed) throw Error('Old checkpoint write failed')
    }
    if (!await copy.finish(durationMs, false) || failed) throw Error('Old checkpoint failed')
    if ((await listRecoveries()).length !== 1) throw Error('Checkpoint unavailable')
    return { bytes, tracks: tracks.length, chunks, durationMs }
  })
  console.log(JSON.stringify({ from, ...source }))
  await context.close()
  const page = await boot(after)
  const to = await version(page)
  assert.notEqual(from, to)
  await page.click('#entry-recordings')
  await page.waitForSelector('[data-record=restore]')
  assert.equal(await page.locator('#recordings-list audio').count(), 0)
  const started = Date.now()
  await page.click('[data-record=restore]')
  await page.waitForSelector('#recordings-list .recording-player', { timeout: 120000 })
  const restoreMs = Date.now() - started
  assert.equal(await page.locator('#recordings-list select option').count(), source.tracks)
  const [download] = await Promise.all([page.waitForEvent('download', { timeout: 120000 }), page.click('[data-record=zip]')])
  assert.equal(await download.failure(), null)
  assert.equal(await hash(await download.path()), await hash(zip))
  console.log(JSON.stringify({ to, restoreMs, identicalZip: true }))
  await page.evaluate(() => {
    window.removals = []
    const transaction = IDBDatabase.prototype.transaction
    IDBDatabase.prototype.transaction = function (...args) {
      const tx = transaction.apply(this, args)
      if (tx.mode === 'readwrite') {
        const start = performance.now()
        const entry = { event: 'pending' }
        window.removals.push(entry)
        for (const event of ['complete', 'abort']) tx.addEventListener(event, () => {
          entry.event = event
          entry.elapsedMs = Math.round(performance.now() - start)
        })
      }
      return tx
    }
  })
  await page.click('[data-record=delete]')
  const deleting = Date.now()
  await page.click('[data-record=confirm]')
  if (interrupt) {
    await page.waitForFunction(() => window.removals.some(tx => tx.event === 'complete'))
    assert.equal(await page.isVisible('#recordings-list [role=status]'), true)
    assert.equal(await page.locator('[data-record=restore]').count(), 0)
    console.log(JSON.stringify({ closedDuringDeletion: true, closeAfterMs: Date.now() - deleting }))
  } else {
    try {
      await page.waitForFunction(() => !document.querySelector('#recordings-dialog').open ||
        document.querySelector('#record-error').textContent, null, { timeout: 120000 })
      assert.equal(await page.textContent('#record-error'), '')
      assert.equal(await page.isVisible('#recordings-dialog'), false)
    } finally {
      const deleteMs = Date.now() - deleting
      await page.waitForFunction(() => !window.removals.some(tx => tx.event === 'pending'), null, { timeout: 30000 })
      const tx = await page.evaluate(() => window.removals)
      console.log(JSON.stringify({ deleteMs, writes: tx.length, aborted: tx.filter(t => t.event === 'abort').length,
        longestMs: Math.max(0, ...tx.map(t => t.elapsedMs)) }))
    }
  }
  await context.close()
  const fresh = await boot(after)
  // Check both stores directly. A concurrent cleanup can hold a lock,
  // in which case an empty list alone would not prove that bytes are gone.
  await fresh.waitForFunction(async () => {
    const db = await new Promise((resolve, reject) => {
      const open = indexedDB.open('ps-web-tools-meet-audio')
      open.onsuccess = () => resolve(open.result)
      open.onerror = () => reject(open.error)
    })
    try {
      const stores = ['takes', 'chunks']
      const tx = db.transaction(stores, 'readonly')
      const empty = await Promise.all(stores.map(name => new Promise((resolve, reject) => {
        const query = tx.objectStore(name).openKeyCursor()
        query.onsuccess = () => resolve(!query.result)
        query.onerror = () => reject(query.error)
      })))
      return empty.every(Boolean)
    } finally { db.close() }
  }, null, { timeout: 120000, polling: 1000 })
  assert.equal(await fresh.evaluate(async () => (await (await import('./recording-recovery.js')).listRecoveries()).length), 0)
  assert.deepEqual(errors, [])
  console.log(JSON.stringify({ to, restoreMs, identicalZip: true, deleted: true }))
} finally {
  clearTimeout(deadline)
  await context?.close()
  const folder = await realpath(profile)
  assert.ok(folder === profile && dirname(folder) === scratch)
  await rm(folder, { recursive: true, maxRetries: 3 })
}
