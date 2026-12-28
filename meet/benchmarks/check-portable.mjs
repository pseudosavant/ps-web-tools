// The join harness owns isolated browser profiles, fake devices and local relays.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { readInvite } from '../invite.js'

const file = process.env.MEET_FILE || 'meet.html'
const single = 'https://127.0.0.1:4174/example/nested/my%20call.html'

export async function run({ makePage, joined, home, load }) {
  const body = await readFile(file)
  const sha = createHash('sha256').update(body).digest('hex')
  assert.ok((await readFile(file + '.sha256', 'utf8')).startsWith(sha + '  '))
  assert.ok(body.length < 20_000_000)
  const binaries = [...body.toString('utf8').matchAll(/id="meet-asset-([^"]+)" type="application\/octet-stream">([^<]+)</g)]
  assert.equal(binaries.length, 4 + 5 + 4 + 8)
  for (const [, name, encoded] of binaries) {
    if (!/^(vendor|backgrounds)\/[a-z0-9./_-]+$/.test(name) || name.includes('..')) continue
    assert.ok((await readFile(name)).equals(Buffer.from(encoded, 'base64')), 'Different bundled bytes for ' + name)
  }
  const unexpected = []
  async function portablePage() {
    const page = await makePage()
    await page.route('**/*', route => {
      const url = new URL(route.request().url())
      if (url.protocol === 'blob:' || url.protocol === 'data:') return route.continue()
      if (route.request().isNavigationRequest() && url.origin + url.pathname === single) {
        return route.fulfill({ contentType: 'text/html', body })
      }
      unexpected.push(url.pathname)
      return route.fulfill({ status: 404, body: '' })
    })
    page.on('console', message => {
      if (message.type() === 'error') console.log('Portable console', message.text().split('#')[0].slice(0, 120))
    })
    await page.addInitScript(() => {
      window.violations = []
      window.effects = []
      window.models = []
      window.work = []
      document.addEventListener('securitypolicyviolation', e => window.violations.push(e.effectiveDirective))
      window.Worker = class extends Worker {
        constructor(url, options) {
          super(url, options)
          window.work.push(new URL(url).protocol)
          this.addEventListener('message', ({ data }) => {
            if (data.asset) window.models.push(data.asset)
            if (data.ready || data.error || data.type === 'ready' || data.type === 'stop') {
              window.effects.push(data.error || data.type || 'ready')
            }
          })
        }
      }
    })
    return page
  }
  const host = await portablePage()
  await load(host, single + '?ignore=1')
  await host.waitForSelector('[data-version]:not(:empty)')
  assert.deepEqual(await host.evaluate(() => window.violations), [])
  assert.equal(await host.evaluate(async () => {
    const manifest = document.querySelector('[rel=manifest]')
    return (await (await fetch(manifest.href)).json()).start_url
  }), single)
  await host.click('#entry-settings')
  await host.click('#additional-settings-tab')
  for (const tag of ['ar', 'de', 'es', 'fr', 'hi', 'ja', 'pt-BR', 'zh-Hans', 'en']) {
    await host.selectOption('#settings-language', tag)
    await host.waitForFunction(tag => document.documentElement.lang === tag, tag)
  }
  await host.keyboard.press('Escape')
  await host.click('#open-later')
  await host.fill('#meeting-name', 'Temporary portable call')
  await host.click('#create-submit')
  await host.waitForSelector('#ready-saved', { state: 'attached' })
  await host.click('#copy-guest')
  const saved = await host.evaluate(() => window.copied)
  assert.ok(saved.startsWith(single + '#') && !readInvite(saved).isOrganizer)
  await host.click('#private-details summary')
  const [backup] = await Promise.all([host.waitForEvent('download'), host.click('#save-start')])
  const privateLink = (await readFile(await backup.path(), 'utf8')).trim()
  assert.ok(privateLink.startsWith(single + '#') && readInvite(privateLink).isOrganizer)
  await host.click('#private-details summary')
  await host.click('#guest-qr summary')
  await host.waitForSelector('#guest-qr-image')
  await host.click('#guest-qr summary')
  await host.click('#meeting-calendar summary')
  await host.fill('#meeting-calendar .calendar-date', '2032-06-14')
  await host.fill('#meeting-calendar .calendar-time', '10:15')
  const [ics] = await Promise.all([host.waitForEvent('download'), host.click('[data-calendar=download]')])
  assert.ok((await readFile(await ics.path(), 'utf8')).replaceAll('\r\n ', '').includes('URL:' + saved))
  await host.click('#ready-done')
  await host.goto(saved)
  await host.waitForSelector('#saved-start')
  await host.click('#preview-home')
  assert.equal(host.url(), single)
  // Exercise the two conditional workers independently of tile geometry
  // and call length. This is the exact worker adapter used by the build.
  const adapter = (await readFile('portable/resources.js', 'utf8')).replaceAll('export ', '')
  const workers = await host.evaluate(`(async () => {
    ${adapter}
    function run(name, input) {
      const worker = createWorker(name)
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(Error(name + ' timed out')), 15000)
        worker.onmessage = ({ data }) => {
          if (data.progress !== undefined) return
          clearTimeout(timer)
          resolve(data.result?.size || data.type)
        }
        worker.onerror = () => reject(Error(name + ' failed'))
        worker.postMessage(input)
      }).finally(() => worker.terminate())
    }
    return [await run('framing-worker.js', { type: 'setup', width: .6, ratio: .5625, initial: .5 }),
      await run('recording-worker.js', [{ name: 'test', blob: new Blob([new Uint8Array(4194304)]) }])]
  })()`)
  assert.ok(workers[0] === 'ready' && workers[1] > 4194304, JSON.stringify(workers))
  joined.add(host)
  await host.click('#open-create')
  await host.waitForSelector('#first-invite')
  await host.click('#invite-button')
  await host.click('#copy-guest')
  const url = await host.evaluate(() => window.copied)
  assert.ok(url.startsWith(single + '#') && !readInvite(url).isOrganizer)
  await host.keyboard.press('Escape')
  await host.click('#mic-button')
  await host.click('#camera-button')
  await host.waitForFunction(() => document.querySelector('.tile-self video')?.videoWidth > 0)
  const peers = []
  for (const portable of [true, false]) {
    const peer = portable ? await portablePage() : await makePage()
    await load(peer, portable ? url : home + new URL(url).hash)
    await peer.fill('#display-name', portable ? 'Portable' : 'Hosted')
    joined.add(peer)
    await peer.click('#join-button')
    await peer.waitForFunction(() => [...document.querySelectorAll('.tile:not(.tile-self) video')]
      .some(el => el.videoWidth > 0 && !el.paused),
      null, { timeout: 45000 })
    peers.push(peer)
  }
  await host.click('#dock-chat')
  await host.fill('#chat-input', 'Test message')
  await host.press('#chat-input', 'Enter')
  for (const page of peers) {
    await page.click('#dock-chat')
    await page.getByText('Test message', { exact: true }).waitFor()
  }
  console.log('Portable and hosted guests received the same camera and chat.')
  await host.click('#dock-people')
  await host.click('#people-connections summary')
  await host.waitForFunction(() => document.querySelector('#startup-timing dl').dataset.timing?.includes('cameraSent'))
  const stages = await host.locator('#startup-timing dl').evaluate(el => Object.fromEntries(JSON.parse(el.dataset.timing)[1]))
  assert.ok(stages.cameraCaptured <= stages.cameraPublished && stages.cameraPublished <= stages.cameraEncoded)
  console.log('Camera startup', stages.cameraCaptured, stages.cameraPublished, stages.cameraEncoded, stages.cameraSent)
  const [report] = await Promise.all([host.waitForEvent('download'),
    host.click('#people-connections [data-diagnostics]')])
  const diagnostics = await readFile(await report.path(), 'utf8')
  const parsed = JSON.parse(diagnostics)
  assert.equal(parsed.schemaVersion, 2)
  assert.ok(parsed.recent.samples.length > 0)
  assert.ok(!diagnostics.includes(new URL(url).hash.slice(1)))
  assert.doesNotMatch(diagnostics, /Temporary portable call|Test message|Portable|Hosted|deviceId|(?:https?|wss):/i)
  await report.delete()
  await host.click('#close-panel')
  await host.click('#settings-button')
  await host.click('#camera-settings-tab')
  const supported = await host.isEnabled('#background-mode option[value=blur]')
  if (supported) {
    for (const mode of ['blur', 'replace']) {
      await host.selectOption('#background-mode', mode)
      if (mode === 'replace') {
        await host.click('[data-preset=library]')
        await host.waitForSelector('[data-preset=library][aria-pressed=true]')
      }
      await host.waitForFunction(() => document.querySelector('#background-status').dataset.state === 'active',
        null, { timeout: 45000 })
    }
    await host.selectOption('#background-mode', 'off')
  }
  await host.keyboard.press('Escape')
  const viewer = peers[0]
  await viewer.click('#close-panel')
  await viewer.setViewportSize({ width: 390, height: 844 })
  await viewer.click('#settings-button')
  await viewer.click('#display-settings-tab')
  await viewer.check('#keep-people-in-frame')
  await viewer.keyboard.press('Escape')
  await viewer.waitForTimeout(1600)
  await host.click('#more-button')
  await host.click('#record-open')
  await host.click('#record-start')
  await viewer.waitForSelector('#record-notice')
  await host.waitForTimeout(1200)
  await host.click('#record-bar')
  await host.click('#record-stop')
  const [zip] = await Promise.all([host.waitForEvent('download'), host.locator('[data-record=zip]').first().click()])
  const buffer = await readFile(await zip.path())
  assert.ok(buffer.length > 1000)
  await host.keyboard.press('Escape')
  await host.click('#leave-button')
  await host.click('#end-meeting')
  await viewer.waitForSelector('#post-call')
  const reader = await portablePage()
  await load(reader, single)
  await reader.click('#entry-settings')
  await reader.click('#additional-settings-tab')
  await reader.click('#settings-recordings')
  await reader.setInputFiles('#record-file', { name: 'meeting.zip', mimeType: 'application/zip', buffer })
  await reader.waitForSelector('#recordings-list audio')
  assert.ok(await reader.locator('#recordings-list select option').count() >= 2)
  // Use dummy credentials, an intercepted endpoint and only the synthetic microphone.
  const calls = []
  const language = await reader.getAttribute('html', 'lang')
  await reader.route('https://api.openai.com/v1/**', route => {
    const req = route.request()
    const headers = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, content-type' }
    if (req.method() === 'OPTIONS') return route.fulfill({ headers, status: 204 })
    const path = new URL(req.url()).pathname
    calls.push(path)
    const json = path.endsWith('/transcriptions') ? { text: 'Portable utterance' } :
      { output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify({
        language, overview: [{ time: '00:00:00', text: 'Portable notes' }],
        decisions: [], questions: [], actions: [],
      }) }] }] }
    return route.fulfill({ headers, json })
  })
  await reader.click('[data-record=notes]')
  await reader.click('#transcript-settings')
  await reader.check('#ai-temporary')
  await reader.fill('#ai-key', 'sk-' + 'a'.repeat(24))
  await reader.click('#ai-save')
  assert.deepEqual(calls, [])
  await reader.click('#transcribe')
  await reader.waitForSelector('#summarize:enabled')
  const [vtt] = await Promise.all([reader.waitForEvent('download'), reader.click('#transcript-vtt')])
  assert.match(await readFile(await vtt.path(), 'utf8'), /Portable utterance/)
  await reader.click('#summarize')
  await reader.waitForSelector('#summary-download')
  assert.deepEqual(calls, ['/v1/audio/transcriptions', '/v1/responses'])
  assert.deepEqual(await reader.evaluate(() => window.violations), [])
  if (supported) {
    const broken = await portablePage()
    await load(broken, saved)
    await broken.waitForSelector('#preview-camera')
    await broken.evaluate(() => {
      const blocks = document.querySelectorAll('script[id^="meet-asset-vendor/background-effects/"]')
      if (blocks.length !== 3) throw Error('Missing background weights')
      for (const tag of blocks) {
        const contents = tag.textContent
        tag.textContent = (contents[0] === 'A' ? 'B' : 'A') + contents.slice(1)
      }
      const capture = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
      window.tracks = []
      navigator.mediaDevices.getUserMedia = async constraints => {
        const stream = await capture(constraints)
        window.tracks.push(...stream.getVideoTracks())
        return stream
      }
    })
    await broken.click('#entry-settings')
    await broken.waitForSelector('#background-mode option[value=blur]:enabled', { state: 'attached' })
    await broken.selectOption('#background-mode', 'blur')
    await broken.keyboard.press('Escape')
    await broken.click('#preview-camera')
    await broken.waitForSelector('#background-status[data-state=error]', { state: 'attached', timeout: 45000 })
    await broken.waitForFunction(() => window.tracks.length && window.tracks.every(t => t.readyState === 'ended') &&
      !document.querySelector('#preview-video').srcObject)
    assert.deepEqual(await broken.evaluate(() => window.violations), [])
    console.log('Corrupted model blocked. Camera released.')
  }
  for (const page of [host, viewer]) {
    const details = await page.evaluate(() => ({
      workers: window.work, models: window.models, effects: window.effects, violations: window.violations,
    }))
    console.log(JSON.stringify(details))
    assert.ok(details.workers.every(url => url === 'blob:'))
    assert.deepEqual(details.violations, [])
  }
  assert.deepEqual(unexpected, [])
  console.log({ bytes: body.length, sha, supported, extraRequests: unexpected.length })
}
