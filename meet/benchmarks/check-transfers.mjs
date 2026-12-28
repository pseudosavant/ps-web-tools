// Synthetic files and microphones on a real local two-person call. This
// uses the same isolated devices and discovery fixture as the join tests.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const mebibytes = Number(process.env.FILE_MIB || 16)
const repeats = Number(process.env.FILE_REPEATS || 2)
assert.ok(Number.isInteger(mebibytes) && mebibytes > 0 && mebibytes <= 50)
assert.ok(Number.isInteger(repeats) && repeats > 0 && repeats <= 10)

async function audio() {
  const rows = await Promise.all(window.pcs.map(pc => pc.getStats()))
  const mic = rows.flatMap(stats => [...stats.values()]).find(r => r.type === 'inbound-rtp' && r.kind === 'audio')
  return mic && { samples: mic.totalSamplesReceived, concealed: mic.concealedSamples, energy: mic.totalAudioEnergy }
}

export async function run({ makePage, joined, load, home }) {
  const [host, guest] = await Promise.all([makePage(), makePage()])
  const both = task => Promise.all([host, guest].map(task))
  // Vary the negotiated maximum only in the intercepted local test page.
  if (process.env.FILE_WINDOW) {
    const limit = Number(process.env.FILE_WINDOW)
    assert.ok([1, 2, 3, 4].includes(limit))
    const source = await readFile(new URL('../transfers.js', import.meta.url), 'utf8')
    assert.match(source, /const maxChunkWindow = 4/)
    await host.route('**/transfers.js', route => route.fulfill({ contentType: 'text/javascript',
      body: source.replace('const maxChunkWindow = 4', 'const maxChunkWindow = ' + limit) }))
    console.log({ limit })
  }
  await host.setViewportSize({ width: 1280, height: 800 })
  await guest.setViewportSize({ width: 390, height: 844 })
  await load(host, home)
  await host.waitForFunction(() => document.querySelector('#home-name').textContent)
  joined.add(host)
  await host.click('#open-create')
  await host.click('#first-copy')
  const url = await host.evaluate(() => window.copied)
  await load(guest, url)
  await guest.fill('#display-name', 'Recipient')
  joined.add(guest)
  await guest.click('#join-button')
  await both(page => page.waitForSelector('.tile:not(.tile-self)'))
  await both(page => page.click('#mic-button'))
  await both(page => page.waitForFunction(() => [...document.querySelectorAll('.media-audio')].some(a => a.currentTime > .5)))
  await both(page => page.click('#dock-files'))
  await host.waitForSelector('#file-submit:enabled')
  const verify = process.env.FILE_VERIFY === '1'
  if (verify) await both(page => page.evaluate(() => {
    const list = document.querySelector('#file-list')
    new MutationObserver(() => {
      if (window.sawRate) return
      const row = list.querySelector('.file-speed:not([hidden])')
      if (!row?.textContent.includes('left')) return
      window.sawRate = true
      window.fits = row.scrollWidth <= row.clientWidth + 1 && list.scrollWidth <= list.clientWidth + 1
    }).observe(list, { subtree: true, childList: true })
  }))

  async function offer(name, size) {
    await host.evaluate(({ name, size }) => {
      const bytes = new Uint8Array(size)
      for (let i = 0; i < size; i++) bytes[i] = i % 251
      const dataTransfer = new DataTransfer()
      dataTransfer.items.add(new File([bytes], name))
      for (const type of ['dragenter', 'dragover', 'drop']) {
        document.querySelector('#file-drop').dispatchEvent(new DragEvent(type, { dataTransfer, bubbles: true, cancelable: true }))
      }
    }, { name, size })
    await guest.waitForSelector('#file-offers [data-action=accept]')
  }
  async function receive(name, size) {
    const received = guest.waitForEvent('download', { timeout: 90000 })
    const before = await both(page => page.evaluate(audio))
    const started = performance.now()
    await guest.click('#file-offers [data-action=accept]')
    const download = await received
    const seconds = (performance.now() - started) / 1000
    const after = await both(page => page.evaluate(audio))
    const bytes = await readFile(await download.path())
    assert.equal(download.suggestedFilename(), name)
    assert.equal(bytes.length, size)
    assert.equal(bytes.findIndex((value, i) => value !== i % 251), -1)
    await host.locator('.file-detail', { hasText: 'Delivered' }).waitFor()
    const concealed = before.map((first, i) => {
      assert.ok(after[i].energy > first.energy && after[i].samples > first.samples)
      return Number((100 * (after[i].concealed - first.concealed) / (after[i].samples - first.samples)).toFixed(2))
    })
    console.log({ bytes: size, seconds: Number(seconds.toFixed(2)), MiBps: Number((size / 2 ** 20 / seconds).toFixed(2)), concealed })
    await download.delete()
    await both(page => page.click('#file-list [data-action=remove]'))
  }
  for (let trial = 0; trial < repeats; trial++) {
    const name = 'transfer-' + trial + '.bin'
    await offer(name, mebibytes * 2 ** 20)
    await receive(name, mebibytes * 2 ** 20)
  }
  if (verify) {
    // Hold a local read open for cancellation. Then interrupt one read
    // once and confirm that both parties must act before any new data.
    await host.evaluate(() => {
      const slice = File.prototype.slice
      let interrupt = true
      File.prototype.slice = function (start, ...args) {
        const blob = slice.call(this, start, ...args)
        if (start === 256 * 1024 && this.name === 'cancel.bin') {
          return { arrayBuffer: async () => {
            await new Promise(resolve => { window.resumeRead = resolve })
            return blob.arrayBuffer()
          } }
        }
        if (interrupt && start === 256 * 1024 && this.name === 'retry.bin') {
          interrupt = false
          throw Error('Synthetic interruption')
        }
        return blob
      }
    })
    await offer('cancel.bin', 2 ** 20)
    await guest.click('#file-offers [data-action=accept]')
    await host.waitForFunction(() => Boolean(window.resumeRead))
    await guest.click('#file-list [data-action=cancel]')
    await host.locator('.file-detail', { hasText: 'Canceled by Recipient' }).waitFor()
    await guest.locator('.file-detail', { hasText: 'You canceled' }).waitFor()
    await host.evaluate(() => window.resumeRead())
    await both(page => page.click('#file-list [data-action=remove]'))
    await offer('retry.bin', 4 * 2 ** 20)
    await guest.click('#file-offers [data-action=accept]')
    await host.waitForSelector('#file-list [data-action=retry]')
    await guest.waitForSelector('#file-list .file-error')
    assert.equal(await guest.locator('#file-offers li').count(), 0)
    // Check the displayed controls in every locale before retrying.
    await both(async page => assert.equal(await page.evaluate(async () => {
      const { setLanguage } = await import('./i18n.js')
      for (const tag of ['ar', 'de', 'es', 'fr', 'hi', 'ja', 'pt-BR', 'zh-Hans', 'en']) {
        if (await setLanguage(tag) !== tag) return tag
        for (const node of document.querySelectorAll('#file-list, #file-list button, #file-list .file-error')) {
          if (node.scrollWidth > node.clientWidth + 1) return tag
        }
      }
      return 'ok'
    }), 'ok'))
    await guest.click('#file-list [data-action=remove]')
    await host.click('#file-list [data-action=retry]')
    await guest.waitForSelector('#file-offers [data-action=accept]')
    assert.equal(await guest.locator('#file-list li').count(), 0)
    await receive('retry.bin', 4 * 2 ** 20)
    await both(async page => {
      assert.equal(await page.evaluate(() => window.sawRate && window.fits), true)
      await page.waitForFunction(() => !document.querySelector('#file-announcement').textContent)
    })
    console.log('Progress, narrow layout, cancellation and explicit re-offer passed')
  }
  await host.click('#leave-button')
  await host.click('#end-meeting')
  await guest.waitForSelector('#call', { state: 'hidden' })
}
